/**
 * New World - electron/channel/InboundPinLedgerStore(inc-316)
 *
 * 入站置顶事件留痕的持久化层 —— persistedJson 版本化原子快照实现
 * (InboundReactionLedgerStore inc-311 / SlackThreadParticipationStore inc-262 同一存储引擎与偏离, 如实声明)。
 *
 * 【设计】与 InboundReactionLedgerStore 同构:
 *  - 纯快照存储: 台账持有内存真源, 每次 push 整表快照落盘(有界 200, 置顶事件低频无写放大顾虑);
 *  - 磁盘数据是不可信输入: 载入逐条形状校验(chatRef/messageRef 必备非空, action 枚举,
 *    operatorId/itemType 可选字符串, atMs 可选有限数), 非法条目丢弃;
 *  - 存储失败非致命: 读写异常只 warn 不抛 —— 存储故障不得拖垮入站路径。
 */

import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import { readVersionedJson, writeVersionedJson, isPlainRecord } from '../core/persistedJson'
import { getHost } from '../platform/runtime'
import type { ChannelInboundPinEvent } from '../contracts/types'

/** 留痕文件 schema 版本(readVersionedJson/writeVersionedJson 口径) */
export const INBOUND_PIN_LEDGER_SCHEMA_VERSION = 1

/** 磁盘条目形状校验收口: 非法条目丢弃, 合法条目逐字段重建(磁盘数据是不可信输入) */
function coercePinEvent(raw: unknown): ChannelInboundPinEvent | undefined {
  if (!isPlainRecord(raw)) return undefined
  const chatRef = typeof raw.chatRef === 'string' && raw.chatRef ? raw.chatRef : undefined
  const messageRef = typeof raw.messageRef === 'string' && raw.messageRef ? raw.messageRef : undefined
  if (!chatRef || !messageRef) return undefined
  if (raw.action !== 'pinned' && raw.action !== 'unpinned') return undefined
  const ev: ChannelInboundPinEvent = { chatRef, messageRef, action: raw.action }
  if (typeof raw.operatorId === 'string' && raw.operatorId) ev.operatorId = raw.operatorId
  if (typeof raw.itemType === 'string' && raw.itemType) ev.itemType = raw.itemType
  if (typeof raw.atMs === 'number' && Number.isFinite(raw.atMs)) ev.atMs = raw.atMs
  return ev
}

/**
 * InboundPinLedgerStore: 置顶事件留痕快照存储(版本化 JSON, 原子写)。
 * 路径默认 userData/inbound-pin-ledger-<channelId>.json; 测试可注入任意路径。
 */
export class InboundPinLedgerStore {
  private readonly log = LogManager.getInstance()

  constructor(private readonly filePath: string) {}

  /** 默认路径(userData/inbound-pin-ledger-<channelId>.json, 通道各自文件) */
  static defaultPath(channelId: string): string {
    return path.join(getHost().getPath('userData'), 'inbound-pin-ledger-' + channelId + '.json')
  }

  /** 载入 + 形状校验(保持文件内顺序 = 到达顺序); 文件缺失 → []; 损坏/未来 schema → 空表(持久层自恢复, 非致命) */
  load(): ChannelInboundPinEvent[] {
    let result
    try {
      result = readVersionedJson(this.filePath, INBOUND_PIN_LEDGER_SCHEMA_VERSION)
    } catch (e) {
      this.log.warn('[InboundPinLedger] 读取失败(非致命, 以空留痕继续)', e)
      return []
    }
    if (result.kind !== 'loaded') {
      if (result.kind !== 'missing') {
        this.log.warn('[InboundPinLedger] 留痕文件 ' + result.kind + '(非致命, 以空留痕继续)', result.error)
      }
      return []
    }
    if (!isPlainRecord(result.value)) return []
    const raw = result.value.events
    if (!Array.isArray(raw)) return []
    const entries: ChannelInboundPinEvent[] = []
    for (const item of raw) {
      const rec = coercePinEvent(item)
      if (rec) entries.push(rec)
    }
    return entries
  }

  /** 整表快照落盘(原子写); 失败只 warn 不抛 —— 存储故障不得拖垮入站路径 */
  save(events: readonly ChannelInboundPinEvent[]): void {
    try {
      writeVersionedJson(this.filePath, INBOUND_PIN_LEDGER_SCHEMA_VERSION, {
        events: events.map((e) => ({
          chatRef: e.chatRef,
          messageRef: e.messageRef,
          action: e.action,
          ...(e.operatorId !== undefined ? { operatorId: e.operatorId } : {}),
          ...(e.itemType !== undefined ? { itemType: e.itemType } : {}),
          ...(e.atMs !== undefined ? { atMs: e.atMs } : {}),
        })),
      })
    } catch (e) {
      this.log.warn('[InboundPinLedger] 落盘失败(非致命, 内存留痕继续)', e)
    }
  }
}
