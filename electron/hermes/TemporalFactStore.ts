/**
 * 双时间轴事实存储(inc-208) —— TemporalGraph 纯逻辑的持久化外壳。
 *
 * 【持久化纪律 —— 全量沿用 #006 五裁决(N1-N3), 与 MemoryVectorStore 同款】
 *   N1 写队列: 并发 record/close 触发的落盘排队, 不并发写文件;
 *   N2 debounce + 原子 rename: 500ms 窗口合并, 写 .tmp 后 rename 原子替换;
 *   N3 先载后写: 构造即 loadFromDisk, 防重启后旧事实被空内存覆盖。
 *
 * 【容量与淘汰 —— 与向量库 LRU 的关键差异】
 * 向量缓存淘汰"最久未用"无所谓(可重嵌); 事实库淘汰必须遵守时序语义:
 *   ① 先淘汰**最久已失效**的(按 invalidatedAt) —— 历史价值最低;
 *   ② 再淘汰**最早观测且仍有效**的(按 observedAt) —— 兜底, 正常到不了这步;
 *   ③ 淘汰永不等于失效: 被淘汰是容量行为, 被失效是语义行为(as-of 可回放)。
 * 容量 500: 按状态记忆写入频率(会话级状态声明), 足够数年级积累。
 *
 * 【失败语义】
 * 落盘失败只记日志不抛 —— 事实层是记忆的增强索引, 绝不允许拖垮写入主链;
 * 内存态始终可用, 最坏情况是重启丢增量事实(与向量缓存同级容忍度)。
 */
import * as fs from 'fs'
import * as path from 'path'
import { getHost } from '../platform/runtime'
import { LogManager } from '../core/LogManager'
import {
  TEMPORAL_MAX_FACTS,
  planInvalidationForSource,
  temporalStateAt,
  temporalStateOf,
} from './TemporalGraph'
import type { TemporalFact, SourceTemporalState } from './TemporalGraph'

const PERSIST_DEBOUNCE_MS = 500
const SCHEMA_VERSION = 1

interface PersistedSchema {
  version: number
  facts: TemporalFact[]
}

export class TemporalFactStore {
  private static instance: TemporalFactStore
  private log = LogManager.getInstance()
  private facts: Map<string, TemporalFact> = new Map()

  // ── #006 写路径纪律(与 MemoryVectorStore 同款) ─────────────────────
  private writeChain: Promise<void> = Promise.resolve()
  private persistTimer: NodeJS.Timeout | null = null
  /** 持久化路径(测试可覆盖; 默认 getHost().userData/hermes-memory/temporal-facts.json) */
  private persistPath: string | null = null
  /** 容量上限(生产锁 TEMPORAL_MAX_FACTS; 测试可注入小值验淘汰) */
  private maxF: number = TEMPORAL_MAX_FACTS
  /** N3 先载后写标志 */
  private hasLoaded: boolean = false

  // ── 测试辅助(仅测试消费, 生产零调用) ──────────────────────────────
  __setPersistencePathForTest(p: string | null): void {
    this.persistPath = p
    this.hasLoaded = false
  }
  __setMaxFactsForTest(n: number): void { this.maxF = n }
  __loadFromDiskForTest(): void {
    this.hasLoaded = false
    this.loadFromDisk()
  }
  /** 测试独立实例工厂(绕过单例), 生产用 getInstance() */
  static __forTest(): TemporalFactStore {
    const s = Object.create(TemporalFactStore.prototype) as TemporalFactStore
    s.log = LogManager.getInstance()
    s.facts = new Map()
    s.writeChain = Promise.resolve()
    s.persistTimer = null
    s.persistPath = null
    s.maxF = TEMPORAL_MAX_FACTS
    s.hasLoaded = false
    return s
  }
  /** 测试显式同步落盘 */
  __flushNow(): Promise<void> { return this.persistNow() }

  private constructor() {
    this.loadFromDisk()
  }

  public static getInstance(): TemporalFactStore {
    if (!TemporalFactStore.instance) TemporalFactStore.instance = new TemporalFactStore()
    return TemporalFactStore.instance
  }

  /** 持久化文件路径(与 vector-cache.json 同目录 — 语义记忆簇) */
  private cachePath(): string {
    if (this.persistPath) return this.persistPath
    return path.join(getHost().getPath('userData'), 'hermes-memory', 'temporal-facts.json')
  }

  // ── 写路径 ─────────────────────────────────────────────────────────

  /**
   * 登记事实(幂等键 = id: 同 id 覆盖)。record 后立即淘汰检查 + 调度落盘。
   * 返回实际生效的事实(覆盖时返回新值)。
   */
  record(fact: TemporalFact): TemporalFact {
    if (!this.hasLoaded) this.loadFromDisk()
    // 同 id 已存在且正文不同 → 覆盖(来源记忆被改写后重新派生的场景)
    this.facts.set(fact.id, fact)
    this.enforceCapacity()
    this.schedulePersist()
    return fact
  }

  /**
   * 关闭某来源的全部有效事实区间(supersede 的时序侧动作)。
   * 返回被失效的事实列表(幂等: 重复调用第二次返回空)。
   */
  closeFactsForSource(sourceId: string, at: number = Date.now()): TemporalFact[] {
    if (!this.hasLoaded) this.loadFromDisk()
    const { updated, closed } = planInvalidationForSource(Array.from(this.facts.values()), sourceId, at)
    if (closed.length === 0) return closed
    this.facts = new Map(updated.map((f) => [f.id, f]))
    this.schedulePersist()
    return closed
  }

  /** 清空(测试/重置用; 同步落盘防重启复活) */
  clear(): void {
    this.facts.clear()
    this.schedulePersist()
  }

  // ── 读路径 ─────────────────────────────────────────────────────────

  /** 全量快照(只读副本, 调用方不可篡改内部态) */
  snapshot(): TemporalFact[] {
    if (!this.hasLoaded) this.loadFromDisk()
    return Array.from(this.facts.values())
  }

  /** 某来源的全部事实(含已失效, as-of 回放用) */
  factsForSource(sourceId: string): TemporalFact[] {
    if (!this.hasLoaded) this.loadFromDisk()
    return Array.from(this.facts.values()).filter((f) => f.sourceId === sourceId)
  }

  /**
   * sourceId → 时效状态索引(召回调整的唯一输入)。
   * 每次 recall 构建一次: O(n), n ≤ 500, 微秒级。
   */
  validityBySource(): Map<string, SourceTemporalState> {
    return this.buildValidityIndex((list) => temporalStateOf(list))
  }

  /**
   * sourceId → 时效状态索引 **截至时刻 at**(inc-221, 锚点条件化召回的输入)。
   * 与 validityBySource 同构, 但「当前」重定义为「知识时间轴在 at 时刻成立」
   * (temporalStateAt 口径): 被 supersede 关闭区间的来源, 锚定到关闭时刻之前
   * 仍是「当前」 —— Mem0 式 Observation Date grounding 的数据基础。
   */
  validityBySourceAt(at: number): Map<string, SourceTemporalState> {
    return this.buildValidityIndex((list) => temporalStateAt(list, at))
  }

  /** 共享分组 + 状态汇总: 两个索引只差汇总口径(此刻 vs 锚点时刻) */
  private buildValidityIndex(
    stateOf: (list: TemporalFact[]) => SourceTemporalState | null,
  ): Map<string, SourceTemporalState> {
    if (!this.hasLoaded) this.loadFromDisk()
    const bySource = new Map<string, TemporalFact[]>()
    for (const f of this.facts.values()) {
      const list = bySource.get(f.sourceId)
      if (list) list.push(f)
      else bySource.set(f.sourceId, [f])
    }
    const out = new Map<string, SourceTemporalState>()
    for (const [sourceId, list] of bySource) {
      const state = stateOf(list)
      if (state) out.set(sourceId, state)
    }
    return out
  }

  // ── 容量淘汰 ───────────────────────────────────────────────────────

  /**
   * 淘汰纪律: 先失效后新鲜(见文件头注释)。
   * 已失效事实按 invalidatedAt 升序淘汰; 不足时按 observedAt 升序淘汰有效事实。
   */
  private enforceCapacity(): void {
    if (this.facts.size <= this.maxF) return
    const all = Array.from(this.facts.values())
    const invalidated = all
      .filter((f) => f.invalidatedAt !== null)
      .sort((a, b) => (a.invalidatedAt ?? 0) - (b.invalidatedAt ?? 0))
    const valid = all
      .filter((f) => f.invalidatedAt === null)
      .sort((a, b) => a.observedAt - b.observedAt)
    // 淘汰序: 失效在前, 有效在后; 各自按时间升序(最旧先走)
    const evictionOrder = [...invalidated, ...valid]
    let excess = this.facts.size - this.maxF
    for (const f of evictionOrder) {
      if (excess <= 0) break
      this.facts.delete(f.id)
      excess--
    }
  }

  // ── 落盘(N1 串行 + N2 debounce + 原子 rename) ─────────────────────

  private schedulePersist(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = this.schedulePersistDebounce()
      return
    }
    this.persistTimer = this.schedulePersistDebounce()
  }

  private schedulePersistDebounce(): NodeJS.Timeout {
    return setTimeout(() => {
      this.persistTimer = null
      const p = this.writeChain.then(() => this.persistNow())
      this.writeChain = p.catch(() => {})
    }, PERSIST_DEBOUNCE_MS)
  }

  async flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    const p = this.writeChain.then(() => this.persistNow())
    this.writeChain = p.catch(() => {})
    return p
  }

  private async persistNow(): Promise<void> {
    const file = this.cachePath()
    try {
      const dir = path.dirname(file)
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      const payload: PersistedSchema = {
        version: SCHEMA_VERSION,
        facts: Array.from(this.facts.values()),
      }
      const tmp = `${file}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
      // 原子替换: Windows/POSIX 的 rename 均可直接覆盖已存在目标(与向量库同一结论)
      fs.renameSync(tmp, file)
    } catch (e) {
      this.log.warn('[TemporalFactStore] 落盘失败(内存态不受影响)', e)
    }
  }

  private loadFromDisk(): void {
    if (this.hasLoaded) return
    this.hasLoaded = true
    try {
      const file = this.cachePath()
      if (!fs.existsSync(file)) return
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as PersistedSchema
      if (!raw || raw.version !== SCHEMA_VERSION || !Array.isArray(raw.facts)) return
      for (const f of raw.facts) {
        // 最小完整性校验: 缺关键字段的坏条目直接丢弃, 不毒化索引
        if (!f || typeof f.id !== 'string' || typeof f.sourceId !== 'string' || typeof f.observedAt !== 'number') continue
        this.facts.set(f.id, f)
      }
    } catch (e) {
      this.log.warn('[TemporalFactStore] 加载失败(按空库继续)', e)
    }
  }
}
