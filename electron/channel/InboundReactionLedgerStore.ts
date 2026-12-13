/**
 * New World - electron/channel/InboundReactionLedgerStore（inc-311）
 *
 * 入站反应事件留痕的持久化层 —— persistedJson 版本化原子快照实现
 * (SlackThreadParticipationStore inc-262 / SendFailureLedger inc-239 同一存储引擎与偏离, 如实声明)。
 *
 * 【问题(inc-307~310 挂账)】InboundReactionLedger 为进程内存 FIFO 200 —— 重启即失,
 * 反应事件审计留痕无法跨重启存续(诚实缺口最大项)。openclaw 对标为持久 keyed store;
 * 本项目单进程 Electron 无多写者, persistedJson 原子写(同族偏离: 不引入原生依赖的重编译风险)。
 *
 * 【设计】
 *  - 纯快照存储: 台账持有内存真源, 每次 push 整表快照落盘(有界 200, 反应事件低频无写放大顾虑);
 *  - 磁盘数据是不可信输入: 载入逐条形状校验(chatRef/messageRef 必备非空, added/removed 字符串数组,
 *    operatorId/atMs 可选), 非法条目丢弃;
 *  - 存储失败非致命: 读写异常只 warn 不抛 —— 存储故障不得拖垮入站路径。
 */

import * as path from 'node:path'
import { LogManager } from '../core/LogManager'
import { readVersionedJson, writeVersionedJson, isPlainRecord } from '../core/persistedJson'
import { getHost } from '../platform/runtime'
import type { ChannelInboundReactionEvent } from '../contracts/types'

/** 留痕文件 schema 版本(readVersionedJson/writeVersionedJson 口径) */
export const INBOUND_REACTION_LEDGER_SCHEMA_VERSION = 1

/** 磁盘条目形状校验收口: 非法条目丢弃, 合法条目逐字段重建(磁盘数据是不可信输入) */
function coerceReactionEvent(raw: unknown): ChannelInboundReactionEvent | undefined {
  if (!isPlainRecord(raw)) return undefined
  const chatRef = typeof raw.chatRef === 'string' && raw.chatRef ? raw.chatRef : undefined
  const messageRef = typeof raw.messageRef === 'string' && raw.messageRef ? raw.messageRef : undefined
  if (!chatRef || !messageRef) return undefined
  const added = Array.isArray(raw.added) ? raw.added.filter((x): x is string => typeof x === 'string') : []
  const removed = Array.isArray(raw.removed) ? raw.removed.filter((x): x is string => typeof x === 'string') : []
  const ev: ChannelInboundReactionEvent = { chatRef, messageRef, added, removed }
  if (typeof raw.operatorId === 'string' && raw.operatorId) ev.operatorId = raw.operatorId
  if (typeof raw.atMs === 'number' && Number.isFinite(raw.atMs)) ev.atMs = raw.atMs
  return ev
}

/**
 * InboundReactionLedgerStore: 反应事件留痕快照存储(版本化 JSON, 原子写)。
 * 路径默认 userData/inbound-reaction-ledger-<channelId>.json; 测试可注入任意路径。
 */
export class InboundReactionLedgerStore {
  private readonly log = LogManager.getInstance()

  constructor(private readonly filePath: string) {}

  /** 默认路径(userData/inbound-reaction-ledger-<channelId>.json, 通道各自文件) */
  static defaultPath(channelId: string): string {
    return path.join(getHost().getPath('userData'), 'inbound-reaction-ledger-' + channelId + '.json')
  }

  /** 载入 + 形状校验(保持文件内顺序 = 到达顺序); 文件缺失 → []; 损坏/未来 schema → 空表(持久层自恢复, 非致命) */
  load(): ChannelInboundReactionEvent[] {
    let result
    try {
      result = readVersionedJson(this.filePath, INBOUND_REACTION_LEDGER_SCHEMA_VERSION)
    } catch (e) {
      this.log.warn('[InboundReactionLedger] 读取失败(非致命, 以空留痕继续)', e)
      return []
    }
    if (result.kind !== 'loaded') {
      if (result.kind !== 'missing') {
        this.log.warn(`[InboundReactionLedger] 留痕文件 ${result.kind}(非致命, 以空留痕继续)`, result.error)
      }
      return []
    }
    if (!isPlainRecord(result.value)) return []
    const raw = result.value.events
    if (!Array.isArray(raw)) return []
    const entries: ChannelInboundReactionEvent[] = []
    for (const item of raw) {
      const rec = coerceReactionEvent(item)
      if (rec) entries.push(rec)
    }
    return entries
  }

  /** 整表快照落盘(原子写); 失败只 warn 不抛 —— 存储故障不得拖垮入站路径 */
  save(events: readonly ChannelInboundReactionEvent[]): void {
    try {
      writeVersionedJson(this.filePath, INBOUND_REACTION_LEDGER_SCHEMA_VERSION, {
        events: events.map((e) => ({
          chatRef: e.chatRef,
          messageRef: e.messageRef,
          ...(e.operatorId !== undefined ? { operatorId: e.operatorId } : {}),
          added: [...e.added],
          removed: [...e.removed],
          ...(e.atMs !== undefined ? { atMs: e.atMs } : {}),
        })),
      })
    } catch (e) {
      this.log.warn('[InboundReactionLedger] 落盘失败(非致命, 内存留痕继续)', e)
    }
  }
}
