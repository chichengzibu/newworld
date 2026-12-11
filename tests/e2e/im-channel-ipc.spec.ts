import { test, expect, shouldRunElectronE2E, gotoBySideNav } from './helpers/electron-app'
import { createHmac } from 'node:crypto'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as https from 'node:https'
import * as net from 'node:net'
import path from 'node:path'

const TLS_CERT_PATH = path.resolve(
  process.cwd(),
  'tests',
  'fixtures',
  'tls',
  'localhost-cert.pem',
)
const TLS_KEY_PATH = path.resolve(
  process.cwd(),
  'tests',
  'fixtures',
  'tls',
  'localhost-key.pem',
)

function availablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('failed to allocate a local test port')))
        return
      }
      const port = address.port
      server.close((error) => {
        if (error) reject(error)
        else resolve(port)
      })
    })
  })
}

function signedWebhookHeaders(
  keyId: string,
  secret: string,
  nonce: string,
  timestamp: number,
  body: Buffer,
): Record<string, string> {
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}\n${nonce}\n`)
    .update(body)
    .digest('hex')
  return {
    'content-type': 'application/json',
    'x-newworld-key-id': keyId,
    'x-newworld-timestamp': String(timestamp),
    'x-newworld-nonce': nonce,
    'x-newworld-signature': `v1=${signature}`,
    'content-length': String(body.length),
  }
}

function postWebhook(
  protocol: 'http' | 'https',
  port: number,
  pathname: string,
  body: Buffer,
  headers: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const onResponse = (res: http.IncomingMessage): void => {
      const chunks: Buffer[] = []
      res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      res.on('end', () => {
        let json: Record<string, unknown> = {}
        try {
          json = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
        } catch {
          json = {}
        }
        resolve({ status: res.statusCode ?? 0, json })
      })
    }
    const options = {
      host: '127.0.0.1',
      port,
      path: pathname,
      method: 'POST',
      headers,
    }
    const req = protocol === 'https'
      ? https.request({ ...options, rejectUnauthorized: false }, onResponse)
      : http.request(options, onResponse)
    req.setTimeout(5_000, () => req.destroy(new Error('webhook request timed out')))
    req.on('error', reject)
    req.end(body)
  })
}

/**
 * IM 真连通 · IPC 桩修复验收（真实 Electron）
 *
 * 此前 channel:list 恒返回 []、channel:health 恒返回 {healthy:true, stub:true}、
 * permission:list 调不存在的 listRules 恒返回 []。这些在单测里看不到，
 * 必须在真实 IPC 面上钉住。
 *
 * 钉住:
 *   IM1: channel:health 对不存在通道返回 healthy:false 且不再带 stub 字段
 *   IM2: channel:list / channel:poller-status 返回真实结构
 *   IM3: permission:grant → list → revoke 真往返（白名单真生效，不是本地假操作）
 *   IM4: /im 管理页 5 个 tab + 刷新健康检查按钮可见，无 IPC 报错
 */

test.describe('IM 通道 IPC 真连通', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('IM1: channel:health 不再恒返回 healthy:true/stub:true', async ({ window }) => {
    const result = await window.evaluate(async () => {
      const api = (window as any).electronAPI
      return await api.channel.health('im-channel-that-does-not-exist')
    })
    expect(result.success).toBe(true)
    expect(result.data.healthy).toBe(false)
    expect(result.data.channelId).toBe('im-channel-that-does-not-exist')
    // 关键:桩标记必须消失
    expect(result.data.stub).toBeUndefined()
    expect(result.data.error).toContain('not found')
  })

  test('IM2: channel:list 与 poller-status 返回真实结构', async ({ window }) => {
    const [listResult, pollerResult] = await window.evaluate(async () => {
      const api = (window as any).electronAPI
      return [await api.channel.list(), await api.channel.pollerStatus()]
    })
    expect(listResult.success).toBe(true)
    expect(Array.isArray(listResult.data)).toBe(true)
    for (const row of listResult.data) {
      expect(row).toHaveProperty('kind')
      expect(row).toHaveProperty('healthy')
      expect(row.stub).toBeUndefined()
    }
    expect(pollerResult.success).toBe(true)
    expect(typeof pollerResult.data.running).toBe('boolean')
    expect(typeof pollerResult.data.offset).toBe('number')
  })

  test('IM3: permission grant → list → revoke 真往返', async ({ window }) => {
    const userId = `e2e-user-${Date.now()}`
    const granted = await window.evaluate(async (uid: string) => {
      const api = (window as any).electronAPI
      return await api.channel.permissionGrant({ channelKind: 'im-feishu', userId: uid })
    }, userId)
    expect(granted.success).toBe(true)

    const listed = await window.evaluate(async () => {
      const api = (window as any).electronAPI
      return await api.channel.permissionList()
    })
    expect(listed.success).toBe(true)
    expect(Array.isArray(listed.data)).toBe(true)
    expect(listed.data.some((p: any) => p.subject === userId)).toBe(true)

    const revoked = await window.evaluate(async (uid: string) => {
      const api = (window as any).electronAPI
      return await api.channel.permissionRevoke({ channelKind: 'im-feishu', userId: uid })
    }, userId)
    expect(revoked.success).toBe(true)

    const after = await window.evaluate(async () => {
      const api = (window as any).electronAPI
      return await api.channel.permissionList()
    })
    expect(after.data.some((p: any) => p.subject === userId)).toBe(false)
  })

  test('IM4: IM 管理页挂载正常，健康检查入口可见', async ({ window }) => {
    const errors: string[] = []
    window.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    await gotoBySideNav(window, '/im-management')
    await expect(window.locator('.im-management')).toBeVisible()
    // v4.9：IM 管理已内嵌进设置页配置中心（隐藏自带页头避免与设置页标题重复），
    // 因此「IM 管理」文字由设置页左侧选栏承载，不再出现在 .im-management 内部。
    await expect(window.locator('nav.settings-nav')).toBeVisible({ timeout: 8_000 })
    await expect(
      window.locator('a.settings-link[href$="#/im-management"]'),
    ).toHaveClass(/is-active/, { timeout: 8_000 })
    const text = await window.locator('.im-management').innerText()
    for (const tab of ['通道配置', '状态仪表板', '消息查看器', '路由规则', '入站授权']) {
      expect(text).toContain(tab)
    }
    // el-tabs 面板懒渲染：切到状态仪表板后健康检查按钮才进 DOM
    await window.locator('.el-tabs__item', { hasText: '状态仪表板' }).click()
    await expect(window.getByRole('button', { name: '刷新健康检查' })).toBeVisible({ timeout: 10_000 })
    expect(errors.filter((e) => /channelConfig|permissionList|messageHistory/i.test(e))).toEqual([])
  })

  test('IM5: 真实 Electron 进程启用 HTTPS 签名投递并拒绝重放与明文降级', async ({ window }) => {
    expect(fs.existsSync(TLS_CERT_PATH)).toBe(true)
    expect(fs.existsSync(TLS_KEY_PATH)).toBe(true)
    const port = await availablePort()

    const setup = await window.evaluate(async (args: {
      port: number
      certPath: string
      keyPath: string
    }) => {
      const api = (window as any).electronAPI
      const channel = await api.channelConfig.save({
        platform: 'im-slack',
        config: { enabled: true },
      })
      const settings = await api.channelWebhook.saveSettings({
        enabled: true,
        host: '127.0.0.1',
        port: args.port,
        basePath: '/hooks/im',
        tlsEnabled: true,
        tlsCertificatePath: args.certPath,
        tlsPrivateKeyPath: args.keyPath,
      })
      const channelEnabled = await api.channelWebhook.setChannel({
        channelKind: 'im-slack',
        enabled: true,
      })
      const key = await api.channelWebhook.rotateKey({
        channelKind: 'im-slack',
      })
      const status = await api.channelWebhook.status()
      return { channel, settings, channelEnabled, key, status }
    }, {
      port,
      certPath: TLS_CERT_PATH,
      keyPath: TLS_KEY_PATH,
    })

    expect(setup.channel.success).toBe(true)
    expect(setup.settings.success).toBe(true)
    expect(setup.channelEnabled.success).toBe(true)
    expect(setup.key.success).toBe(true)
    expect(setup.status.success).toBe(true)
    const status = setup.status.data.status
    expect(status).toMatchObject({
      running: true,
      protocol: 'https',
      host: '127.0.0.1',
      basePath: '/hooks/im',
    })
    expect(status.port).toBeGreaterThan(0)
    expect(setup.status.data.config).toMatchObject({
      enabled: true,
      tlsEnabled: true,
      tlsConfigured: true,
    })
    const serializedStatus = JSON.stringify(setup.status.data)
    expect(serializedStatus).not.toContain(TLS_CERT_PATH)
    expect(serializedStatus).not.toContain(TLS_KEY_PATH)
    expect(serializedStatus).not.toContain('BEGIN PRIVATE KEY')

    const body = Buffer.from(JSON.stringify({
      eventId: 'e2e-tls-signed-delivery',
      message: {
        from: 'e2e-user',
        to: 'e2e-room',
        text: 'real electron tls delivery',
      },
    }), 'utf8')
    const timestamp = Date.now()
    const nonce = `e2e-tls-${Date.now()}-accepted`
    const endpoint = `${status.basePath}/im-slack`
    const keyId = setup.key.data.keyId as string
    const secret = setup.key.data.secret as string
    const headers = signedWebhookHeaders(keyId, secret, nonce, timestamp, body)

    try {
      const accepted = await postWebhook('https', status.port, endpoint, body, headers)
      expect(accepted.status).toBe(202)
      expect(accepted.json).toMatchObject({
        ok: true,
        accepted: true,
        eventId: 'e2e-tls-signed-delivery',
      })

      const replay = await postWebhook('https', status.port, endpoint, body, headers)
      expect(replay.status).toBe(409)
      expect(replay.json.errorCode).toBe('REPLAY_DETECTED')

      const plaintextHeaders = signedWebhookHeaders(
        keyId,
        secret,
        `e2e-tls-${Date.now()}-plaintext`,
        timestamp,
        body,
      )
      let plaintextRejected = false
      try {
        const plaintext = await postWebhook('http', status.port, endpoint, body, plaintextHeaders)
        plaintextRejected = plaintext.status >= 400
      } catch {
        plaintextRejected = true
      }
      expect(plaintextRejected).toBe(true)

      const finalStatus = await window.evaluate(async () => {
        const api = (window as any).electronAPI
        return await api.channelWebhook.status()
      })
      expect(finalStatus.success).toBe(true)
      expect(finalStatus.data.status).toMatchObject({
        running: true,
        protocol: 'https',
        accepted: 1,
        rejected: 1,
        lastErrorCode: 'REPLAY_DETECTED',
      })
    } finally {
      await window.evaluate(async () => {
        const api = (window as any).electronAPI
        return await api.channelWebhook.saveSettings({ enabled: false })
      }).catch(() => undefined)
    }
  })
})
