/**
 * New World - channel / AttachDeliveryLedger (inc-327 附件投递结果可见面)
 * ═══════════════════════════════════════════════════════════════
 * 附件投递([[attach:<path>]] 指令 → 根守卫 → 平台映射上传)结果台账:
 * 每次投递逐条记录(时间/通道/目标/逐路径结果), 供 IPC 查询面与 IM 管理页面板消费。
 *
 * 【纪律(openclaw dead-letter 可见性纪律等价)】
 *  - 有界环: 至多 ATTACH_LEDGER_MAX_ENTRIES 条, 超限逐出最旧(openclaw 列表默认 limit 100);
 *  - 诚实入账: 根守卫丢弃 / 无上传面 / 上传失败均如实记录(ok:false + error),
 *    失败可见可解释, 不静默吞;
 *  - requestedCount = 回复携带附件指令数 —— 超出单消息封顶的路径未尝试投递, 如实可见;
 *  - 持久化面(inc-331): 入账即落盘 userData/attach-delivery-ledger.json(有界环同步), 启动加载
 *    (损坏/畸形诚实从空开始); 宿主未注入(单测/早期启动)自动退化为纯内存面(如实声明)。
 *    附件为本地文件引用, 恢复重投需文件仍存在 —— 缺位由重投面诚实回报。
 *  - 落盘面(inc-337): record 防抖调度(窗内多次入账合并一次落盘) + 临时文件/rename
 *    原子替换(崩溃不损坏台账文件); clear 与退出路径(shutdownChannels)即时落盘;
 *    启动加载清扫原子写临时残留。
 */

import type { AttachDeliveryOutcome } from './AttachDelivery'
import type { ChannelKind } from './ChannelTypes'
import { EventBus } from '../runtime/bridge/EventBus'
import { LogManager } from '../core/LogManager'
import { getHost, hasHost } from '../platform/runtime'
import * as fs from 'node:fs'
import * as path from 'node:path'

/** 附件投递台账条目 */
export interface AttachDeliveryLedgerEntry {
  id: string
  atMs: number
  channelKind: ChannelKind
  channelId: string
  targetUserId: string
  /** 回复携带的附件指令数(超封顶部分未尝试投递, 诚实可见) */
  requestedCount: number
  outcomes: AttachDeliveryOutcome[]
  /** 【inc-328】重投血缘: 本次尝试指向的原始台账条目 id(缺位 = 原始投递非重投) */
  sourceId?: string
}

/** 台账上限(有界环; openclaw dead-letter 默认 limit 100 纪律等价) */
export const ATTACH_LEDGER_MAX_ENTRIES = 100

/** 台账持久化文件名(userData 下; inc-331) */
export const ATTACH_LEDGER_STORE_FILE = 'attach-delivery-ledger.json'

/** 【inc-337】落盘防抖窗(ms): 窗内多次入账合并一次落盘(openclaw 入站队列以 SQLite 事务合并, JSON 面等价纪律 = 短窗合并 + 退出即时写) */
export const ATTACH_LEDGER_PERSIST_DEBOUNCE_MS = 200

/** 台账录入入参(id/atMs 由 record 生成) */
export type AttachDeliveryLedgerInput = Omit<AttachDeliveryLedgerEntry, 'id' | 'atMs'>

/** 【inc-331】加载期条目净化: 缺关键键/类型不符诚实丢弃(不假装, 不崩主进程) */
function sanitizeLedgerEntry(raw: unknown): AttachDeliveryLedgerEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  if (typeof e.id !== 'string' || !e.id) return null
  if (typeof e.atMs !== 'number' || !Number.isFinite(e.atMs)) return null
  if (typeof e.channelKind !== 'string' || !e.channelKind) return null
  if (typeof e.channelId !== 'string') return null
  if (typeof e.targetUserId !== 'string') return null
  if (typeof e.requestedCount !== 'number' || !Number.isFinite(e.requestedCount)) return null
  if (!Array.isArray(e.outcomes)) return null
  const outcomes = e.outcomes.filter(
    (o): o is AttachDeliveryOutcome =>
      !!o && typeof o === 'object' &&
      typeof (o as { path?: unknown }).path === 'string' &&
      typeof (o as { ok?: unknown }).ok === 'boolean',
  )
  const entry: AttachDeliveryLedgerEntry = {
    id: e.id,
    atMs: e.atMs,
    channelKind: e.channelKind as AttachDeliveryLedgerEntry['channelKind'],
    channelId: e.channelId,
    targetUserId: e.targetUserId,
    requestedCount: e.requestedCount,
    outcomes,
  }
  if (typeof e.sourceId === 'string' && e.sourceId) entry.sourceId = e.sourceId
  return entry
}

class AttachDeliveryLedgerStore {
  private log = LogManager.getInstance()
  private entries: AttachDeliveryLedgerEntry[] = []
  private seq = 0
  /** 【inc-337】防抖调度定时器(unref 不阻止进程退出; 无待写时为 null) */
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  /** 【inc-337】原子写临时文件序号(同进程内临时文件名唯一) */
  private writeSeq = 0
  /** 【inc-337】原子替换落盘成功计数(观测面: 防抖合并效果直接可验; 失败尝试不计) */
  private writeCount = 0

  constructor() {
    this.loadFromDisk()
  }
  /** 记录一次投递(新条目在前; 超上限逐出最旧) */
  record(input: AttachDeliveryLedgerInput): AttachDeliveryLedgerEntry {
    this.seq += 1
    const entry: AttachDeliveryLedgerEntry = {
      id: 'att-' + Date.now() + '-' + this.seq,
      atMs: Date.now(),
      ...input,
    }
    this.entries.unshift(entry)
    if (this.entries.length > ATTACH_LEDGER_MAX_ENTRIES) {
      this.entries.length = ATTACH_LEDGER_MAX_ENTRIES
    }
    // 【inc-337】入账防抖调度(inc-331 入账即落盘演进: 窗内多次入账合并一次落盘; 原子写见 writeNow)
    this.schedulePersist()
    // 【inc-329】台账入账事件面 —— 投递/重投同源(轻量 payload: 渲染端收后节流整表刷新,
    // outcomes 不随事件重复携带防载荷膨胀; openclaw event-bus emit/subscribe 纪律等价)
    void EventBus.getInstance().publish(
      'im:channel:attach:recorded',
      {
        id: entry.id,
        atMs: entry.atMs,
        channelKind: entry.channelKind,
        channelId: entry.channelId,
        ...(entry.sourceId ? { sourceId: entry.sourceId } : {}),
      },
      'AttachDeliveryLedger',
    )
    return entry
  }

  /** 【inc-328】按 id 查找(重投面消费; 缺位/已被有界环逐出 → undefined 诚实) */
  get(id: string): AttachDeliveryLedgerEntry | undefined {
    return this.entries.find((e) => e.id === id)
  }

  /** 查询(新在前; limit 缺省 = 全量有界集) */
  list(limit?: number): AttachDeliveryLedgerEntry[] {
    if (typeof limit === 'number' && limit > 0) return this.entries.slice(0, limit)
    return [...this.entries]
  }

  /** 清空(测试隔离 / 人工复位; inc-331 同步清盘) */
  clear(): void {
    this.entries = []
    this.seq = 0
    // 【inc-337】清盘保持同步即时落盘(人工复位/测试隔离语义不变; 取消待决防抖写)
    this.flushPersist()
  }

  /** 【inc-331】持久化路径(userData 下; 仅宿主注入后可用) */
  private storePath(): string {
    return path.join(getHost().getPath('userData'), ATTACH_LEDGER_STORE_FILE)
  }

  /** 【inc-331】启动加载: 无宿主/缺位静默; 损坏诚实从空; 畸形条目逐条过滤 */
  private loadFromDisk(): void {
    try {
      if (!hasHost()) return // 宿主未注入(单测/早期启动): 纯内存面(如实声明)
      this.sweepTempFiles() // 【inc-337】清扫崩溃/中断遗留的原子写临时残留
      const p = this.storePath()
      if (!fs.existsSync(p)) return
      const raw: unknown = JSON.parse(fs.readFileSync(p, 'utf-8'))
      if (!Array.isArray(raw)) {
        this.log.warn('[AttachDeliveryLedger] 台账文件非数组, 诚实从空开始')
        return
      }
      const loaded = raw
        .map(sanitizeLedgerEntry)
        .filter((e): e is AttachDeliveryLedgerEntry => e !== null)
      this.entries = loaded.slice(0, ATTACH_LEDGER_MAX_ENTRIES)
      this.seq = this.entries.length
      this.log.info('[AttachDeliveryLedger] 台账已加载', { entries: this.entries.length })
    } catch (e) {
      this.log.warn('[AttachDeliveryLedger] 台账加载失败, 诚实从空开始', e)
    }
  }

  /** 【inc-337】清扫原子写临时残留(仅清本台账前缀文件; 崩溃/中断遗留, 诚实清理不假装已消费) */
  private sweepTempFiles(): void {
    try {
      const dir = path.dirname(this.storePath())
      if (!fs.existsSync(dir)) return
      const prefix = ATTACH_LEDGER_STORE_FILE + '.tmp-'
      for (const name of fs.readdirSync(dir)) {
        if (!name.startsWith(prefix)) continue
        try {
          fs.unlinkSync(path.join(dir, name))
        } catch (e) {
          this.log.warn('[AttachDeliveryLedger] 临时残留清理失败(忽略)', e)
        }
      }
    } catch (e) {
      this.log.warn('[AttachDeliveryLedger] 临时残留扫描失败(忽略)', e)
    }
  }

  /** 【inc-337】防抖调度: 窗内多次入账合并一次落盘(突发投递/重投续排只写一次; unref 不阻止进程退出) */
  private schedulePersist(): void {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.writeNow()
    }, ATTACH_LEDGER_PERSIST_DEBOUNCE_MS)
    this.persistTimer.unref?.()
  }

  /** 【inc-337】落盘成功计数读取(实例构建以来累计; 观测面/测试消费) */
  getPersistWriteCount(): number {
    return this.writeCount
  }

  /** 【inc-337】即时落盘(公开面): 取消待决调度后立即写; 失败非致命。clear/退出路径(shutdownChannels)消费 */
  flushPersist(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    this.writeNow()
  }

  /** 【inc-337】实际落盘: 临时文件 + rename 原子替换(inc-331 整表写演进; openclaw 入站队列以 SQLite 事务崩溃安全, JSON 面等价纪律 = 原子替换); 失败非致命且清理临时残留 */
  private writeNow(): void {
    if (!hasHost()) return
    const p = this.storePath()
    this.writeSeq += 1
    const tmp = p + '.tmp-' + process.pid + '-' + this.writeSeq
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify(this.entries, null, 2), 'utf-8')
      fs.renameSync(tmp, p)
      this.writeCount += 1
    } catch (e) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
      } catch (cleanupErr) {
        this.log.warn('[AttachDeliveryLedger] 临时文件清理失败(忽略)', cleanupErr)
      }
      this.log.warn('[AttachDeliveryLedger] 台账落盘失败(非致命)', e)
    }
  }
}

export class AttachDeliveryLedger {
  private static instance: AttachDeliveryLedgerStore
  private constructor() {}
  public static getInstance(): AttachDeliveryLedgerStore {
    if (!AttachDeliveryLedger.instance) AttachDeliveryLedger.instance = new AttachDeliveryLedgerStore()
    return AttachDeliveryLedger.instance
  }
  /** 【inc-337】已构建实例时即时冲刷待决防抖写(退出路径 shutdownChannels 消费; 不强制构建) */
  public static flushIfActive(): void {
    if (AttachDeliveryLedger.instance) AttachDeliveryLedger.instance.flushPersist()
  }
}
