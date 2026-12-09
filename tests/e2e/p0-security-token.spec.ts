/**
 * P0-Security Test 2: Token 鉴权 on OpenClawServer (port 18789)
 *
 * 漏洞背景 (后端审计 C2):
 *   改前: /execute 端点无任何鉴权, 任何能访问 127.0.0.1:18789 的进程都能跑任意 operation。
 *   改后: 启动时生成 256-bit 随机 token → safeStorage 加密存 userData/openclaw-token.json。
 *          非 /health 端点要求 Authorization: Bearer <token> 或 X-OpenClaw-Token: <token>。
 *
 * 期望 (基线 / 改前): 无 token POST /execute → 200 (洞)
 * 期望 (改后): 无 token → 401, 有 token → 通过鉴权并到达业务权限层
 *
 * Token 获取: 必须通过 preload 暴露的 `electronAPI.gateway.getAuthToken()`。
 * 不使用主进程 fallback，否则 preload 接线回归会被隐藏。
 */

import { test, expect } from '@playwright/test'
import { launchAndProbe, makeUserDataDir, safeRequest } from './_p0-helpers'

const userDataDir = makeUserDataDir('token')

test.describe('P0 Security: Token 鉴权 (18789)', () => {
  let app: import('@playwright/test').ElectronApplication
  let win: import('@playwright/test').Page
  let gatewayPort: number
  let token: string | null = null

  test.beforeAll(async () => {
    const r = await launchAndProbe(userDataDir)
    app = r.app
    win = r.win
    gatewayPort = r.gatewayPort

    const result = await win.evaluate(() => window.electronAPI.gateway.getAuthToken())
    expect(result.success, 'gateway.getAuthToken() 应成功').toBe(true)
    expect(result.data?.token, 'gateway.getAuthToken() 应返回非空 token').toBeTruthy()
    token = result.data?.token ?? null
    console.log(`  token: ${token ? token.slice(0, 8) + '...' : 'null'}`)
  }, { timeout: 60_000 })

  test.afterAll(async () => {
    await app?.close().catch(() => {})
  })

  test('无 token POST /execute 应被 401 UNAUTHORIZED', async () => {
    const r = await safeRequest(`http://127.0.0.1:${gatewayPort}/execute`, {
      method: 'POST',
      headers: {
        'Origin': 'http://127.0.0.1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        operation: 'list_directory',
        params: { path: '.' },
        timestamp: Date.now(),
      }),
      timeoutMs: 3000,
    })
    console.log(`  no-token POST /execute status=${r.status}, body=${r.body.slice(0, 200)}`)
    // 改前: 200 (洞)
    // 改后: 401 UNAUTHORIZED
    expect(r.status, '无 token POST /execute 应被 401').toBe(401)
    // 也可断言 errorCode 是 UNAUTHORIZED
    if (r.body) {
      try {
        const j = JSON.parse(r.body)
        if (j.errorCode) {
          expect(j.errorCode, 'errorCode 应是 UNAUTHORIZED').toBe('UNAUTHORIZED')
        }
      } catch {}
    }
  })

  test('有 token POST /execute 应通过鉴权并到达业务权限层', async () => {
    const r = await safeRequest(`http://127.0.0.1:${gatewayPort}/execute`, {
      method: 'POST',
      headers: {
        'Origin': 'http://127.0.0.1',
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({
        operation: 'list_directory',
        params: { path: '.' },
        timestamp: Date.now(),
      }),
      timeoutMs: 5000,
    })
    console.log(`  with-token POST /execute status=${r.status}, body=${r.body.slice(0, 200)}`)
    expect([200, 403, 500], '有 token 不应再返回鉴权失败，应到达 gateway 业务层').toContain(r.status)
    if (r.status === 403) {
      const body = JSON.parse(r.body)
      expect(body.errorCode, '业务层 403 应是 PERMISSION_DENIED').toBe('PERMISSION_DENIED')
    }
  })

  test('错误 token POST /execute 应 401', async () => {
    const r = await safeRequest(`http://127.0.0.1:${gatewayPort}/execute`, {
      method: 'POST',
      headers: {
        'Origin': 'http://127.0.0.1',
        'Content-Type': 'application/json',
        'X-OpenClaw-Token': 'wrong-token-xxxxxx',
      },
      body: JSON.stringify({
        operation: 'list_directory',
        params: { path: '.' },
        timestamp: Date.now(),
      }),
      timeoutMs: 3000,
    })
    console.log(`  wrong-token POST /execute status=${r.status}`)
    expect(r.status, '错误 token 应 401').toBe(401)
  })

  test('未知 operation 应在执行器前被 400 拒绝', async () => {
    const r = await safeRequest(`http://127.0.0.1:${gatewayPort}/execute`, {
      method: 'POST',
      headers: {
        'Origin': 'http://127.0.0.1',
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({
        operation: '__proto__',
        params: {},
        timestamp: Date.now(),
      }),
      timeoutMs: 3000,
    })

    expect(r.status).toBe(400)
    expect(JSON.parse(r.body).errorCode).toBe('UNSUPPORTED_OPERATION')
  })

  test('非 JSON Content-Type 应被 415 拒绝', async () => {
    const r = await safeRequest(`http://127.0.0.1:${gatewayPort}/execute`, {
      method: 'POST',
      headers: {
        'Origin': 'http://127.0.0.1',
        'Content-Type': 'text/plain',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({
        operation: 'list_directory',
        params: { path: '.' },
      }),
      timeoutMs: 3000,
    })

    expect(r.status).toBe(415)
    expect(JSON.parse(r.body).errorCode).toBe('UNSUPPORTED_MEDIA_TYPE')
  })

  test('请求体超过 8 MiB 上限应被 413 拒绝', async () => {
    const r = await safeRequest(`http://127.0.0.1:${gatewayPort}/execute`, {
      method: 'POST',
      headers: {
        'Origin': 'http://127.0.0.1',
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'Content-Length': String(8 * 1024 * 1024 + 1),
      },
      body: '{}',
      timeoutMs: 3000,
    })

    expect(r.status).toBe(413)
    expect(JSON.parse(r.body).errorCode).toBe('PAYLOAD_TOO_LARGE')
  })
})
