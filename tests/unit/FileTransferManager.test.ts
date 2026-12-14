// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'

const forcedFileSizes = vi.hoisted(() => new Map<string, number>())

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const path = await import('node:path')
  return {
    ...actual,
    statSync: ((target: fs.PathLike, options?: fs.StatSyncOptions) => {
      const forcedSize = forcedFileSizes.get(path.resolve(String(target)))
      if (forcedSize === undefined) return actual.statSync(target, options as never)
      return {
        ...actual.statSync(target, options as never),
        size: forcedSize,
        isFile: () => true,
      } as fs.Stats
    }) as typeof actual.statSync,
  }
})

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-filetransfer-test') },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => false),
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
  },
}))

vi.mock('electron-log', () => ({
  default: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    transports: {
      file: { resolvePathFn: () => {}, maxSize: 0, format: '' },
      console: { level: 'info' },
    },
  },
}))

import { FileTransferManager } from '../../electron/channel/FileTransferManager'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'

const TEST_USER_DATA = '/tmp/newworld-filetransfer-test'

interface MockApi {
  baseUrl: string
  calls: string[]
  uploadBodies: Buffer[]
  close: () => Promise<void>
}

let tmpDir: string
let api: MockApi | null = null

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

function json(res: ServerResponse, value: unknown, status = 200): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(value))
}

async function startMockApi(
  override?: (pathname: string, req: IncomingMessage, body: Buffer, res: ServerResponse) => boolean,
): Promise<MockApi> {
  const calls: string[] = []
  const uploadBodies: Buffer[] = []
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    calls.push(`${req.method} ${url.pathname}`)
    const body = await bodyOf(req)
    if (override?.(url.pathname, req, body, res)) return
    if (req.headers['content-type']?.includes('multipart/form-data')) uploadBodies.push(body)

    if (url.pathname.startsWith('/bot') && url.pathname.endsWith('/sendDocument')) {
      json(res, {
        ok: true,
        result: { message_id: 42, document: { file_id: 'telegram-file' } },
      })
      return
    }
    if (url.pathname === '/channels/ch-1/messages') {
      json(res, { id: 'discord-message', attachments: [{ id: 'discord-file' }] })
      return
    }
    if (url.pathname === '/files.getUploadURLExternal') {
      json(res, {
        ok: true,
        upload_url: `${api!.baseUrl}/slack-upload/file-1`,
        file_id: 'slack-file',
      })
      return
    }
    if (url.pathname === '/slack-upload/file-1') {
      res.writeHead(200)
      res.end('ok')
      return
    }
    if (url.pathname === '/files.completeUploadExternal') {
      json(res, { ok: true, files: [{ id: 'slack-file' }] })
      return
    }
    if (url.pathname === '/open-apis/auth/v3/tenant_access_token/internal') {
      json(res, { code: 0, tenant_access_token: 'feishu-minted-token', expire: 7200 })
      return
    }
    if (url.pathname === '/open-apis/im/v1/files') {
      json(res, { code: 0, data: { file_key: 'feishu-file' } })
      return
    }
    if (url.pathname === '/open-apis/im/v1/images') {
      json(res, { code: 0, data: { image_key: 'feishu-image' } })
      return
    }
    if (url.pathname === '/open-apis/im/v1/messages') {
      json(res, { code: 0, data: { message_id: 'feishu-message' } })
      return
    }
    if (url.pathname === '/gettoken') {
      json(res, { errcode: 0, access_token: 'dingtalk-minted-token' })
      return
    }
    if (url.pathname === '/media/upload') {
      json(res, { errcode: 0, media_id: 'dingtalk-file' })
      return
    }
    if (url.pathname === '/topapi/message/corpconversation/asyncsend_v2') {
      json(res, { errcode: 0, task_id: 314 })
      return
    }
    if (url.pathname === '/cgi-bin/gettoken') {
      json(res, { errcode: 0, access_token: 'wecom-minted-token' })
      return
    }
    if (url.pathname === '/cgi-bin/media/upload') {
      json(res, { errcode: 0, media_id: 'wecom-file' })
      return
    }
    if (url.pathname === '/cgi-bin/message/send') {
      json(res, { errcode: 0, msgid: 'wecom-message' })
      return
    }
    json(res, { error: `unhandled ${req.method} ${url.pathname}` }, 404)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('mock server failed to bind')
  api = {
    baseUrl: `http://127.0.0.1:${address.port}`,
    calls,
    uploadBodies,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
      server.closeAllConnections()
    }),
  }
  return api
}

beforeEach(() => {
  ;(FileTransferManager as unknown as { instance: FileTransferManager | null }).instance = null
  ;(IMConfigStore as unknown as { instance: IMConfigStore | null }).instance = null
  if (fs.existsSync(TEST_USER_DATA)) fs.rmSync(TEST_USER_DATA, { recursive: true, force: true })
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-filetransfer-'))
})

afterEach(async () => {
  await api?.close()
  api = null
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('FileTransferManager 真实 IM 上传', () => {
  it('Telegram 发送 multipart 文件并返回平台 id', async () => {
    api = await startMockApi()
    const filePath = path.join(tmpDir, 'tiny.txt')
    fs.writeFileSync(filePath, 'hello')
    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-telegram',
      filePath,
      channelId: 'chat-1',
      targetUserId: 'user-1',
      apiBaseUrl: api.baseUrl,
      accessToken: 'test-token',
    })

    expect(result, result.error).toMatchObject({
      ok: true,
      stub: false,
      fileSize: 5,
      messageId: '42',
      fileId: 'telegram-file',
    })
    expect(api.calls).toContain('POST /bottest-token/sendDocument')
    expect(api.uploadBodies[0].includes(Buffer.from('hello'))).toBe(true)
  })

  it('Discord、Slack、飞书、钉钉、企业微信均走真实平台接口', async () => {
    api = await startMockApi()
    const filePath = path.join(tmpDir, 'report.txt')
    fs.writeFileSync(filePath, 'report')
    const mgr = FileTransferManager.getInstance()

    await expect(mgr.uploadToIM({
      platform: 'im-discord',
      filePath,
      channelId: 'ch-1',
      targetUserId: '',
      apiBaseUrl: api.baseUrl,
      accessToken: 'discord-token',
    })).resolves.toMatchObject({
      ok: true,
      messageId: 'discord-message',
      fileId: 'discord-file',
      stub: false,
    })
    await expect(mgr.uploadToIM({
      platform: 'im-slack',
      filePath,
      channelId: 'C123',
      targetUserId: '',
      apiBaseUrl: api.baseUrl,
      accessToken: 'slack-token',
    })).resolves.toMatchObject({ ok: true, fileId: 'slack-file', stub: false })

    const store = IMConfigStore.getInstance()
    store.set('im-feishu', { appId: 'app', appSecret: 'secret', enabled: true })
    store.set('im-dingtalk', { appKey: 'key', appSecret: 'secret', agentId: '1', enabled: true })
    store.set('im-wechat-work', { corpId: 'corp', corpSecret: 'secret', agentId: '2', enabled: true })

    await expect(mgr.uploadToIM({
      platform: 'im-feishu',
      filePath,
      channelId: 'oc_chat',
      targetUserId: '',
      apiBaseUrl: api.baseUrl,
    })).resolves.toMatchObject({
      ok: true,
      fileId: 'feishu-file',
      messageId: 'feishu-message',
      stub: false,
    })
    await expect(mgr.uploadToIM({
      platform: 'im-dingtalk',
      filePath,
      channelId: '',
      targetUserId: 'user-1',
      apiBaseUrl: api.baseUrl,
    })).resolves.toMatchObject({
      ok: true,
      fileId: 'dingtalk-file',
      messageId: '314',
      stub: false,
    })
    await expect(mgr.uploadToIM({
      platform: 'im-wechat-work',
      filePath,
      channelId: '',
      targetUserId: 'user-2',
      apiBaseUrl: api.baseUrl,
    })).resolves.toMatchObject({
      ok: true,
      fileId: 'wecom-file',
      messageId: 'wecom-message',
      stub: false,
    })

    expect(api.calls).toContain('POST /open-apis/auth/v3/tenant_access_token/internal')
    expect(api.calls).toContain('GET /gettoken')
    expect(api.calls).toContain('GET /cgi-bin/gettoken')
    expect(api.calls).toContain('POST /topapi/message/corpconversation/asyncsend_v2')
    expect(api.calls).toContain('POST /cgi-bin/message/send')
    expect(api.calls.filter(call => call === 'POST /open-apis/auth/v3/tenant_access_token/internal'))
      .toHaveLength(1)
  })

  it('平台没有凭据时明确失败，不伪造成功', async () => {
    api = await startMockApi()
    const filePath = path.join(tmpDir, 'a.txt')
    fs.writeFileSync(filePath, 'hello')
    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-telegram',
      filePath,
      channelId: 'chat-1',
      targetUserId: 'user-1',
      apiBaseUrl: api.baseUrl,
    })

    expect(result).toMatchObject({ ok: false, stub: false })
    expect(result.error).toContain('no access token')
  })

  it('文件不存在、目录和体积超限都在联网前拒绝', async () => {
    const mgr = FileTransferManager.getInstance()
    const missing = await mgr.uploadToIM({
      platform: 'im-telegram',
      filePath: path.join(tmpDir, 'nope.txt'),
      channelId: 'ch',
      targetUserId: 'u',
    })
    expect(missing.error).toContain('file not found')

    const directory = await mgr.uploadToIM({
      platform: 'im-telegram',
      filePath: tmpDir,
      channelId: 'ch',
      targetUserId: 'u',
    })
    expect(directory.error).toContain('not a file')

    const filePath = path.join(tmpDir, 'big.bin')
    fs.writeFileSync(filePath, 'x')
    forcedFileSizes.set(path.resolve(filePath), 51 * 1024 * 1024)
    try {
      const tooLarge = await mgr.uploadToIM({
        platform: 'im-telegram',
        filePath,
        channelId: 'ch',
        targetUserId: 'u',
        accessToken: 'token',
      })
      expect(tooLarge.error).toContain('too large')
    } finally {
      forcedFileSizes.delete(path.resolve(filePath))
    }
  })

  it('进度由真实阶段驱动，最终为 100', async () => {
    api = await startMockApi()
    const filePath = path.join(tmpDir, 'p.txt')
    fs.writeFileSync(filePath, 'progress')
    const progress: number[] = []
    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-telegram',
      filePath,
      channelId: 'chat',
      targetUserId: 'user',
      apiBaseUrl: api.baseUrl,
      accessToken: 'token',
      onProgress: percent => progress.push(percent),
    })

    expect(result.ok).toBe(true)
    expect(progress[0]).toBe(1)
    expect(progress).toContain(80)
    expect(progress[progress.length - 1]).toBe(100)
  })

  it('网络 5xx 会重试，恢复后返回真实 id', async () => {
    let attempts = 0
    api = await startMockApi((pathname, req, _body, res) => {
      if (pathname === '/bottoken/sendDocument' && req.method === 'POST') {
        if (attempts++ === 0) {
          json(res, { ok: false }, 503)
          return true
        }
      }
      return false
    })
    const filePath = path.join(tmpDir, 'retry.txt')
    fs.writeFileSync(filePath, 'retry')

    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-telegram',
      filePath,
      channelId: 'chat',
      targetUserId: 'user',
      apiBaseUrl: api.baseUrl,
      accessToken: 'token',
    })
    expect(result).toMatchObject({ ok: true, messageId: '42', stub: false })
    expect(attempts).toBeGreaterThanOrEqual(2)
  })

  it('过期租户 token 自动刷新并加密回写配置', async () => {
    api = await startMockApi()
    const filePath = path.join(tmpDir, 'refresh.txt')
    fs.writeFileSync(filePath, 'refresh')
    const store = IMConfigStore.getInstance()
    store.set('im-feishu', {
      appId: 'app',
      appSecret: 'secret',
      accessToken: 'stale-token',
      accessTokenExpiresAt: Date.now() - 1,
      enabled: true,
    })

    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-feishu',
      filePath,
      channelId: 'oc_chat',
      targetUserId: '',
      apiBaseUrl: api.baseUrl,
    })

    expect(result, result.error).toMatchObject({ ok: true, stub: false })
    expect(api.calls).toContain('POST /open-apis/auth/v3/tenant_access_token/internal')
    const refreshed = store.get('im-feishu')
    expect(refreshed?.accessToken).toBe('feishu-minted-token')
    expect(refreshed?.accessTokenExpiresAt).toBeGreaterThan(Date.now())
  })

  it('飞书 200 + 鉴权错误码 → 刷新 token 后重试成功', async () => {
    let uploadAttempts = 0
    api = await startMockApi((pathname, req, _body, res) => {
      if (pathname === '/open-apis/im/v1/files' && req.method === 'POST' && uploadAttempts++ === 0) {
        json(res, { code: 99991663, msg: 'Invalid access token' })
        return true
      }
      return false
    })
    const filePath = path.join(tmpDir, 'feishu-refresh.txt')
    fs.writeFileSync(filePath, 'refresh')
    const store = IMConfigStore.getInstance()
    store.set('im-feishu', {
      appId: 'app',
      appSecret: 'app-secret',
      accessToken: 'stale-feishu-token',
      accessTokenExpiresAt: Date.now() + 60 * 60 * 1000,
      enabled: true,
    })

    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-feishu',
      filePath,
      channelId: 'oc_chat',
      targetUserId: '',
      apiBaseUrl: api.baseUrl,
    })

    expect(result, result.error).toMatchObject({
      ok: true,
      messageId: 'feishu-message',
      fileId: 'feishu-file',
      stub: false,
    })
    expect(uploadAttempts).toBe(2)
    expect(api.calls.filter(call => call === 'POST /open-apis/auth/v3/tenant_access_token/internal'))
      .toHaveLength(1)
    expect(store.get('im-feishu')?.accessToken).toBe('feishu-minted-token')
  })

  it('钉钉 HTTP 401 → 刷新 token 后重试成功', async () => {
    let uploadAttempts = 0
    api = await startMockApi((pathname, req, _body, res) => {
      if (pathname === '/media/upload' && req.method === 'POST' && uploadAttempts++ === 0) {
        json(res, { errcode: 40014, errmsg: 'unauthorized' }, 401)
        return true
      }
      return false
    })
    const filePath = path.join(tmpDir, 'dingtalk-refresh.txt')
    fs.writeFileSync(filePath, 'refresh')
    const store = IMConfigStore.getInstance()
    store.set('im-dingtalk', {
      appKey: 'key',
      appSecret: 'app-secret',
      agentId: 'agent-1',
      accessToken: 'stale-dingtalk-token',
      accessTokenExpiresAt: Date.now() + 60 * 60 * 1000,
      enabled: true,
    })

    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-dingtalk',
      filePath,
      channelId: '',
      targetUserId: 'user-1',
      apiBaseUrl: api.baseUrl,
    })

    expect(result, result.error).toMatchObject({
      ok: true,
      messageId: '314',
      fileId: 'dingtalk-file',
      stub: false,
    })
    expect(uploadAttempts).toBe(2)
    expect(api.calls.filter(call => call === 'GET /gettoken')).toHaveLength(1)
    expect(store.get('im-dingtalk')?.accessToken).toBe('dingtalk-minted-token')
  })

  it('企业微信 200 + 42001 → 发送阶段刷新 token 后重试成功', async () => {
    let sendAttempts = 0
    api = await startMockApi((pathname, req, _body, res) => {
      if (pathname === '/cgi-bin/message/send' && req.method === 'POST' && sendAttempts++ === 0) {
        json(res, { errcode: 42001, errmsg: 'access_token expired' })
        return true
      }
      return false
    })
    const filePath = path.join(tmpDir, 'wecom-refresh.txt')
    fs.writeFileSync(filePath, 'refresh')
    const store = IMConfigStore.getInstance()
    store.set('im-wechat-work', {
      corpId: 'corp',
      corpSecret: 'corp-secret',
      agentId: 'agent-2',
      accessToken: 'stale-wecom-token',
      accessTokenExpiresAt: Date.now() + 60 * 60 * 1000,
      enabled: true,
    })

    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-wechat-work',
      filePath,
      channelId: '',
      targetUserId: 'user-2',
      apiBaseUrl: api.baseUrl,
    })

    expect(result, result.error).toMatchObject({
      ok: true,
      messageId: 'wecom-message',
      fileId: 'wecom-file',
      stub: false,
    })
    expect(sendAttempts).toBe(2)
    expect(api.calls.filter(call => call === 'GET /cgi-bin/gettoken')).toHaveLength(1)
    expect(store.get('im-wechat-work')?.accessToken).toBe('wecom-minted-token')
  })

  it('刷新后仍鉴权失败时只重试一次，不进入循环', async () => {
    let uploadAttempts = 0
    api = await startMockApi((pathname, req, _body, res) => {
      if (pathname === '/media/upload' && req.method === 'POST') {
        uploadAttempts++
        json(res, { errcode: 40014, errmsg: 'invalid access token' })
        return true
      }
      return false
    })
    const filePath = path.join(tmpDir, 'dingtalk-loop.txt')
    fs.writeFileSync(filePath, 'refresh')
    IMConfigStore.getInstance().set('im-dingtalk', {
      appKey: 'key',
      appSecret: 'app-secret',
      accessToken: 'stale-dingtalk-token',
      accessTokenExpiresAt: Date.now() + 60 * 60 * 1000,
      enabled: true,
    })

    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-dingtalk',
      filePath,
      channelId: '',
      targetUserId: 'user-1',
      apiBaseUrl: api.baseUrl,
    })

    expect(result).toMatchObject({ ok: false, stub: false })
    expect(result.error).toContain('invalid access token')
    expect(uploadAttempts).toBe(2)
    expect(api.calls.filter(call => call === 'GET /gettoken')).toHaveLength(1)
  })

  it('显式 accessToken 失败时不会暗中替换调用方凭据', async () => {
    api = await startMockApi((pathname, req, _body, res) => {
      if (pathname === '/media/upload' && req.method === 'POST') {
        json(res, { errcode: 40014, errmsg: 'invalid access token' })
        return true
      }
      return false
    })
    const filePath = path.join(tmpDir, 'explicit-token.txt')
    fs.writeFileSync(filePath, 'explicit')

    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-dingtalk',
      filePath,
      channelId: '',
      targetUserId: 'user-1',
      apiBaseUrl: api.baseUrl,
      accessToken: 'caller-token',
    })

    expect(result).toMatchObject({ ok: false, stub: false })
    expect(api.calls).not.toContain('GET /gettoken')
  })
})

describe('FileTransferManager 平台限制', () => {
  it('6 个平台的体积上限保持显式', () => {
    const mgr = FileTransferManager.getInstance()
    expect(mgr.getMaxFileSize('im-feishu')).toBe(30 * 1024 * 1024)
    expect(mgr.getMaxFileSize('im-dingtalk')).toBe(20 * 1024 * 1024)
    expect(mgr.getMaxFileSize('im-wechat-work')).toBe(20 * 1024 * 1024)
    expect(mgr.getMaxFileSize('im-telegram')).toBe(50 * 1024 * 1024)
    expect(mgr.getMaxFileSize('im-slack')).toBe(1024 * 1024 * 1024)
    expect(mgr.getMaxFileSize('im-discord')).toBe(25 * 1024 * 1024)
  })

  it('支持平台列表为 6 个', () => {
    expect(FileTransferManager.getInstance().listSupportedPlatforms()).toHaveLength(6)
  })
})

describe('飞书出站媒体种类路由(inc-325)', () => {
  beforeEach(() => {
    IMConfigStore.getInstance().set('im-feishu', { appId: 'app', appSecret: 'secret', enabled: true })
  })

  it('png → im/v1/images + image_key + msg_type image 内联发出', async () => {
    let sendBody = ''
    api = await startMockApi((pathname, _req, body, res) => {
      if (pathname === '/open-apis/im/v1/messages') {
        sendBody = body.toString('utf8')
        json(res, { code: 0, data: { message_id: 'feishu-image-message' } })
        return true
      }
      return false
    })
    const filePath = path.join(tmpDir, 'photo.png')
    fs.writeFileSync(filePath, 'fake-png')
    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-feishu',
      filePath,
      channelId: 'oc_chat',
      targetUserId: '',
      apiBaseUrl: api.baseUrl,
    })
    expect(result, result.error).toMatchObject({
      ok: true,
      fileId: 'feishu-image',
      messageId: 'feishu-image-message',
      stub: false,
    })
    expect(api.calls).toContain('POST /open-apis/im/v1/images')
    expect(sendBody).toContain('"msg_type":"image"')
    expect(sendBody).toContain('\\"image_key\\":\\"feishu-image\\"')
  })

  it('超过 10MB 图片诚实拒绝(不触图片端点)', async () => {
    api = await startMockApi()
    const filePath = path.join(tmpDir, 'huge.png')
    fs.writeFileSync(filePath, 'x')
    forcedFileSizes.set(filePath, 10 * 1024 * 1024 + 1)
    try {
      const result = await FileTransferManager.getInstance().uploadToIM({
        platform: 'im-feishu',
        filePath,
        channelId: 'oc_chat',
        targetUserId: '',
        apiBaseUrl: api.baseUrl,
      })
      expect(result.ok).toBe(false)
      expect(result.error).toContain('image too large')
      expect(api.calls.some((c) => c.includes('/open-apis/im/v1/images'))).toBe(false)
    } finally {
      forcedFileSizes.delete(filePath)
    }
  })

  it('pdf 带 file_type pdf(飞书预览面); 未知扩展名照旧 stream', async () => {
    api = await startMockApi()
    const pdfPath = path.join(tmpDir, 'doc.pdf')
    fs.writeFileSync(pdfPath, 'pdf-bytes')
    await expect(FileTransferManager.getInstance().uploadToIM({
      platform: 'im-feishu',
      filePath: pdfPath,
      channelId: 'oc_chat',
      targetUserId: '',
      apiBaseUrl: api.baseUrl,
    })).resolves.toMatchObject({ ok: true, fileId: 'feishu-file' })
    const pdfForm = api.uploadBodies.map((b) => b.toString('utf8')).join('\n')
    expect(pdfForm).toMatch(/name="file_type"[\s\S]{0,8}pdf/)
    const txtPath = path.join(tmpDir, 'note.txt')
    fs.writeFileSync(txtPath, 'txt-bytes')
    await expect(FileTransferManager.getInstance().uploadToIM({
      platform: 'im-feishu',
      filePath: txtPath,
      channelId: 'oc_chat',
      targetUserId: '',
      apiBaseUrl: api.baseUrl,
    })).resolves.toMatchObject({ ok: true, fileId: 'feishu-file' })
    const allForms = api.uploadBodies.map((b) => b.toString('utf8')).join('\n')
    expect(allForms).toMatch(/name="file_type"[\s\S]{0,8}stream/)
  })
})

describe('inc-339: 飞书语音气泡融合(openclaw media-runtime 纪律)', () => {
  function synthOggOpusBuffer(): Buffer {
    const buffer = Buffer.alloc(28 + 24)
    buffer.write('OggS', 0, 4, 'latin1')
    buffer[26] = 1
    buffer.write('OpusHead', 28, 8, 'latin1')
    return buffer
  }

  it('原生 ogg/opus 文件 → msg_type audio 语音气泡(无需 audioAsVoice 门控)', async () => {
    let sendBody = ''
    api = await startMockApi((pathname, _req, body, res) => {
      if (pathname === '/open-apis/im/v1/messages') {
        sendBody = body.toString('utf8')
        json(res, { code: 0, data: { message_id: 'feishu-message' } })
        return true
      }
      return false
    })
    const filePath = path.join(tmpDir, 'voice.bin')
    fs.writeFileSync(filePath, synthOggOpusBuffer())
    IMConfigStore.getInstance().set('im-feishu', { appId: 'app', appSecret: 'secret', enabled: true })

    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-feishu',
      filePath,
      channelId: 'oc_chat',
      targetUserId: '',
      apiBaseUrl: api.baseUrl,
    })

    expect(result, result.error).toMatchObject({
      ok: true,
      fileId: 'feishu-file',
      messageId: 'feishu-message',
      stub: false,
    })
    const sendPayload = JSON.parse(sendBody) as { msg_type: string; content: string }
    expect(sendPayload.msg_type).toBe('audio')
    expect(JSON.parse(sendPayload.content)).toEqual({ file_key: 'feishu-file' })
    // 上传面: file_type opus + 原文件名; ffprobe 缺位/失败 → 诚实不带 duration
    const uploadBody = api.uploadBodies[0].toString('latin1')
    expect(uploadBody).toContain('opus')
    expect(uploadBody).toContain('voice.bin')
    expect(uploadBody).not.toContain('name="duration"')
  })

  it('audioAsVoice + 非 Opus 音频(ffmpeg 缺位/失败) → 诚实降级文件发送', async () => {
    let sendBody = ''
    api = await startMockApi((pathname, _req, body, res) => {
      if (pathname === '/open-apis/im/v1/messages') {
        sendBody = body.toString('utf8')
        json(res, { code: 0, data: { message_id: 'feishu-message' } })
        return true
      }
      return false
    })
    const filePath = path.join(tmpDir, 'note.mp3')
    fs.writeFileSync(filePath, 'not-really-audio')
    IMConfigStore.getInstance().set('im-feishu', {
      appId: 'app',
      appSecret: 'secret',
      enabled: true,
      audioAsVoice: true,
    })

    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-feishu',
      filePath,
      channelId: 'oc_chat',
      targetUserId: '',
      apiBaseUrl: api.baseUrl,
    })

    expect(result, result.error).toMatchObject({
      ok: true,
      fileId: 'feishu-file',
      messageId: 'feishu-message',
    })
    // 诚实降级: msg_type 回落 file, 上传内容仍是原文件(不伪造转码产物)
    const sendPayload = JSON.parse(sendBody) as { msg_type: string }
    expect(sendPayload.msg_type).toBe('file')
    expect(api.uploadBodies[0].includes(Buffer.from('not-really-audio'))).toBe(true)
  })
})

describe('inc-340: 视频封面与 media 路由(openclaw prepareVideoCover 纪律)', () => {
  it('视频 → media 路由; 封面提取失败(ffmpeg 缺位/垃圾输入) → 诚实降级 msg_type file', async () => {
    let sendBody = ''
    api = await startMockApi((pathname, _req, body, res) => {
      if (pathname === '/open-apis/im/v1/messages') {
        sendBody = body.toString('utf8')
        json(res, { code: 0, data: { message_id: 'feishu-message' } })
        return true
      }
      return false
    })
    const filePath = path.join(tmpDir, 'clip.mp4')
    fs.writeFileSync(filePath, 'not-really-video')
    IMConfigStore.getInstance().set('im-feishu', { appId: 'app', appSecret: 'secret', enabled: true })

    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-feishu',
      filePath,
      channelId: 'oc_chat',
      targetUserId: '',
      apiBaseUrl: api.baseUrl,
    })

    expect(result, result.error).toMatchObject({
      ok: true,
      fileId: 'feishu-file',
      messageId: 'feishu-message',
      stub: false,
    })
    const sendPayload = JSON.parse(sendBody) as { msg_type: string; content: string }
    // 无封面 → 诚实降级文件发送(openclaw media && !imageKey → file 纪律等价)
    expect(sendPayload.msg_type).toBe('file')
    expect(JSON.parse(sendPayload.content)).toEqual({ file_key: 'feishu-file' })
    // 上传面: file_type mp4 + 原文件名; ffprobe 缺位/垃圾输入 → duration 诚实缺位
    const uploadBody = api.uploadBodies[0].toString('latin1')
    expect(uploadBody).toContain('clip.mp4')
    expect(uploadBody).not.toContain('name="duration"')
  })
})

describe('inc-341: mediaUrl 远程面', () => {
  const REMOTE_BYTES = Buffer.from('remote-image-bytes')

  function remoteMediaOverride(
    pathname: string,
    _req: IncomingMessage,
    _body: Buffer,
    res: ServerResponse,
  ): boolean {
    if (pathname === '/remote/clip.jpg') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' })
      res.end(REMOTE_BYTES)
      return true
    }
    return false
  }

  function countRemoteDirs(): number {
    return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('nw-remote-')).length
  }

  it('远程 URL → 下载后走既有 telegram 上传管线(临时目录清理)', async () => {
    api = await startMockApi(remoteMediaOverride)
    const before = countRemoteDirs()
    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-telegram',
      filePath: '',
      mediaUrl: `${api.baseUrl}/remote/clip.jpg`,
      channelId: 'chat-1',
      targetUserId: 'user-1',
      apiBaseUrl: api.baseUrl,
      accessToken: 'test-token',
    })
    expect(result, result.error).toMatchObject({
      ok: true,
      stub: false,
      messageId: '42',
      fileId: 'telegram-file',
      fileSize: REMOTE_BYTES.length,
    })
    expect(api.uploadBodies[0].includes(Buffer.from('remote-image-bytes'))).toBe(true)
    expect(api.uploadBodies[0].includes(Buffer.from('clip.jpg'))).toBe(true)
    expect(countRemoteDirs()).toBe(before)
  })

  it('非 http 协议 URL 诚实拒绝(不触上传)', async () => {
    api = await startMockApi()
    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-telegram',
      filePath: '',
      mediaUrl: 'ftp://x.example/a.jpg',
      channelId: 'chat-1',
      targetUserId: 'user-1',
      apiBaseUrl: api.baseUrl,
      accessToken: 'test-token',
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('http/https only')
  })

  it('filePath 与 mediaUrl 皆空 → 诚实报错', async () => {
    api = await startMockApi()
    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-telegram',
      filePath: '',
      channelId: 'chat-1',
      targetUserId: 'user-1',
      apiBaseUrl: api.baseUrl,
      accessToken: 'test-token',
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('attachment source required')
  })

  it('远程下载失败(不可达)→ ok:false 诚实回报', async () => {
    api = await startMockApi()
    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-telegram',
      filePath: '',
      mediaUrl: 'http://127.0.0.1:1/clip.jpg',
      channelId: 'chat-1',
      targetUserId: 'user-1',
      apiBaseUrl: api.baseUrl,
      accessToken: 'test-token',
    })
    expect(result.ok).toBe(false)
    expect(result.error).toBeTruthy()
  })

  it('filePath 非空优先(mediaUrl 忽略; 本地面纪律不变)', async () => {
    api = await startMockApi()
    const filePath = path.join(tmpDir, 'local-first.txt')
    fs.writeFileSync(filePath, 'hello')
    const result = await FileTransferManager.getInstance().uploadToIM({
      platform: 'im-telegram',
      filePath,
      mediaUrl: 'ftp://x.example/bad.jpg',
      channelId: 'chat-1',
      targetUserId: 'user-1',
      apiBaseUrl: api.baseUrl,
      accessToken: 'test-token',
    })
    expect(result, result.error).toMatchObject({ ok: true, fileSize: 5 })
    expect(api.uploadBodies[0].includes(Buffer.from('hello'))).toBe(true)
  })
})
