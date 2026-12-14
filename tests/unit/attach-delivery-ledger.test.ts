import { describe, it, expect, beforeEach } from 'vitest'
import * as path from 'node:path'
import {
  AttachDeliveryLedger,
  ATTACH_LEDGER_MAX_ENTRIES,
} from '../../electron/channel/AttachDeliveryLedger'
import { createAttachDelivery, ATTACH_MAX_PER_MESSAGE } from '../../electron/channel/AttachDelivery'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'

/**
 * inc-327: 附件投递台账单元测试 —— 有界环 + 逐路径诚实结果入账。
 * openclaw dead-letter 可见性纪律等价(有界列表 + 空态诚实 + 失败可见)。
 */
const okResult = { ok: true, platform: 'im-feishu' as const, durationMs: 1, fileSize: 1, stub: false }

beforeEach(() => {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
  AttachDeliveryLedger.getInstance().clear()
})

describe('inc-327: AttachDeliveryLedger 有界环', () => {
  it('record → list 新条目在前 + id/atMs 生成', () => {
    AttachDeliveryLedger.getInstance().record({ channelKind: 'im-telegram', channelId: 'c1', targetUserId: 'u1', requestedCount: 1, outcomes: [{ path: '/a', ok: true }] })
    AttachDeliveryLedger.getInstance().record({ channelKind: 'im-telegram', channelId: 'c1', targetUserId: 'u1', requestedCount: 1, outcomes: [{ path: '/b', ok: true }] })
    const list = AttachDeliveryLedger.getInstance().list()
    expect(list).toHaveLength(2)
    expect(list[0].outcomes[0].path).toBe('/b')
    expect(list[1].outcomes[0].path).toBe('/a')
    expect(list[0].id).toMatch(/^att-/)
    expect(list[0].atMs).toBeGreaterThan(0)
  })

  it('超上限逐出最旧(有界环)', () => {
    for (let i = 0; i < ATTACH_LEDGER_MAX_ENTRIES + 5; i++) {
      AttachDeliveryLedger.getInstance().record({ channelKind: 'im-telegram', channelId: 'c', targetUserId: 'u', requestedCount: 1, outcomes: [{ path: '/p' + i, ok: true }] })
    }
    const list = AttachDeliveryLedger.getInstance().list()
    expect(list).toHaveLength(ATTACH_LEDGER_MAX_ENTRIES)
    expect(list[0].outcomes[0].path).toBe('/p' + (ATTACH_LEDGER_MAX_ENTRIES + 4))
    expect(list[ATTACH_LEDGER_MAX_ENTRIES - 1].outcomes[0].path).toBe('/p5')
  })

  it('list(limit) 取前 N 条(新在前)', () => {
    for (let i = 0; i < 5; i++) {
      AttachDeliveryLedger.getInstance().record({ channelKind: 'im-telegram', channelId: 'c', targetUserId: 'u', requestedCount: 1, outcomes: [{ path: '/p' + i, ok: true }] })
    }
    const list = AttachDeliveryLedger.getInstance().list(3)
    expect(list).toHaveLength(3)
    expect(list[0].outcomes[0].path).toBe('/p4')
    expect(list[2].outcomes[0].path).toBe('/p2')
  })

  it('clear 清空', () => {
    AttachDeliveryLedger.getInstance().record({ channelKind: 'im-telegram', channelId: 'c', targetUserId: 'u', requestedCount: 1, outcomes: [] })
    AttachDeliveryLedger.getInstance().clear()
    expect(AttachDeliveryLedger.getInstance().list()).toEqual([])
  })
})

describe('inc-327: createAttachDelivery 台账入账', () => {
  it('根内成功 → 入账 ok:true + messageId + requestedCount', async () => {
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async () => ({ ...okResult, messageId: 'm-9' }),
    })
    const p = path.join('/data/media', 'a.png')
    await delivery({ channelKind: 'im-telegram', channelId: 'im-telegram', targetUserId: 'u1', paths: [p] })
    const list = AttachDeliveryLedger.getInstance().list()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ channelKind: 'im-telegram', channelId: 'im-telegram', targetUserId: 'u1', requestedCount: 1 })
    expect(list[0].outcomes).toEqual([{ path: p, ok: true, messageId: 'm-9' }])
  })

  it('根外丢弃 → 诚实入账 ok:false(不触上传)', async () => {
    let called = 0
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async () => { called += 1; return okResult },
    })
    await delivery({ channelKind: 'im-telegram', channelId: 'im-telegram', targetUserId: 'u1', paths: ['/etc/passwd'] })
    expect(called).toBe(0)
    const list = AttachDeliveryLedger.getInstance().list()
    expect(list).toHaveLength(1)
    expect(list[0].outcomes[0]).toMatchObject({ ok: false, error: 'path is outside allowed roots' })
  })

  it('无上传面通道(im-qq)诚实跳过也入账', async () => {
    const delivery = createAttachDelivery({ resolveRoot: () => '/data/media', upload: async () => okResult })
    await delivery({ channelKind: 'im-qq', channelId: 'im-qq', targetUserId: 'u1', paths: [path.join('/data/media', 'a.png')] })
    const list = AttachDeliveryLedger.getInstance().list()
    expect(list).toHaveLength(1)
    expect(list[0].outcomes[0]).toMatchObject({ ok: false, error: 'channel kind has no outbound attachment upload' })
  })

  it('超封顶 → outcomes 截断至封顶, requestedCount 诚实保留全数', async () => {
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async () => okResult,
    })
    const paths = Array.from({ length: ATTACH_MAX_PER_MESSAGE + 2 }, (_, i) => path.join('/data/media', 'p' + i + '.png'))
    await delivery({ channelKind: 'im-telegram', channelId: 'im-telegram', targetUserId: 'u1', paths })
    const list = AttachDeliveryLedger.getInstance().list()
    expect(list).toHaveLength(1)
    expect(list[0].requestedCount).toBe(ATTACH_MAX_PER_MESSAGE + 2)
    expect(list[0].outcomes).toHaveLength(ATTACH_MAX_PER_MESSAGE)
  })
})
