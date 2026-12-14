import { describe, it, expect, beforeEach } from 'vitest'
import * as path from 'node:path'
import * as fs from 'node:fs'
import * as os from 'node:os'
import {
  AttachDeliveryLedger,
  ATTACH_LEDGER_MAX_ENTRIES,
  ATTACH_LEDGER_PERSIST_DEBOUNCE_MS,
} from '../../electron/channel/AttachDeliveryLedger'
import { createAttachDelivery, createAttachResubmit, ATTACH_MAX_PER_MESSAGE } from '../../electron/channel/AttachDelivery'
import type { UploadArgs } from '../../electron/channel/FileTransferManager'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import { EventBus } from '../../electron/runtime/bridge/EventBus'
import { setHost } from '../../electron/platform/runtime'

/**
 * inc-327: 附件投递台账单元测试 —— 有界环 + 逐路径诚实结果入账。
 * openclaw dead-letter 可见性纪律等价(有界列表 + 空态诚实 + 失败可见)。
 */
const okResult = { ok: true, platform: 'im-feishu' as const, durationMs: 1, fileSize: 1, stub: false }

// 【inc-331】注入临时宿主目录 → 台账持久化面在单测中真实生效(独立 mkdtemp 目录互不污染)
const hostDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-attach-ledger-'))
setHost({ getPath: () => hostDir } as unknown as Parameters<typeof setHost>[0])

beforeEach(() => {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
  AttachDeliveryLedger.getInstance().clear()
  ;(AttachDeliveryLedger as unknown as { instance: unknown }).instance = null
  EventBus.getInstance().clear()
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

describe('inc-328: 附件重投面', () => {
  const p1 = path.join('/data/media', 'a.png')

  it('台账 get: 按 id 查找 + 缺位 undefined', () => {
    const entry = AttachDeliveryLedger.getInstance().record({ channelKind: 'im-telegram', channelId: 'c', targetUserId: 'u', requestedCount: 1, outcomes: [{ path: p1, ok: true }] })
    expect(AttachDeliveryLedger.getInstance().get(entry.id)).toMatchObject({ id: entry.id })
    expect(AttachDeliveryLedger.getInstance().get('att-missing')).toBeUndefined()
  })

  it('条目缺位 → not-found 诚实拒绝(不触上传)', async () => {
    let called = 0
    const resubmit = createAttachResubmit({ resolveRoot: () => '/data/media', upload: async () => { called += 1; return okResult } })
    const r = await resubmit('att-nope')
    expect(r.kind).toBe('not-found')
    expect(called).toBe(0)
  })

  it('无失败附件 → nothing-to-resubmit(不新增条目)', async () => {
    const delivery = createAttachDelivery({ resolveRoot: () => '/data/media', upload: async () => ({ ...okResult, messageId: 'm-1' }) })
    await delivery({ channelKind: 'im-telegram', channelId: 'im-telegram', targetUserId: 'u1', paths: [p1] })
    const entry = AttachDeliveryLedger.getInstance().list()[0]
    const resubmit = createAttachResubmit({ resolveRoot: () => '/data/media', upload: async () => okResult })
    const r = await resubmit(entry.id)
    expect(r.kind).toBe('nothing-to-resubmit')
    expect(AttachDeliveryLedger.getInstance().list()).toHaveLength(1)
  })

  it('失败附件重投成功 → kind resubmitted + sourceId 血缘入账', async () => {
    let failUpload = true
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async () => failUpload ? { ...okResult, ok: false, error: 'boom' } : okResult,
    })
    await delivery({ channelKind: 'im-telegram', channelId: 'im-telegram', targetUserId: 'u1', paths: [p1] })
    const original = AttachDeliveryLedger.getInstance().list()[0]
    expect(original.outcomes[0].ok).toBe(false)
    failUpload = false
    const resubmit = createAttachResubmit({
      resolveRoot: () => '/data/media',
      upload: async () => ({ ...okResult, messageId: 'm-2' }),
    })
    const r = await resubmit(original.id)
    expect(r.kind).toBe('resubmitted')
    expect(r.outcomes).toEqual([{ path: p1, ok: true, messageId: 'm-2' }])
    const list = AttachDeliveryLedger.getInstance().list()
    expect(list).toHaveLength(2)
    expect(list[0].sourceId).toBe(original.id)
    expect(list[0].requestedCount).toBe(1)
    expect(list[0].outcomes[0].ok).toBe(true)
    expect(list[1].id).toBe(original.id)
  })

  it('根守卫重校验: 原投递根外路径重投仍诚实失败(不触上传)', async () => {
    let called = 0
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async () => { called += 1; return okResult },
    })
    await delivery({ channelKind: 'im-telegram', channelId: 'im-telegram', targetUserId: 'u1', paths: ['/etc/passwd'] })
    const original = AttachDeliveryLedger.getInstance().list()[0]
    const resubmit = createAttachResubmit({
      resolveRoot: () => '/data/media',
      upload: async () => { called += 1; return okResult },
    })
    const r = await resubmit(original.id)
    expect(r.kind).toBe('upload-failed')
    expect(r.outcomes?.[0]).toMatchObject({ ok: false, error: 'path is outside allowed roots' })
    expect(called).toBe(0)
  })

  it('无上传面通道 → no-upload-surface 诚实拒绝', async () => {
    const delivery = createAttachDelivery({ resolveRoot: () => '/data/media', upload: async () => okResult })
    await delivery({ channelKind: 'im-qq', channelId: 'im-qq', targetUserId: 'u1', paths: [p1] })
    const entry = AttachDeliveryLedger.getInstance().list()[0]
    const resubmit = createAttachResubmit({ resolveRoot: () => '/data/media', upload: async () => okResult })
    const r = await resubmit(entry.id)
    expect(r.kind).toBe('no-upload-surface')
  })

  it('部分成功 → upload-partial(逐路径结果诚实)', async () => {
    const p2 = path.join('/data/media', 'b.png')
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async () => ({ ...okResult, ok: false, error: 'boom' }),
    })
    await delivery({ channelKind: 'im-telegram', channelId: 'im-telegram', targetUserId: 'u1', paths: [p1, p2] })
    const original = AttachDeliveryLedger.getInstance().list()[0]
    let n = 0
    const resubmit = createAttachResubmit({
      resolveRoot: () => '/data/media',
      upload: async () => { n += 1; return n === 1 ? { ...okResult, messageId: 'm-ok' } : { ...okResult, ok: false, error: 'boom' } },
    })
    const r = await resubmit(original.id)
    expect(r.kind).toBe('upload-partial')
    expect(r.outcomes?.[0]).toMatchObject({ ok: true, messageId: 'm-ok' })
    expect(r.outcomes?.[1]).toMatchObject({ ok: false, error: 'boom' })
  })
})

describe('inc-329: 台账入账事件面', () => {
  it('record -> 事件 payload 轻量字段, 不含 outcomes/sourceId', async () => {
    const seen: any[] = []
    const off = EventBus.getInstance().subscribe('im:channel:attach:recorded', (p) => seen.push(p))
    AttachDeliveryLedger.getInstance().record({ channelKind: 'im-telegram', channelId: 'c1', targetUserId: 'u1', requestedCount: 1, outcomes: [{ path: '/a', ok: true }] })
    await new Promise((r) => setTimeout(r, 20))
    off()
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ channelKind: 'im-telegram', channelId: 'c1' })
    expect(seen[0].id).toMatch(/^att-/)
    expect('sourceId' in seen[0]).toBe(false)
    expect('outcomes' in seen[0]).toBe(false)
  })

  it('重投入账事件带 sourceId 血缘(原始投递订阅前发布不可见)', async () => {
    const p1 = path.join('/data/media', 'a.png')
    let failUpload = true
    const delivery = createAttachDelivery({
      resolveRoot: () => '/data/media',
      upload: async () => failUpload ? { ...okResult, ok: false, error: 'boom' } : okResult,
    })
    await delivery({ channelKind: 'im-telegram', channelId: 'im-telegram', targetUserId: 'u1', paths: [p1] })
    const original = AttachDeliveryLedger.getInstance().list()[0]
    expect(original.outcomes[0].ok).toBe(false)
    failUpload = false
    const seen: any[] = []
    const off = EventBus.getInstance().subscribe('im:channel:attach:recorded', (p) => seen.push(p))
    const resubmit = createAttachResubmit({ resolveRoot: () => '/data/media', upload: async () => ({ ...okResult, messageId: 'm-2' }) })
    const r = await resubmit(original.id)
    expect(r.kind).toBe('resubmitted')
    await new Promise((rr) => setTimeout(rr, 20))
    off()
    expect(seen).toHaveLength(1)
    expect(seen[0].sourceId).toBe(original.id)
  })
})


describe('inc-331: 台账持久化面', () => {
  const storeFile = (): string => path.join(hostDir, 'attach-delivery-ledger.json')
  const reload = () => {
    ;(AttachDeliveryLedger as unknown as { instance: unknown }).instance = null
    return AttachDeliveryLedger.getInstance()
  }

  it('record → 落盘; 新实例恢复条目(含 sourceId 血缘)', () => {
    AttachDeliveryLedger.getInstance().record({ channelKind: 'im-telegram', channelId: 'c1', targetUserId: 'u1', requestedCount: 1, outcomes: [{ path: '/a', ok: true, messageId: 'm-1' }] })
    AttachDeliveryLedger.getInstance().record({ channelKind: 'im-telegram', channelId: 'c1', targetUserId: 'u1', requestedCount: 1, outcomes: [{ path: '/b', ok: false, error: 'boom' }], sourceId: 'att-x' })
    // 【inc-337】落盘改防抖调度: 测试面即时写后再重载(等价原同步语义)
    AttachDeliveryLedger.getInstance().flushPersist()
    expect(fs.existsSync(storeFile())).toBe(true)
    const list = reload().list()
    expect(list).toHaveLength(2)
    expect(list[0].outcomes[0]).toMatchObject({ path: '/b', ok: false })
    expect(list[0].sourceId).toBe('att-x')
    expect(list[1].outcomes[0]).toMatchObject({ path: '/a', ok: true })
  })

  it('有界环逐出防抖落盘(flush 即时写)', () => {
    for (let i = 0; i < ATTACH_LEDGER_MAX_ENTRIES + 5; i++) {
      AttachDeliveryLedger.getInstance().record({ channelKind: 'im-telegram', channelId: 'c', targetUserId: 'u', requestedCount: 1, outcomes: [{ path: '/p' + i, ok: true }] })
    }
    AttachDeliveryLedger.getInstance().flushPersist()
    const raw = JSON.parse(fs.readFileSync(storeFile(), 'utf-8')) as unknown[]
    expect(raw).toHaveLength(ATTACH_LEDGER_MAX_ENTRIES)
    expect(reload().list()).toHaveLength(ATTACH_LEDGER_MAX_ENTRIES)
  })

  it('损坏文件 → 诚实从空开始(不崩)', () => {
    fs.writeFileSync(storeFile(), '{corrupt!!', 'utf-8')
    expect(reload().list()).toEqual([])
  })

  it('畸形条目逐条过滤(合法保留)', () => {
    const good = { id: 'att-g', atMs: 1, channelKind: 'im-telegram', channelId: 'c', targetUserId: 'u', requestedCount: 1, outcomes: [{ path: '/a', ok: true }] }
    fs.writeFileSync(storeFile(), JSON.stringify([good, { id: 1 }, 'str', null, { id: 'att-h', atMs: 'x' }]), 'utf-8')
    const list = reload().list()
    expect(list).toHaveLength(1)
    expect(list[0].id).toBe('att-g')
  })

  it('clear → 同步清盘', () => {
    AttachDeliveryLedger.getInstance().record({ channelKind: 'im-telegram', channelId: 'c', targetUserId: 'u', requestedCount: 1, outcomes: [{ path: '/a', ok: true }] })
    AttachDeliveryLedger.getInstance().clear()
    const raw = JSON.parse(fs.readFileSync(storeFile(), 'utf-8')) as unknown[]
    expect(raw).toHaveLength(0)
    expect(reload().list()).toEqual([])
  })
})
describe('inc-337: 落盘防抖与原子写', () => {
  const storeFile = (): string => path.join(hostDir, 'attach-delivery-ledger.json')
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const rec = (p: string): void => {
    AttachDeliveryLedger.getInstance().record({ channelKind: 'im-telegram', channelId: 'c', targetUserId: 'u', requestedCount: 1, outcomes: [{ path: p, ok: true }] })
  }

  it('防抖窗内多次入账合并一次落盘', async () => {
    const ledger = AttachDeliveryLedger.getInstance()
    const base = ledger.getPersistWriteCount()
    rec('/a')
    rec('/b')
    rec('/c')
    expect(ledger.getPersistWriteCount()).toBe(base) // 窗内未落盘
    const before = JSON.parse(fs.readFileSync(storeFile(), 'utf-8')) as unknown[]
    expect(before).toHaveLength(0) // 文件仍是 beforeEach clear 落盘的空表
    await sleep(ATTACH_LEDGER_PERSIST_DEBOUNCE_MS + 150)
    expect(ledger.getPersistWriteCount()).toBe(base + 1) // 多次入账合并为一次原子替换
    const after = JSON.parse(fs.readFileSync(storeFile(), 'utf-8')) as { outcomes: { path: string }[] }[]
    expect(after).toHaveLength(3)
  })

  it('flush → 即时落盘并取消待决调度', async () => {
    const ledger = AttachDeliveryLedger.getInstance()
    const base = ledger.getPersistWriteCount()
    rec('/a')
    ledger.flushPersist()
    expect(ledger.getPersistWriteCount()).toBe(base + 1)
    const list = JSON.parse(fs.readFileSync(storeFile(), 'utf-8')) as { outcomes: { path: string }[] }[]
    expect(list).toHaveLength(1)
    expect(list[0].outcomes[0].path).toBe('/a')
    await sleep(ATTACH_LEDGER_PERSIST_DEBOUNCE_MS + 150)
    expect(ledger.getPersistWriteCount()).toBe(base + 1) // 待决调度已取消, 不重复写
  })

  it('原子写: 落盘目标被占用 → rename 失败非致命且不留临时残留', () => {
    rec('/a')
    AttachDeliveryLedger.getInstance().flushPersist()
    // 以目录占用落盘路径 → renameSync 必失败(Windows EPERM / POSIX EISDIR)
    fs.unlinkSync(storeFile())
    fs.mkdirSync(storeFile())
    rec('/b')
    expect(() => AttachDeliveryLedger.getInstance().flushPersist()).not.toThrow()
    expect(fs.statSync(storeFile()).isDirectory()).toBe(true)
    const leftovers = fs.readdirSync(hostDir).filter((n) => n.startsWith('attach-delivery-ledger.json.tmp-'))
    expect(leftovers).toHaveLength(0)
    // 内存面真实不因落盘失败而丢失(诚实入账纪律)
    expect(AttachDeliveryLedger.getInstance().list()).toHaveLength(2)
    fs.rmdirSync(storeFile())
  })

  it('启动加载清扫原子写临时残留(仅清本台账前缀)', () => {
    rec('/a')
    AttachDeliveryLedger.getInstance().flushPersist()
    fs.writeFileSync(path.join(hostDir, 'attach-delivery-ledger.json.tmp-999-1'), 'leftover', 'utf-8')
    fs.writeFileSync(path.join(hostDir, 'other-store.tmp-1'), 'keep', 'utf-8')
    ;(AttachDeliveryLedger as unknown as { instance: unknown }).instance = null
    const list = AttachDeliveryLedger.getInstance().list()
    expect(list).toHaveLength(1)
    expect(fs.existsSync(path.join(hostDir, 'attach-delivery-ledger.json.tmp-999-1'))).toBe(false)
    expect(fs.existsSync(path.join(hostDir, 'other-store.tmp-1'))).toBe(true)
  })
})

describe('inc-341: 远程 URL 重投面', () => {
  it('远程 URL 失败附件重投 → mediaUrl 面(根守卫不触发)', async () => {
    const entry = AttachDeliveryLedger.getInstance().record({
      channelKind: 'im-feishu', channelId: 'c1', targetUserId: 'u1', requestedCount: 1,
      outcomes: [{ path: 'https://x.example/b.jpg', ok: false, error: 'remote media HTTP 500' }],
    })
    const seen: UploadArgs[] = []
    const resubmit = createAttachResubmit({
      resolveRoot: () => '/data/media',
      upload: async (args) => { seen.push(args); return okResult },
    })
    const result = await resubmit(entry.id)
    expect(result.kind).toBe('resubmitted')
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ platform: 'im-feishu', filePath: '', mediaUrl: 'https://x.example/b.jpg' })
    expect(result.outcomes?.[0]).toMatchObject({ path: 'https://x.example/b.jpg', ok: true })
  })
})
