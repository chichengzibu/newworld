/**
 * New World — 记忆使用反馈存储（长期记忆闭环 v1）
 * ═══════════════════════════════════════════════════════════════
 * 【要解决的问题】
 * importance 是写入时的估计值（distiller 判断/正则门控），不代表内容真的被用 ——
 * HermesMemory 自己的注释就承认这一点（「一条"好的，我明白了"如果被误标成
 * importance 80，也会被永久写进长期记忆」）。而召回也是「用完即忘」：
 * 哪些记忆被召回过、哪些被模型主动用 memory_read 展开过，此前零留痕，
 * 策展只能靠时间启发式（<10 且 >30 天遗忘、≥70 晋升）。
 *
 * 【本模块做什么】
 * 记录两种真实使用证据（只有 id，没有内容 —— 继承审计的隐私边界）：
 *   · recall —— 记忆进入了召回候选集（弱信号：检索认为它相关）
 *   · expand —— 模型用 memory_read 读了全文（强信号：它自己判断相关）
 * 并暴露 aggregate() 给策展链（HermesAdapter.curate）：
 *   · 有展开证据的记忆 importance 上调（边际递减、封顶）——「越用越牢」
 *   · 陈旧且窗口内零证据的低分记忆 importance 缓降 ——「长期不用慢慢冷却」
 * 删除判定仍由既有遗忘规则负责，本模块只调分、不删数据。
 *
 * 【红线】
 * · 反馈是补充证据：record/aggregate/persist 全 fail-soft —— 任何异常只记
 *   warn，绝不阻塞召回/聊天主链（与 M4-B 学习旁路同一条红线）。
 * · 有界存储：只保留最近 MAX_EVENTS 条（桌面应用磁盘敏感），超限丢最旧。
 * · 零内容：事件只带记忆 id 与时间戳，不带记忆内容与会话文本。
 * · 冷却规则的诚实边界见 HermesAdapter.applyFeedbackAdjustments ——
 *   窗口内无证据 ≠ 从未用过，反馈存储全空时不冷却。
 */
import fs from 'node:fs'
import path from 'node:path'
import { getHost } from '../platform/runtime'
import { writeFileAtomicSafe } from '../core/atomicWrite'
import { LogManager } from '../core/LogManager'

export type MemoryFeedbackKind = 'recall' | 'expand'

/** 一条使用证据事件（只含 id，绝不含内容） */
export interface MemoryFeedbackEvent {
  ts: number
  kind: MemoryFeedbackKind
  ids: string[]
}

/** 按记忆聚合的使用证据 */
export interface MemoryFeedbackAggregate {
  recallCount: number
  expandCount: number
  lastUsedTs: number
}

export interface MemoryFeedbackStats {
  /** 当前存储内的事件条数 */
  events: number
  /** 有证据的记忆条数 */
  memoriesWithEvidence: number
}

/** 有界存储上限 —— 事件低频（每轮召回/每次 memory_read），500 条足够策展窗口 */
const MAX_EVENTS = 500
/** 单事件 id 去重后的防御性上限（recall topK 与 memory_read 上限都是个位数） */
const MAX_IDS_PER_EVENT = 20

export class MemoryFeedback {
  private static instance: MemoryFeedback | null = null
  private log = LogManager.getInstance()
  private events: MemoryFeedbackEvent[] = []
  /** 持久化路径（测试用可覆盖；默认 getHost().userData/hermes-memory/feedback.json） */
  private persistPath: string | null = null
  /** 容量上限（测试可注入小值验淘汰） */
  private maxEvents: number = MAX_EVENTS
  private hasLoaded: boolean = false

  private constructor() {
    this.loadFromDisk()
  }

  public static getInstance(): MemoryFeedback {
    if (!MemoryFeedback.instance) MemoryFeedback.instance = new MemoryFeedback()
    return MemoryFeedback.instance
  }

  // ── 测试辅助（仅测试消费，生产零调用；范式同 MemoryVectorStore） ──────────
  /** 测试独立实例工厂（绕过单例），生产用 getInstance() */
  static __forTest(): MemoryFeedback {
    const f = Object.create(MemoryFeedback.prototype) as MemoryFeedback
    f.log = LogManager.getInstance()
    f.events = []
    f.persistPath = null
    f.maxEvents = MAX_EVENTS
    f.hasLoaded = false
    return f
  }
  /** 测试覆盖持久化路径（避免多测试落同一文件） */
  __setPersistencePathForTest(p: string | null): void {
    this.persistPath = p
    this.hasLoaded = false
    this.events = []
  }
  /** 测试注入容量上限（验淘汰语义） */
  __setMaxEventsForTest(n: number): void {
    this.maxEvents = n
  }

  private filePath(): string {
    if (this.persistPath) return this.persistPath
    return path.join(getHost().getPath('userData'), 'hermes-memory', 'feedback.json')
  }

  /** 记录召回事件（记忆进入了召回候选集）。fail-soft：异常只记 warn。 */
  recordRecall(ids: readonly string[]): void {
    this.record('recall', ids)
  }

  /** 记录展开事件（模型 memory_read 读全文 —— 强相关信号）。fail-soft：异常只记 warn。 */
  recordExpand(ids: readonly string[]): void {
    this.record('expand', ids)
  }

  private record(kind: MemoryFeedbackKind, ids: readonly string[]): void {
    try {
      const clean = [...new Set(ids.filter(v => typeof v === 'string' && v.trim()))]
        .slice(0, MAX_IDS_PER_EVENT)
      if (clean.length === 0) return
      this.ensureLoaded()
      this.events.push({ ts: Date.now(), kind, ids: clean })
      if (this.events.length > this.maxEvents) {
        this.events.splice(0, this.events.length - this.maxEvents)
      }
      this.persist()
    } catch (e) {
      this.log.warn('[MemoryFeedback] 记录失败（不阻塞主链）', e)
    }
  }

  /** 按记忆聚合使用证据。fail-soft：异常返回空 Map（按无证据处理）。 */
  aggregate(): Map<string, MemoryFeedbackAggregate> {
    const out = new Map<string, MemoryFeedbackAggregate>()
    try {
      this.ensureLoaded()
      for (const ev of this.events) {
        for (const id of ev.ids) {
          let agg = out.get(id)
          if (!agg) {
            agg = { recallCount: 0, expandCount: 0, lastUsedTs: 0 }
            out.set(id, agg)
          }
          if (ev.kind === 'recall') agg.recallCount += 1
          else agg.expandCount += 1
          if (ev.ts > agg.lastUsedTs) agg.lastUsedTs = ev.ts
        }
      }
    } catch (e) {
      this.log.warn('[MemoryFeedback] 聚合失败（按无证据处理）', e)
    }
    return out
  }

  /** 证据概览（策展日志/测试用） */
  stats(): MemoryFeedbackStats {
    try {
      this.ensureLoaded()
      return { events: this.events.length, memoriesWithEvidence: this.aggregate().size }
    } catch {
      return { events: 0, memoriesWithEvidence: 0 }
    }
  }

  private ensureLoaded(): void {
    if (this.hasLoaded) return
    this.hasLoaded = true
    this.loadFromDisk()
  }

  private loadFromDisk(): void {
    try {
      const file = this.filePath()
      if (!fs.existsSync(file)) return
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!Array.isArray(parsed)) throw new Error('feedback.json 不是数组')
      // 逐条校验：坏条目丢弃（证据损失可接受，补充材料不值得阻塞）
      this.events = parsed
        .filter(
          ev =>
            ev &&
            Number.isFinite(ev.ts) &&
            (ev.kind === 'recall' || ev.kind === 'expand') &&
            Array.isArray(ev.ids) &&
            ev.ids.length > 0,
        )
        .slice(-this.maxEvents)
    } catch (e) {
      this.log.warn('[MemoryFeedback] 加载失败，按空开始（损坏文件将被下次写入覆盖）', e)
      this.events = []
    }
  }

  private persist(): void {
    try {
      const r = writeFileAtomicSafe(this.filePath(), JSON.stringify(this.events))
      if (!r.ok) this.log.warn('[MemoryFeedback] 写入失败（仅损失证据，不阻塞）', r.error)
    } catch (e) {
      this.log.warn('[MemoryFeedback] 写入异常（不阻塞主链）', e)
    }
  }
}
