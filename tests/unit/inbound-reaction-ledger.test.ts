/**
 * inc-311: 入站反应事件留痕持久化测试 —— InboundReactionLedger + InboundReactionLedgerStore
 *
 * 锁住红线:
 *  ① push → 整表快照落盘 → 新实例(重启等价)恢复且保持到达顺序;
 *  ② 有界 200: 内存与磁盘同裁剪(逐出最旧);
 *  ③ 磁盘是不可信输入: 损坏文件 → 空表自恢复; 非法条目逐条丢弃;
 *  ④ 存储失败非致命: 落盘故障只 warn, 内存留痕与订阅派发继续;
 *  ⑤ 无 store = 纯内存(测试注入语义不变);
 *  ⑥ 通道具名接线: 同 id 两实例(重启等价)共享持久留痕。
 */
import { describe, it, expect } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

import * as fsNode from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { InboundReactionLedger, INBOUND_REACTION_LEDGER_LIMIT } from '../../electron/channel/InboundReactionLedger'
import { InboundReactionLedgerStore, INBOUND_REACTION_LEDGER_SCHEMA_VERSION } from '../../electron/channel/InboundReactionLedgerStore'
import { writeVersionedJson } from '../../electron/core/persistedJson'
import { TelegramChannel } from '../../electron/channel/TelegramChannel'

let dirSeq = 0
function tmpPath(name = 'ledger'): string {
  dirSeq += 1
  return path.join(os.tmpdir(), 'nw-rx-ledger-' + process.pid + '-' + dirSeq + '-' + name + '.json')
}

const mkEvent = (n: number) => ({ chatRef: 'c1', messageRef: 'm' + n, added: ['x'], removed: [] as string[] })

describe('inc-311: 入站反应事件留痕持久化(InboundReactionLedgerStore)', () => {
  it('push → 落盘 → 新实例恢复且保持到达顺序(重启等价)', () => {
    const p = tmpPath()
    const a = new InboundReactionLedger({ store: new InboundReactionLedgerStore(p) })
    a.push(mkEvent(1))
    a.push({ chatRef: 'c1', messageRef: 'm2', operatorId: 'ou_1', added: [], removed: ['y'], atMs: 1733999999000 })
    const b = new InboundReactionLedger({ store: new InboundReactionLedgerStore(p) })
    const recent = b.recent()
    expect(recent).toHaveLength(2)
    expect(recent[0].messageRef).toBe('m1')
    expect(recent[1]).toEqual({ chatRef: 'c1', messageRef: 'm2', operatorId: 'ou_1', added: [], removed: ['y'], atMs: 1733999999000 })
    fsNode.rmSync(p, { force: true })
  })

  it('有界 200: 内存与磁盘同裁剪(逐出最旧)', () => {
    const p = tmpPath()
    const a = new InboundReactionLedger({ store: new InboundReactionLedgerStore(p) })
    for (let i = 0; i < INBOUND_REACTION_LEDGER_LIMIT + 5; i++) a.push(mkEvent(i))
    const b = new InboundReactionLedger({ store: new InboundReactionLedgerStore(p) })
    const recent = b.recent()
    expect(recent).toHaveLength(INBOUND_REACTION_LEDGER_LIMIT)
    expect(recent[0].messageRef).toBe('m5')
    expect(recent[recent.length - 1].messageRef).toBe('m' + String(INBOUND_REACTION_LEDGER_LIMIT + 4))
    fsNode.rmSync(p, { force: true })
  })

  it('损坏文件 → 空表自恢复(持久层非致命)', () => {
    const p = tmpPath()
    fsNode.writeFileSync(p, '{{{ not json', 'utf8')
    const box = new InboundReactionLedger({ store: new InboundReactionLedgerStore(p) })
    expect(box.recent()).toHaveLength(0)
    box.push(mkEvent(1))
    expect(box.recent()).toHaveLength(1)
    fsNode.rmSync(p, { force: true })
  })

  it('非法条目逐条丢弃(磁盘数据是不可信输入)', () => {
    const p = tmpPath()
    writeVersionedJson(p, INBOUND_REACTION_LEDGER_SCHEMA_VERSION, {
      events: [
        { chatRef: 'c1', messageRef: 'm1', added: ['x'], removed: [] },
        { chatRef: '', messageRef: 'm2' },
        'garbage',
        { messageRef: 'm3' },
        { chatRef: 'c1', messageRef: 'm4', added: 'not-array', removed: 7, operatorId: 42, atMs: 'x' },
      ],
    })
    const box = new InboundReactionLedger({ store: new InboundReactionLedgerStore(p) })
    const recent = box.recent()
    expect(recent).toHaveLength(2)
    expect(recent[0].messageRef).toBe('m1')
    expect(recent[1].messageRef).toBe('m4')
    expect(recent[1].added).toEqual([])
    expect(recent[1].removed).toEqual([])
    expect('operatorId' in recent[1]).toBe(false)
    expect('atMs' in recent[1]).toBe(false)
    fsNode.rmSync(p, { force: true })
  })

  it('存储失败非致命: 落盘故障只 warn, 内存留痕与订阅派发继续', () => {
    // 路径组件被同名文件占据 → mkdirSync 抛 → store 收口 warn
    const blocker = tmpPath('blocker')
    fsNode.writeFileSync(blocker, 'x', 'utf8')
    const p = path.join(blocker, 'nested', 'ledger.json')
    const box = new InboundReactionLedger({ store: new InboundReactionLedgerStore(p) })
    const seen: unknown[] = []
    box.subscribe((ev) => { seen.push(ev) })
    box.push(mkEvent(1))
    expect(box.recent()).toHaveLength(1)
    expect(seen).toHaveLength(1)
    fsNode.rmSync(blocker, { force: true })
  })

  it('无 store = 纯内存(语义不变)', () => {
    const box = new InboundReactionLedger()
    box.push(mkEvent(1))
    expect(box.recent()).toHaveLength(1)
  })

  it('通道具名接线: 同 id 两实例(重启等价)共享持久留痕', () => {
    const a = new TelegramChannel('tg-persist-probe')
    a.__pushReactionEvent({ chatRef: 'c', messageRef: '1', added: ['x'], removed: [] })
    const b = new TelegramChannel('tg-persist-probe')
    const recent = b.recentReactionEvents()
    expect(recent).toHaveLength(1)
    expect(recent[0].messageRef).toBe('1')
  })
})
