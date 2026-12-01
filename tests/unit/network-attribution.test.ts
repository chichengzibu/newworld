/**
 * NetworkAttribution 测试
 *
 * 【守的底线】
 * ① 默认关闭时**零影响** —— 不注入任何 env，命令行为与加此功能前完全一致
 * ② 启用后能真归因：请求能对上 opId
 * ③ 不伪装成网络管控 —— 它必须如实转发流量（观测不改行为）
 * ④ 单命令记录数有上限，防止重试狂刷日志
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { request } from 'node:http'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

const { NetworkAttribution } = await import('../../electron/sandbox/NetworkAttribution')

function httpGet(proxyPort: number, targetUrl: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: proxyPort,
        path: targetUrl,
        method: 'GET',
        headers: { host: 'example.com', ...headers },
        timeout: 5000,
      },
      (res) => {
        let body = ''
        res.on('data', (c) => (body += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      },
    )
    req.on('error', reject)
    req.on('timeout', () => { req.destroy(new Error('timeout')) })
    req.end()
  })
}

describe('NetworkAttribution', () => {
  let attr: InstanceType<typeof NetworkAttribution>

  beforeEach(() => {
    attr = NetworkAttribution.getInstance()
  })

  afterEach(async () => {
    await attr.disable()
    attr.setSink(null)
  })

  it('【关键】默认未启用时 beginOp 返回空对象（零影响）', () => {
    expect(attr.isEnabled()).toBe(false)
    const env = attr.beginOp('op-1', 'curl')
    expect(env).toEqual({})
    // 不能凭空塞 HTTP_PROXY
    expect(env.HTTP_PROXY).toBeUndefined()
  })

  it('未启用时 getPort 为 0', () => {
    expect(attr.getPort()).toBe(0)
  })

  it('启用后 beginOp 注入代理 env', async () => {
    const r = await attr.enable()
    expect(r.ok).toBe(true)
    expect(r.port).toBeGreaterThan(0)
    expect(attr.isEnabled()).toBe(true)

    const env = attr.beginOp('op-2', 'curl')
    expect(env.HTTP_PROXY).toContain('127.0.0.1')
    expect(env.HTTPS_PROXY).toContain('127.0.0.1')
    // token 必须出现在 env 里（代理靠它归因）
    expect(env.NW_ATTRIBUTION_TOKEN).toBeTruthy()
  })

  it('真归因：请求能被记录到正确的 opId', async () => {
    const entries: unknown[] = []
    attr.setSink((e) => entries.push(e))
    const r = await attr.enable()
    const opId = 'op-real-1'
    const env = attr.beginOp(opId, 'curl')

    // 用注入的 token 发起请求（指向一个必定连不上的地址，
    // 我们只关心"有没有被记录"，不关心转发成功与否）
    try {
      await httpGet(r.port!, 'http://127.0.0.1:1/nothing', {
        'x-nw-attribution': env.NW_ATTRIBUTION_TOKEN,
      })
    } catch {
      /* 转发失败是预期的 */
    }

    expect(entries.length).toBeGreaterThan(0)
    const first = entries[0] as { opId: string; baseCmd: string; host: string }
    expect(first.opId).toBe(opId)
    expect(first.baseCmd).toBe('curl')
  })

  it('没有 token 的请求记为 unattributed（不丢，便于排查哪个工具没走 env）', async () => {
    const entries: Array<{ opId: string }> = []
    attr.setSink((e) => entries.push(e as { opId: string }))
    const r = await attr.enable()

    try {
      await httpGet(r.port!, 'http://127.0.0.1:1/raw')
    } catch { /* 预期 */ }

    expect(entries.length).toBeGreaterThan(0)
    expect(entries[0].opId).toBe('unattributed')
  })

  it('endOp 后不再归因（token 失效）', async () => {
    const entries: Array<{ opId: string }> = []
    attr.setSink((e) => entries.push(e as { opId: string }))
    const r = await attr.enable()
    const env = attr.beginOp('op-x', 'wget')
    attr.endOp('op-x')

    try {
      await httpGet(r.port!, 'http://127.0.0.1:1/after', {
        'x-nw-attribution': env.NW_ATTRIBUTION_TOKEN,
      })
    } catch { /* 预期 */ }

    // 注销后 token 查不到 → 落到 unattributed
    expect(entries.every((e) => e.opId === 'unattributed')).toBe(true)
  })

  it('单命令记录数上限生效', async () => {
    const entries: Array<{ opId: string }> = []
    attr.setSink((e) => entries.push(e as { opId: string }))
    const r = await attr.enable({ maxEntriesPerOp: 2 })
    const env = attr.beginOp('op-limit', 'loop')

    for (let i = 0; i < 5; i++) {
      try {
        await httpGet(r.port!, 'http://127.0.0.1:1/x', { 'x-nw-attribution': env.NW_ATTRIBUTION_TOKEN })
      } catch { /* 预期 */ }
    }

    const forOp = entries.filter((e) => e.opId === 'op-limit')
    expect(forOp.length, '超过上限后不应继续记录').toBe(2)
  })

  it('disable 后状态归零', async () => {
    await attr.enable()
    expect(attr.isEnabled()).toBe(true)
    await attr.disable()
    expect(attr.isEnabled()).toBe(false)
    expect(attr.getPort()).toBe(0)
  })

  it('enable 幂等：重复调用不重复监听', async () => {
    const r1 = await attr.enable()
    const r2 = await attr.enable()
    expect(r2.port).toBe(r1.port)
  })
})
