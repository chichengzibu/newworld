/**
 * 社区摘要存储(inc-210) —— GraphCommunity 检测产物的持久化外壳。
 *
 * 【持久化纪律 —— 全量沿用 #006 N1-N3, 与 MemoryVectorStore/TemporalFactStore/EntityGraphStore 同款】
 *   N1 写队列串行落盘; N2 debounce 500ms + .tmp 原子 rename; N3 构造先载后写。
 * 路径 userData/hermes-memory/community-summaries.json —— 语义记忆簇第四件套
 * (vector-cache / temporal-facts / entity-graph / community-summaries)。
 *
 * 【容量与淘汰】
 *   记录 200(COMMUNITY_MAX_RECORDS): updatedAt 升序淘汰(最久未更新先走) ——
 *   社区是图谱的派生视图, 成员变更后旧摘要本就要被覆盖, 淘汰陈旧记录只影响历史查询面。
 *
 * 【与检测器的契约】
 *   put 的调用方(HermesAdapter.buildCommunitySummaries)负责指纹比对:
 *   成员未变 → 不调 LLM 不 put; 成员变更 → 重新摘要后 put 覆盖(id 相同, 成员不同)。
 *   本存储只做存取与有界性, 不做摘要语义判断。
 */
import * as fs from 'fs'
import * as path from 'path'
import { getHost } from '../platform/runtime'
import { LogManager } from '../core/LogManager'

const PERSIST_DEBOUNCE_MS = 500
const SCHEMA_VERSION = 1

/** 社区摘要记录上限(最久未更新先走) */
export const COMMUNITY_MAX_RECORDS = 200

export interface CommunityRecord {
  /** 'com_' + 成员指纹(GraphCommunity 内核产出, 确定性) */
  id: string
  /** 成员指纹 —— 变更检测依据(与记录内 memberIds 自洽) */
  fingerprint: string
  /** 成员实体 id(重要度降序快照; 成员变更后由新记录整体替换) */
  memberIds: string[]
  title: string
  summary: string
  createdAt: number
  updatedAt: number
}

interface PersistedSchema {
  version: number
  communities: CommunityRecord[]
}

export class CommunityStore {
  private static instance: CommunityStore
  private log = LogManager.getInstance()
  private records: CommunityRecord[] = []

  private writeChain: Promise<void> = Promise.resolve()
  private persistTimer: NodeJS.Timeout | null = null
  private persistPath: string | null = null
  private hasLoaded: boolean = false

  // ── 测试辅助 ───────────────────────────────────────────────────────
  __setPersistencePathForTest(p: string | null): void {
    this.persistPath = p
    this.hasLoaded = false
  }
  __loadFromDiskForTest(): void {
    this.hasLoaded = false
    this.loadFromDisk()
  }
  static __forTest(): CommunityStore {
    const s = Object.create(CommunityStore.prototype) as CommunityStore
    s.log = LogManager.getInstance()
    s.records = []
    s.writeChain = Promise.resolve()
    s.persistTimer = null
    s.persistPath = null
    s.hasLoaded = false
    return s
  }
  __flushNow(): Promise<void> { return this.persistNow() }

  private constructor() {
    this.loadFromDisk()
  }

  public static getInstance(): CommunityStore {
    if (!CommunityStore.instance) CommunityStore.instance = new CommunityStore()
    return CommunityStore.instance
  }

  private cachePath(): string {
    if (this.persistPath) return this.persistPath
    return path.join(getHost().getPath('userData'), 'hermes-memory', 'community-summaries.json')
  }

  // ── 读路径 ─────────────────────────────────────────────────────────

  snapshot(): CommunityRecord[] {
    if (!this.hasLoaded) this.loadFromDisk()
    return this.records
  }

  get(id: string): CommunityRecord | undefined {
    if (!this.hasLoaded) this.loadFromDisk()
    return this.records.find((r) => r.id === id)
  }

  /** 成员反查: 该实体参与的社区记录(未来查询面的输入)。 */
  findByEntityId(entityId: string): CommunityRecord[] {
    if (!this.hasLoaded) this.loadFromDisk()
    if (!entityId) return []
    return this.records.filter((r) => Array.isArray(r.memberIds) && r.memberIds.includes(entityId))
  }

  // ── 写路径 ─────────────────────────────────────────────────────────

  /**
   * 写入/覆盖一条社区摘要(按 id 替换)。容量超限淘汰最久未更新者。
   * 调用方负责指纹语义(见文件头契约); 本方法不做内容校验之外的判断。
   */
  put(record: CommunityRecord): void {
    if (!this.hasLoaded) this.loadFromDisk()
    if (!record || !record.id) return
    const idx = this.records.findIndex((r) => r.id === record.id)
    if (idx >= 0) this.records[idx] = record
    else this.records.push(record)
    this.records = this.enforceCapacity(this.records)
    this.schedulePersist()
  }

  /**
   * 删除一条记录(按 id)。调用方用于同步剪枝: 指纹与当前图谱任何社区都不匹配的
   * 陈旧摘要(成员变更未及重摘要/社区跌破门槛)应当移除 —— 宁缺毋错。
   */
  remove(id: string): boolean {
    if (!this.hasLoaded) this.loadFromDisk()
    const before = this.records.length
    this.records = this.records.filter((r) => r.id !== id)
    if (this.records.length !== before) this.schedulePersist()
    return this.records.length !== before
  }

  clear(): void {
    this.records = []
    this.schedulePersist()
  }

  // ── 容量治理 ───────────────────────────────────────────────────────

  private enforceCapacity(records: CommunityRecord[]): CommunityRecord[] {
    if (records.length <= COMMUNITY_MAX_RECORDS) return records
    // 淘汰序 = updatedAt 升序(最久未更新先走) → 保留按降序取前 MAX
    const sorted = [...records].sort((a, b) => b.updatedAt - a.updatedAt)
    return sorted.slice(0, COMMUNITY_MAX_RECORDS)
  }

  // ── 落盘(N1 + N2 + 原子 rename) ───────────────────────────────────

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
        communities: this.records,
      }
      const tmp = `${file}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
      fs.renameSync(tmp, file)
    } catch (e) {
      this.log.warn('[CommunityStore] 落盘失败(内存态不受影响)', e)
    }
  }

  private loadFromDisk(): void {
    if (this.hasLoaded) return
    this.hasLoaded = true
    try {
      const file = this.cachePath()
      if (!fs.existsSync(file)) return
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as PersistedSchema
      if (!raw || raw.version !== SCHEMA_VERSION) return
      if (Array.isArray(raw.communities)) {
        this.records = raw.communities.filter(
          (r) =>
            r &&
            typeof r.id === 'string' &&
            typeof r.fingerprint === 'string' &&
            Array.isArray(r.memberIds) &&
            typeof r.title === 'string' &&
            typeof r.summary === 'string',
        )
      }
    } catch (e) {
      this.log.warn('[CommunityStore] 加载失败(按空存储继续)', e)
    }
  }
}
