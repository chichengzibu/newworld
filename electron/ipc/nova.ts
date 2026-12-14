/**
 * IPC 域：Nova 启动握手 / 联网搜索 / 语音（nova:*）
 *
 * 【承载】nova:renderer-ready（启动握手）、nova:search（联网搜索）、
 * nova:search:get/set-settings（搜索开关）、nova:voice:get/set-settings。
 *
 * 【依赖注入】renderer-ready 走 ctx.novaBoot（IpcContext 带进来），
 * 不直接 import BootDirector —— 避免 IpcServer → electron 启动时序耦合。
 * Bridge 未挂载时静默 no-op。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 novaChannels(inc-124),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { ConfigStore } from '../core/ConfigStore'
import { getWebSearchSettings, setWebSearchEnabled } from '../llm/webSearchSettings'
import { diagnoseAudioCli } from '../llm/AudioCliDetection'
import { pullStartupAudioCliDiagnostic, peekStartupAudioCliDiagnosticAt } from '../llm/AudioCliStartupDiagnostic'
import { AudioCliDiagnosticHistory } from '../llm/AudioCliDiagnosticHistory'
import fs from 'node:fs'
import { novaChannels } from './channelRegistry'
import type { NovaVoiceSettingsPatch } from './channelRegistry'
import type { IpcContext } from './types'

// 语音设置补丁形状(NovaVoiceSettingsPatch)已上收到 ./channelRegistry 作单一真源
// (inc-124),本文件经上方 import type 引用;字段级白名单口径见 registry 注释。

/**
 * provider 单例只注册一次（进程级）。
 *
 * 【为什么放在模块作用域】原先是 IpcServer 的 private static 字段，
 * 但只有本域用。搬到这里后 IpcServer 少了两个静态字段，
 * "谁在用这个状态"也一目了然。
 * 测试隔离由 vitest pool:forks 保证（各 fork 独立实例）。
 */
let novaSearchSeeded = false
/** 语音设置的默认值兜底只做一次（避免重复 fs 写） */
let novaVoiceSeeded = false

export function registerNovaIpc(ctx: IpcContext): void {
    // ========== NOVA #003-C · M2 — BootDirector handshake (第②笔) ==========
    // 命名空间 nova:* (与既有 webcontainer:renderer-ready 命名空间分属, 不冲突)
    //   交叉引用: electron/preload/api/imIntegration.ts webcontainer.notifyRendererReady → 'webcontainer:renderer-ready'
    //   本处只追加 nova:renderer-ready(真就绪握手), 零改动既有语义
    //   nova:boot-event 走 main→splash 推(SplashWindow.pushBootLog), 不经 ipcMain
    //   旧 nova:boot-skip 已随"跳过"入口一并移除
    //
    ipcMain.handle(novaChannels.rendererReady, async () => {
      try {
        ctx.novaBoot?.markRendererReady();
        return { success: true };
      } catch (error) {
        return { success: false, error: String(error as Error) };
      }
    });

    // ========== NOVA #004-B · M3 — 联网搜索 (第②笔, 追加式; NovaBootBridge 零改) ==========
    // 命名空间 nova:* 续段; 与 nova:renderer-ready (M2) 同命名空间分属。
    // 红线: 不进 commandDecide / 安全确认链(稿 F3 §2 结论); 端点域名硬编码在 provider 内。
    // core/search 保持动态 import(全图无静态引用,惰性加载真实生效);其余 webSearchSettings 已统一为静态 import。
    // 单例注册只发生一次(static 标志); 单测隔离由 vitest pool:forks 天然保证。
    ipcMain.handle(novaChannels.search, async (_: unknown, args: { query: string; count?: number; locale?: string }) => {
      type NovaSearchModule = typeof import('../core/search');
      let mod: NovaSearchModule;
      try {
        mod = await import('../core/search');
      } catch (error) {
        return { success: false, error: String(error) };
      }
      const { SearchRegistry, DuckDuckGoHtmlProvider, SearchError, DEFAULT_TIMEOUT_MS } = mod;
      if (!novaSearchSeeded) {
        SearchRegistry.getInstance().register(new DuckDuckGoHtmlProvider());
        novaSearchSeeded = true;
      }
      const provider = SearchRegistry.getInstance().default();
      if (!provider) {
        return { success: false, error: 'no provider registered' };
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
      try {
        const startedAt = Date.now();
        const data = await provider.search({
          query: typeof args?.query === 'string' ? args.query : '',
          count: typeof args?.count === 'number' ? args.count : undefined,
          locale: typeof args?.locale === 'string' ? args.locale : undefined,
          signal: controller.signal,
        }, globalThis.fetch);
        return { success: true, data, elapsedMs: Date.now() - startedAt };
      } catch (error) {
        const code = error instanceof SearchError ? error.code : 'network';
        return { success: false, error: String(error), code };
      } finally {
        clearTimeout(timer);
      }
    });

    // ========== v4.8 — 联网搜索开关(get/set) ==========
    // 静态 import webSearchSettings(纯 ConfigStore 读写,零 electron 依赖)。
    ipcMain.handle(novaChannels.searchGetSettings, async () => {
      try {
        return { success: true, data: getWebSearchSettings() }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(novaChannels.searchSetSettings, async (_: unknown, patch: { enabled?: boolean }) => {
      try {
        if (typeof patch?.enabled === 'boolean') setWebSearchEnabled(patch.enabled)
        return { success: true, data: getWebSearchSettings() }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    })

      ipcMain.handle(novaChannels.voiceGetSettings, async () => {
      try {
    if (!novaVoiceSeeded) {
      // 首次访问: 确保 ConfigStore 拿到默认值兜底
      const cs = ConfigStore.getInstance();
      const cur = cs.get('nova.voice.settings');
      if (cur === undefined) {
        cs.set('nova.voice.settings', {
          enabled: false,
          autoRead: false,
          rate: 1.0,
          pitch: 1.0,
          volume: 1.0,
        });
      }
      novaVoiceSeeded = true;
    }
    const settings = ConfigStore.getInstance().get('nova.voice.settings');
    return { success: true, data: settings };
      } catch (error) {
    return { success: false, error: String(error as Error) };
      }
      });

    // ========== inc-347 音频 CLI 诊断(doctor 等价): Settings 诊断按钮, openclaw doctor 纪律 ==========
    // diagnoseAudioCli 永不抛; 此处仍防御性信封包裹, 与域内其余 handler 口径一致。
      ipcMain.handle(novaChannels.audioCliDiagnose, async () => {
        try {
          return { success: true, data: await diagnoseAudioCli() };
        } catch (error) {
          return { success: false, error: String(error as Error) };
        }
      });

      // ========== inc-348 启动音频 CLI 自动诊断(openclaw doctor 启动等价): pull-or-run ==========
      // 启动 wire(main.ts)已触发过一次诊断; 此处取缓存结果, 缺缓存(未跑/早期拉取)时补跑一次 ——
      // pullStartupAudioCliDiagnostic 窗口感知拉取(inc-378): 缓存命中直接回; 防抖窗口内共享待定防抖复核
      // (singleflight 窗口合并); 窗口外 pull-or-run 补跑, 与启动 wire 共享同一在飞结果。
      ipcMain.handle(novaChannels.audioCliStartup, async () => {
        try {
          const d = await pullStartupAudioCliDiagnostic();
          // inc-369: ranAt 为信封级新鲜度维度(data 契约不变; 旧渲染端忽略新字段, 前向兼容)。
          return { success: true, data: d, ranAt: peekStartupAudioCliDiagnosticAt() };
        } catch (error) {
          return { success: false, error: String(error as Error) };
        }
      });

      // ========== inc-355 诊断历史对比面: 启动诊断历史读取侧(inc-354 持久化面) ==========
      // 读取侧每请求新建实例: 磁盘即单一真源(写侧每次 append 同步 flush),
      // 无单例生命周期与陈旧缓存问题(低频读取面)。
      ipcMain.handle(novaChannels.audioCliHistory, async () => {
        try {
          return { success: true, data: new AudioCliDiagnosticHistory().list() };
        } catch (error) {
          return { success: false, error: String(error as Error) };
        }
      });

      // ========== inc-358 诊断历史导出面: 自描述信封落盘(k8s EventList metadata 对标) ==========
      // 分离模式: 渲染端先经通用 dialog.saveFile 选路径(用户取消静默), 本 handler 只负责写盘;
      // 空历史仍导出空信封(entryCount 0, 诚实不特判)。path 经系统对话框选定, 与 dialog 通道同级信任。
      ipcMain.handle(novaChannels.audioCliHistoryExport, async (_: unknown, req: { path?: string }) => {
        const target = typeof req?.path === 'string' ? req.path.trim() : '';
        if (!target) {
          return { success: false, error: 'path 必填(非空字符串)' };
        }
        try {
          const entries = new AudioCliDiagnosticHistory().list();
          // inc-370: version 为信封 schema 版本(导入面校验接受; 无字段旧导出按 v1 形状)。
          const envelope = { version: 1, exportedAt: Date.now(), entryCount: entries.length, entries };
          fs.writeFileSync(target, JSON.stringify(envelope, null, 2), 'utf8');
          return { success: true, data: { path: target, entryCount: entries.length } };
        } catch (error) {
          return { success: false, error: String(error as Error) };
        }
      });

      // ========== inc-370 诊断历史导入面: 导出对称面(信封合并导入) ==========
      // 分离模式循导出面: 渲染端先经通用 dialog.openFile 选文件, 本 handler 只负责合并;
      // path 经系统对话框选定, 与 dialog 通道同级信任。
      ipcMain.handle(novaChannels.audioCliHistoryImport, async (_: unknown, req: { path?: string }) => {
        const target = typeof req?.path === 'string' ? req.path.trim() : '';
        if (!target) {
          return { success: false, error: 'path 必填(非空字符串)' };
        }
        try {
          const parsed: unknown = JSON.parse(fs.readFileSync(target, 'utf8'));
          if (
            parsed === null ||
            typeof parsed !== 'object' ||
            !Array.isArray((parsed as Record<string, unknown>).entries)
          ) {
            return { success: false, error: 'invalid envelope shape (entries must be an array)' };
          }
          // 未知版本不猜语义(前向兼容诚实): 仅接受 v1 与无 version 字段的旧信封。
          const raw = parsed as { version?: unknown; entries: unknown[] };
          if (raw.version !== undefined && raw.version !== 1) {
            return { success: false, error: 'unsupported envelope version: ' + String(raw.version) };
          }
          return { success: true, data: new AudioCliDiagnosticHistory().importEntries(raw.entries) };
        } catch (error) {
          return { success: false, error: String(error as Error) };
        }
      });

      ipcMain.handle(novaChannels.voiceSetSettings, async (_: unknown, patch: NovaVoiceSettingsPatch) => {
      try {
    if (!patch || typeof patch !== 'object') {
      return { success: false, error: 'patch 必填(可空对象), 非法入参' };
    }
    const cs = ConfigStore.getInstance();
    const cur = cs.get('nova.voice.settings') ?? {};
    // 字段级白名单 + 类型兜底(防 renderer 注入异常值)
    const next: Record<string, unknown> = { ...cur };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.autoRead === 'boolean') next.autoRead = patch.autoRead;
    if (typeof patch.rate === 'number' && Number.isFinite(patch.rate)) next.rate = patch.rate;
    if (typeof patch.pitch === 'number' && Number.isFinite(patch.pitch)) next.pitch = patch.pitch;
    if (typeof patch.volume === 'number' && Number.isFinite(patch.volume)) next.volume = patch.volume;
    cs.set('nova.voice.settings', next);
    return { success: true, data: next };
      } catch (error) {
    return { success: false, error: String(error as Error) };
      }
      });
}
