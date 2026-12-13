/**
 * inc-313: bot 身份面测试 —— FeishuBotIdentity(探测纯映射 + 持久化存储) + 飞书/Lark 双通道接线
 *
 * 锁住红线:
 *  ① parseFeishuBotIdentity 纯映射: code===0 + bot ?? data.bot + open_id 非空; 其余 ok:false 不编造;
 *  ② 存储: save → 新实例恢复(重启等价); 损坏/非法记录 → undefined 自恢复;
 *  ③ 自反应守卫(openclaw senderId === botOpenId 等价): 身份已知且操作者为本 bot → 跳过留痕并 warn;
 *  ④ appId 核对: 应用变更后旧身份不消费(openclaw cached.appId 核对等价);
 *  ⑤ refreshBotIdentity: 成功 → 内存 + 持久化 + 读取面生效; 失败 → 保留既有身份(缓存回落等价);
 *  ⑥ Lark 域: baseUrl = open.larksuite.com(域参数化)。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

import * as fsNode from 'node:fs'
import { FeishuChannel } from '../../electron/channel/FeishuChannel'
import { LarkChannel } from '../../electron/channel/LarkChannel'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'
import {
  parseFeishuBotIdentity,
  fetchFeishuBotIdentity,
  FeishuBotIdentityStore,
  type FeishuBotIdentityRecord,
} from '../../electron/channel/FeishuBotIdentity'

let mockFetch: any

function resetSingletons(): void {
  ;(IMConfigStore as unknown as { instance: unknown }).instance = null
}

beforeEach(() => {
  resetSingletons()
  mockFetch = vi.fn()
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function mockToken(): void {
  mockFetch.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ code: 0, tenant_access_token: 't-abc', expire: 7200 }),
    text: async () => '',
  })
}

function seedIdentity(channelId: string, record: FeishuBotIdentityRecord): void {
  new FeishuBotIdentityStore(FeishuBotIdentityStore.defaultPath(channelId)).save(record)
}

describe('inc-313: parseFeishuBotIdentity 纯映射(openclaw probe.ts bot ?? data.bot 等价)', () => {
  it('bot.open_id → ok(附带 app_name)', () => {
    expect(parseFeishuBotIdentity({ code: 0, bot: { open_id: 'ou_bot_1', app_name: 'PB' } }))
      .toEqual({ ok: true, botOpenId: 'ou_bot_1', botName: 'PB' })
  })

  it('data.bot 回落形态(openclaw response.bot ?? response.data?.bot)', () => {
    expect(parseFeishuBotIdentity({ code: 0, data: { bot: { open_id: 'ou_bot_2' } } }))
      .toEqual({ ok: true, botOpenId: 'ou_bot_2' })
  })

  it('code!==0 / 缺 bot 体 / open_id 缺位 → ok:false 不编造', () => {
    expect(parseFeishuBotIdentity({ code: 230001, msg: 'x' }).ok).toBe(false)
    expect(parseFeishuBotIdentity({ code: 0 }).ok).toBe(false)
    expect(parseFeishuBotIdentity({ code: 0, bot: {} }).ok).toBe(false)
    expect(parseFeishuBotIdentity(undefined).ok).toBe(false)
  })

  it('fetchFeishuBotIdentity: HTTP 非 2xx → ok:false 透传', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 })
    const r = await fetchFeishuBotIdentity({ baseUrl: 'https://open.feishu.cn', token: 't' })
    expect(r).toEqual({ ok: false, error: 'HTTP 500' })
  })
})

describe('inc-313: FeishuBotIdentityStore 持久化(persistedJson 同引擎族)', () => {
  it('save → 新实例恢复(重启等价)', () => {
    const p = FeishuBotIdentityStore.defaultPath('bi-store-probe')
    const rec: FeishuBotIdentityRecord = { appId: 'cli_1', botOpenId: 'ou_bot', botName: 'PB', fetchedAt: new Date().toISOString() }
    new FeishuBotIdentityStore(p).save(rec)
    expect(new FeishuBotIdentityStore(p).load()).toEqual(rec)
    fsNode.rmSync(p, { force: true })
  })

  it('损坏文件 / 非法记录 → undefined 自恢复(磁盘不可信输入)', () => {
    const p = FeishuBotIdentityStore.defaultPath('bi-store-corrupt')
    fsNode.writeFileSync(p, '{{{ not json', 'utf8')
    expect(new FeishuBotIdentityStore(p).load()).toBeUndefined()
    new FeishuBotIdentityStore(p).save({ appId: 'cli_1', botOpenId: 'ou_bot', fetchedAt: new Date().toISOString() })
    const p2 = p + '.bad'
    fsNode.writeFileSync(p2, JSON.stringify({ schemaVersion: 1, appId: 'cli_1', botOpenId: '', fetchedAt: 'not-a-date' }), 'utf8')
    expect(new FeishuBotIdentityStore(p2).load()).toBeUndefined()
    fsNode.rmSync(p, { force: true })
    fsNode.rmSync(p2, { force: true })
  })
})

describe('inc-313: 飞书/Lark 通道接线(自反应守卫 + appId 核对 + 探测)', () => {
  it('自反应守卫: 身份已知且操作者为本 bot → 跳过留痕; 他人反应照常', () => {
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
    seedIdentity('bi-guard', { appId: 'cli_1', botOpenId: 'ou_bot_self', fetchedAt: new Date().toISOString() })
    const ch = new FeishuChannel('bi-guard')
    expect(ch.botOpenId()).toBe('ou_bot_self')
    ch.__pushReactionEvent({ chatRef: 'oc_1', messageRef: 'om_1', operatorId: 'ou_bot_self', added: ['THUMBSUP'], removed: [] })
    expect(ch.recentReactionEvents()).toHaveLength(0)
    ch.__pushReactionEvent({ chatRef: 'oc_1', messageRef: 'om_2', operatorId: 'ou_user_1', added: ['THUMBSUP'], removed: [] })
    expect(ch.recentReactionEvents()).toHaveLength(1)
  })

  it('appId 核对: 应用变更后旧身份不消费(守卫不触发, 照常留痕)', () => {
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, appId: 'cli_new', appSecret: 'secret_1' })
    seedIdentity('bi-stale', { appId: 'cli_old', botOpenId: 'ou_bot_self', fetchedAt: new Date().toISOString() })
    const ch = new FeishuChannel('bi-stale')
    expect(ch.botOpenId()).toBeUndefined()
    ch.__pushReactionEvent({ chatRef: 'oc_1', messageRef: 'om_1', operatorId: 'ou_bot_self', added: [], removed: [] })
    expect(ch.recentReactionEvents()).toHaveLength(1)
  })

  it('refreshBotIdentity 成功 → 读取面 + 持久化生效(bot/v3/info 端点与鉴权头实证)', async () => {
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
    const ch = new FeishuChannel('bi-refresh')
    mockToken()
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ code: 0, bot: { open_id: 'ou_bot_fresh', app_name: 'Fresh' } }),
      text: async () => '',
    })
    expect(await ch.refreshBotIdentity()).toBe(true)
    expect(ch.botOpenId()).toBe('ou_bot_fresh')
    const botCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(botCall[0])).toContain('/open-apis/bot/v3/info')
    expect(String((botCall[1].headers as Record<string, string>).Authorization)).toBe('Bearer t-abc')
    const reloaded = new FeishuBotIdentityStore(FeishuBotIdentityStore.defaultPath('bi-refresh')).load()
    expect(reloaded?.botOpenId).toBe('ou_bot_fresh')
    expect(reloaded?.appId).toBe('cli_1')
  })

  it('refreshBotIdentity 失败 → 保留既有身份(缓存回落等价, openclaw allowCachedFallback)', async () => {
    IMConfigStore.getInstance().set('im-feishu', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
    seedIdentity('bi-keep', { appId: 'cli_1', botOpenId: 'ou_bot_cached', fetchedAt: new Date().toISOString() })
    const ch = new FeishuChannel('bi-keep')
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 230003, msg: 'no perm' }), text: async () => '' })
    expect(await ch.refreshBotIdentity()).toBe(false)
    expect(ch.botOpenId()).toBe('ou_bot_cached')
  })

  it('Lark 域: 探测端点 = open.larksuite.com(域参数化)', async () => {
    IMConfigStore.getInstance().set('im-lark', { enabled: true, appId: 'cli_1', appSecret: 'secret_1' })
    const ch = new LarkChannel('bi-lark')
    mockToken()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ code: 0, bot: { open_id: 'ou_bot_lark' } }), text: async () => '' })
    expect(await ch.refreshBotIdentity()).toBe(true)
    expect(ch.botOpenId()).toBe('ou_bot_lark')
    const botCall = mockFetch.mock.calls[1] as [string, RequestInit]
    expect(String(botCall[0])).toContain('https://open.larksuite.com/open-apis/bot/v3/info')
  })
})
