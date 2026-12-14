/**
 * New World - 启动诊断历史持久化面(inc-354, k8s Event 历史对标)
 * ═══════════════════════════════════════════════════════════════
 * fresh 启动诊断结果经 recorder 接缝同步落盘 userData
 * (audio-cli-diagnostic-history.json), 为「诊断历史对比面」提供可消费历史。
 *
 * ErrorLedger / CrashReportCollector 同构纪律:
 *   - 懒加载: 首次访问读盘, 损坏/缺失 → 从空开始(永不抛);
 *   - FIFO 封顶: 仅保留最近 MAX_ENTRIES 条, 裁最旧(CrashReportCollector 轮转同构);
 *   - 写失败吞: 磁盘满/权限等不影响主诊断流程;
 *   - 同步写可接受: 诊断记录低频(启动 + 配置变更复核), 无需异步队列。
 *
 * k8s Event 历史对标(types.go 活体取证): eventTime/firstTimestamp 时间戳 +
 * 数量封顶保留 → recordedAt 时间戳 + FIFO MAX_ENTRIES=20; 完整 diagnostic
 * (含 findings severity 结构)落盘, 对比面可直接消费过滤。
 * inc-370 导入面: importEntries 从外部信封合并历史条目(recordedAt 身份键去重 +
 * 形状防御 + 容量诚实计数), 完成 record -> compare -> export -> import 生命周期闭环
 * (openclaw DedupeCache.rememberBoundedKey + doctor-host-events 诚实跳过先例)。
 */
import path from 'node:path';
import fs from 'node:fs';
import { getHost } from '../platform/runtime';
import type { AudioCliDiagnostic } from './AudioCliDetection';

/** inc-356: 诊断触发来源 —— 历史条目 provenance 维度(k8s Event Source/ReportingController
 * 等价, systemd journal originating-process 字段同构纪律: 写入时携带, 读取零推断)。
 * startup = 启动 fire-and-forget / recheck = 配置变更防抖复核 / pull = pull-or-run 缓存缺位补跑。 */
export type AudioCliDiagnosticHistorySource = 'startup' | 'recheck' | 'pull';

/** 单条历史记录: 记录时间(ms 时间戳) + 完整结构化诊断结果。 */
export interface AudioCliDiagnosticHistoryEntry {
  /** ms 时间戳 */
  recordedAt: number;
  diagnostic: AudioCliDiagnostic;
  /** inc-356: 触发来源; inc-354 前写入的条目无此字段(读取侧 UI 回退历史记录标签)。 */
  source?: AudioCliDiagnosticHistorySource;
}

export class AudioCliDiagnosticHistory {
  private readonly file: string;
  private entries: AudioCliDiagnosticHistoryEntry[] = [];
  private loaded = false;
  private static readonly MAX_ENTRIES = 20;

  constructor() {
    this.file = path.join(
      getHost().getPath('userData'),
      'audio-cli-diagnostic-history.json',
    );
  }

  /** 追加一条诊断记录(FIFO 封顶 + 立即落盘; 写失败吞)。
   * source(inc-356) 为触发来源; 未提供时条目无 source 字段(旧条目形状向后兼容)。 */
  append(diagnostic: AudioCliDiagnostic, source?: AudioCliDiagnosticHistorySource): void {
    this.load();
    const entry: AudioCliDiagnosticHistoryEntry = { recordedAt: Date.now(), diagnostic };
    if (source !== undefined) entry.source = source;
    this.entries.push(entry);
    if (this.entries.length > AudioCliDiagnosticHistory.MAX_ENTRIES) {
      this.entries = this.entries.slice(-AudioCliDiagnosticHistory.MAX_ENTRIES);
    }
    this.flush();
  }

  /** 返回历史副本(最旧 → 最新); 不暴露内部数组。 */
  list(): AudioCliDiagnosticHistoryEntry[] {
    this.load();
    return this.entries.map((e) => ({ recordedAt: e.recordedAt, diagnostic: e.diagnostic, source: e.source }));
  }

  /** inc-370: 导入面 —— 从外部信封合并历史条目(导出对称面, 生命周期闭环)。
   * 纪律(openclaw DedupeCache.rememberBoundedKey + doctor-host-events 诚实跳过先例):
   *   - 形状防御: 非对象 / recordedAt 非有限数 / diagnostic 非对象 / findings 非数组 -> 跳过;
   *   - 身份键去重: recordedAt 已存在 -> 跳过(重复导入幂等);
   *   - source 仅保留合法值, 非法值剥离(条目仍有效 —— provenance 为可选维度);
   *   - 合并后按 recordedAt 排序(导入条目保留原时间线), FIFO 封顶;
   *   - 诚实计数: imported 只计封顶后实际保留的候选(被裁切者不计)。 */
  importEntries(entries: unknown[]): { imported: number; skipped: number } {
    this.load();
    const candidates: AudioCliDiagnosticHistoryEntry[] = [];
    let skipped = 0;
    const seen = new Set<number>(this.entries.map((e) => e.recordedAt));
    const list = Array.isArray(entries) ? entries : [];
    for (const raw of list) {
      if (raw === null || typeof raw !== 'object') {
        skipped += 1;
        continue;
      }
      const rec = raw as { recordedAt?: unknown; diagnostic?: unknown; source?: unknown };
      if (typeof rec.recordedAt !== 'number' || !Number.isFinite(rec.recordedAt)) {
        skipped += 1;
        continue;
      }
      if (
        rec.diagnostic === null ||
        typeof rec.diagnostic !== 'object' ||
        !Array.isArray((rec.diagnostic as { findings?: unknown }).findings)
      ) {
        skipped += 1;
        continue;
      }
      if (seen.has(rec.recordedAt)) {
        skipped += 1;
        continue;
      }
      seen.add(rec.recordedAt);
      const entry: AudioCliDiagnosticHistoryEntry = {
        recordedAt: rec.recordedAt,
        diagnostic: rec.diagnostic as AudioCliDiagnostic,
      };
      if (
        rec.source === 'startup' ||
        rec.source === 'recheck' ||
        rec.source === 'pull'
      ) {
        entry.source = rec.source as AudioCliDiagnosticHistorySource;
      }
      candidates.push(entry);
    }
    if (candidates.length === 0) return { imported: 0, skipped };
    this.entries = this.entries.concat(candidates);
    this.entries.sort((a, b) => a.recordedAt - b.recordedAt);
    if (this.entries.length > AudioCliDiagnosticHistory.MAX_ENTRIES) {
      this.entries = this.entries.slice(-AudioCliDiagnosticHistory.MAX_ENTRIES);
    }
    // 诚实计数: 封顶裁切的候选不计入 imported(concat/sort/slice 不克隆元素, 引用恒等可判)。
    const capped = this.entries;
    const imported = candidates.filter((c) => capped.indexOf(c) >= 0).length;
    this.flush();
    return { imported, skipped };
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as {
        entries?: AudioCliDiagnosticHistoryEntry[];
      };
      this.entries = Array.isArray(raw.entries)
        ? raw.entries.slice(-AudioCliDiagnosticHistory.MAX_ENTRIES)
        : [];
    } catch {
      // 首次运行/文件损坏: 从空历史开始
      this.entries = [];
    }
  }

  private flush(): void {
    try {
      fs.writeFileSync(
        this.file,
        JSON.stringify({ entries: this.entries }, null, 2),
        'utf8',
      );
    } catch {
      // 写失败(磁盘满/权限)不影响主流程
    }
  }
}