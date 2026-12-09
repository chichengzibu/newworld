import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as https from 'node:https'
import * as os from 'node:os'
import * as path from 'node:path'
import { IMWebhookConfigStore } from '../../electron/channel/IMWebhookConfigStore'
import {
  computeIMWebhookSignature,
  verifyIMWebhookRequest,
  WEBHOOK_KEY_HEADER,
  WEBHOOK_NONCE_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
} from '../../electron/channel/IMWebhookSecurity'
import { IMWebhookReplayStore } from '../../electron/channel/IMWebhookReplayStore'
import { IMWebhookServer } from '../../electron/channel/IMWebhookServer'
import type { ChannelMessage } from '../../electron/contracts/types'

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nw-webhook-'))
}

function makeStore(dir: string): IMWebhookConfigStore {
  return new IMWebhookConfigStore(path.join(dir, 'im-webhook.json.enc'))
}

function eventBody(eventId = 'evt-1'): Buffer {
  return Buffer.from(JSON.stringify({
    eventId,
    message: {
      from: 'user-1',
      to: 'room-1',
      text: 'hello',
    },
  }), 'utf8')
}

const TLS_FIXTURE_DIR = path.join(__dirname, '..', 'fixtures', 'tls')
const TLS_CERT_PATH = path.join(TLS_FIXTURE_DIR, 'localhost-cert.pem')
const TLS_KEY_PATH = path.join(TLS_FIXTURE_DIR, 'localhost-key.pem')

function signedHeaders(
  keyId: string,
  secret: string,
  nonce: string,
  timestamp: number,
  body: Buffer,
): Record<string, string> {
  return {
    'content-type': 'application/json',
    [WEBHOOK_KEY_HEADER]: keyId,
    [WEBHOOK_TIMESTAMP_HEADER]: String(timestamp),
    [WEBHOOK_NONCE_HEADER]: nonce,
    [WEBHOOK_SIGNATURE_HEADER]: `v1=${computeIMWebhookSignature(
      secret,
      String(timestamp),
      nonce,
      body,
    )}`,
  }
}

async function post(
  port: number,
  pathname: string,
  body: Buffer,
  headers: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method: 'POST',
      headers: {
        ...headers,
        'content-length': String(body.length),
      },
    }, (res) => {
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
    })
    req.on('error', reject)
    req.end(body)
  })
}

async function postHttps(
  port: number,
  pathname: string,
  body: Buffer,
  headers: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method: 'POST',
      rejectUnauthorized: false,
      headers: {
        ...headers,
        'content-length': String(body.length),
      },
    }, (res) => {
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
    })
    req.on('error', reject)
    req.end(body)
  })
}

describe('IM signed webhook ingress', () => {
  const cleanup: string[] = []

  afterEach(() => {
    for (const dir of cleanup.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('redacts secrets and rejects revoked or expired keys', async () => {
    const dir = tempDir()
    cleanup.push(dir)
    const store = makeStore(dir)
    await store.updateServerSettings({ enabled: true })
    await store.setChannelEnabled('im-feishu', true)
    const rotated = await store.rotateKey('im-feishu')

    const redacted = store.getRedactedConfig()
    expect(JSON.stringify(redacted)).not.toContain(rotated.secret)
    expect(rotated.keyId).toMatch(/^nw_[a-f0-9]{24}$/)

    const body = eventBody()
    const timestamp = Date.now()
    const headers = signedHeaders(
      rotated.keyId,
      rotated.secret,
      'nonce-valid-123456',
      timestamp,
      body,
    )
    expect(verifyIMWebhookRequest({
      channel: store.getRuntimeChannel('im-feishu'),
      headers,
      rawBody: body,
      now: timestamp,
    }).ok).toBe(true)

    expect(await store.revokeKey('im-feishu', rotated.keyId)).toBe(true)
    expect(verifyIMWebhookRequest({
      channel: store.getRuntimeChannel('im-feishu'),
      headers,
      rawBody: body,
      now: timestamp + 1,
    })).toEqual({ ok: false, reason: 'revoked-key' })
  })

  it('rotates keys with a bounded grace period', async () => {
    const dir = tempDir()
    cleanup.push(dir)
    const store = makeStore(dir)
    const first = await store.rotateKey('im-dingtalk', 60_000)
    const second = await store.rotateKey('im-dingtalk', 60_000)
    const view = store.getRedactedConfig().channels.find((entry) =>
      entry.kind === 'im-dingtalk'
    )
    expect(view?.keys.map((key) => key.id)).toEqual([first.keyId, second.keyId])
    expect(view?.keys[0]?.state).toBe('grace')
    expect(view?.keys[1]?.state).toBe('active')
  })

  it('fails closed and blocks writes when encrypted config is damaged', async () => {
    const dir = tempDir()
    cleanup.push(dir)
    const filePath = path.join(dir, 'im-webhook.json.enc')
    fs.writeFileSync(filePath, 'not-a-valid-encrypted-store', 'utf8')

    const store = makeStore(dir)
    expect(store.getRuntimeConfig()).toMatchObject({
      enabled: false,
      channels: [],
    })
    expect(store.hasRunnableChannel()).toBe(false)
    await expect(store.updateServerSettings({ enabled: true })).rejects.toThrow(
      /protected from writes/,
    )
  })

  it('serializes nonce consumption across store instances', async () => {
    const dir = tempDir()
    cleanup.push(dir)
    const filePath = path.join(dir, 'replay.json')
    const a = new IMWebhookReplayStore({ filePath })
    const b = new IMWebhookReplayStore({ filePath })
    const expiresAt = Date.now() + 60_000
    const results = await Promise.all([
      a.consume('im-feishu', 'nw_key_123', 'nonce-concurrent-123', expiresAt),
      b.consume('im-feishu', 'nw_key_123', 'nonce-concurrent-123', expiresAt),
    ])
    expect(results.sort()).toEqual(['accepted', 'replay'])
    expect(fs.existsSync(filePath)).toBe(true)
    expect(fs.readFileSync(filePath, 'utf8')).not.toContain('nonce-concurrent-123')
  })

  it('accepts one signed delivery, rejects replay, tampering and revocation', async () => {
    const dir = tempDir()
    cleanup.push(dir)
    const store = makeStore(dir)
    await store.updateServerSettings({
      enabled: true,
      basePath: '/hooks/im',
      maxBodyBytes: 64 * 1024,
    })
    await store.setChannelEnabled('im-feishu', true)
    const key = await store.rotateKey('im-feishu')
    const pushed: Array<{ kind: string; message: ChannelMessage }> = []
    const server = new IMWebhookServer({
      configStore: store,
      replayStore: new IMWebhookReplayStore({
        filePath: path.join(dir, 'replay.json'),
      }),
      pushMessage: (kind, message) => {
        pushed.push({ kind, message })
      },
    })
    const started = await server.start(0)
    expect(started.ok).toBe(true)
    cleanup.push(path.join(dir, 'server-running'))

    try {
      const body = eventBody('evt-accepted')
      const timestamp = Date.now()
      const headers = signedHeaders(
        key.keyId,
        key.secret,
        'nonce-accepted-12345',
        timestamp,
        body,
      )
      const accepted = await post(
        started.port,
        '/hooks/im/im-feishu',
        body,
        headers,
      )
      expect(accepted.status).toBe(202)
      expect(pushed).toHaveLength(1)
      expect(pushed[0].message).toMatchObject({
        from: 'user-1',
        to: 'room-1',
        text: 'hello',
        subject: 'evt-accepted',
      })

      const replay = await post(
        started.port,
        '/hooks/im/im-feishu',
        body,
        headers,
      )
      expect(replay.status).toBe(409)
      expect(replay.json.errorCode).toBe('REPLAY_DETECTED')

      const tamperedBody = eventBody('evt-tampered')
      const tampered = await post(
        started.port,
        '/hooks/im/im-feishu',
        tamperedBody,
        headers,
      )
      expect(tampered.status).toBe(401)
      expect(tampered.json.errorCode).toBe('INVALID_SIGNATURE')

      await makeStore(dir).revokeKey('im-feishu', key.keyId)
      const revokedBody = eventBody('evt-revoked')
      const revokedTimestamp = Date.now()
      const revoked = await post(
        started.port,
        '/hooks/im/im-feishu',
        revokedBody,
        signedHeaders(
          key.keyId,
          key.secret,
          'nonce-revoked-123456',
          revokedTimestamp,
          revokedBody,
        ),
      )
      expect(revoked.status).toBe(401)
      expect(revoked.json.errorCode).toBe('AUTH_REVOKED_KEY')
      expect(server.getStatus()).toMatchObject({
        running: true,
        accepted: 1,
        rejected: 3,
      })
    } finally {
      await server.stop()
    }
  })

  it('serves signed requests over native TLS without exposing key material', async () => {
    const dir = tempDir()
    cleanup.push(dir)
    const store = makeStore(dir)
    await store.updateServerSettings({
      enabled: true,
      tlsEnabled: true,
      tlsCertificatePath: TLS_CERT_PATH,
      tlsPrivateKeyPath: TLS_KEY_PATH,
    })
    await store.setChannelEnabled('im-feishu', true)
    const key = await store.rotateKey('im-feishu')
    const pushed: ChannelMessage[] = []
    const server = new IMWebhookServer({
      configStore: store,
      replayStore: new IMWebhookReplayStore({
        filePath: path.join(dir, 'replay.json'),
      }),
      pushMessage: (_kind, message) => {
        pushed.push(message)
      },
    })
    const started = await server.start(0)
    expect(started).toMatchObject({ ok: true, protocol: 'https' })

    try {
      const body = eventBody('evt-tls')
      const timestamp = Date.now()
      const accepted = await postHttps(
        started.port,
        '/hooks/im/im-feishu',
        body,
        signedHeaders(
          key.keyId,
          key.secret,
          'nonce-tls-accepted-123',
          timestamp,
          body,
        ),
      )
      expect(accepted.status).toBe(202)
      expect(pushed).toHaveLength(1)
      expect(server.getStatus()).toMatchObject({
        running: true,
        protocol: 'https',
      })

      const redacted = store.getRedactedConfig()
      expect(redacted).toMatchObject({
        tlsEnabled: true,
        tlsConfigured: true,
      })
      const serialized = JSON.stringify(redacted)
      expect(serialized).not.toContain(TLS_CERT_PATH)
      expect(serialized).not.toContain(TLS_KEY_PATH)
      expect(serialized).not.toContain('BEGIN PRIVATE KEY')

      await expect(post(
        started.port,
        '/hooks/im/im-feishu',
        body,
        signedHeaders(
          key.keyId,
          key.secret,
          'nonce-tls-plaintext-123',
          timestamp,
          body,
        ),
      )).rejects.toThrow()
    } finally {
      await server.stop()
    }
  })

  it('fails closed when TLS material is invalid and never downgrades to HTTP', async () => {
    const dir = tempDir()
    cleanup.push(dir)
    const invalidCert = path.join(dir, 'invalid-cert.pem')
    fs.writeFileSync(invalidCert, 'not a certificate', 'utf8')
    const store = makeStore(dir)
    await store.updateServerSettings({
      enabled: true,
      tlsEnabled: true,
      tlsCertificatePath: invalidCert,
      tlsPrivateKeyPath: TLS_KEY_PATH,
    })
    await store.setChannelEnabled('im-slack', true)
    await store.rotateKey('im-slack')

    const server = new IMWebhookServer({
      configStore: store,
      pushMessage: vi.fn(),
    })
    const started = await server.start(0)
    expect(started).toMatchObject({
      ok: false,
      protocol: 'https',
    })
    expect(started.error).toMatch(/^TLS_CONFIGURATION_INVALID:/)
    expect(server.isRunning()).toBe(false)
    expect(server.getStatus()).toMatchObject({
      running: false,
      protocol: 'https',
    })
  })

  it('rejects TLS configuration without both certificate and private key', async () => {
    const dir = tempDir()
    cleanup.push(dir)
    const store = makeStore(dir)
    await expect(store.updateServerSettings({
      enabled: true,
      tlsEnabled: true,
    })).rejects.toThrow(/certificate and private key/)
  })

  it('rejects unsupported methods, content types over the size limit', async () => {
    const dir = tempDir()
    cleanup.push(dir)
    const store = makeStore(dir)
    await store.updateServerSettings({
      enabled: true,
      maxBodyBytes: 16 * 1024,
    })
    await store.setChannelEnabled('im-slack', true)
    const key = await store.rotateKey('im-slack')
    const server = new IMWebhookServer({
      configStore: store,
      replayStore: new IMWebhookReplayStore({
        filePath: path.join(dir, 'replay.json'),
      }),
      pushMessage: vi.fn(),
    })
    const started = await server.start(0)

    try {
      const body = eventBody()
      const timestamp = Date.now()
      const headers = signedHeaders(
        key.keyId,
        key.secret,
        'nonce-content-123456',
        timestamp,
        body,
      )
      const wrongType = await post(
        started.port,
        '/hooks/im/im-slack',
        body,
        { ...headers, 'content-type': 'text/plain' },
      )
      expect(wrongType.status).toBe(415)
      expect(wrongType.json.errorCode).toBe('UNSUPPORTED_MEDIA_TYPE')

      const oversized = Buffer.concat([body, Buffer.alloc(17 * 1024, 0x20)])
      const large = await post(
        started.port,
        '/hooks/im/im-slack',
        oversized,
        signedHeaders(
          key.keyId,
          key.secret,
          'nonce-large-12345678',
          timestamp,
          oversized,
        ),
      )
      expect(large.status).toBe(413)
      expect(large.json.errorCode).toBe('PAYLOAD_TOO_LARGE')
    } finally {
      await server.stop()
    }
  })

  it('rejects requests over the per-source rate limit', async () => {
    const dir = tempDir()
    cleanup.push(dir)
    const store = makeStore(dir)
    await store.updateServerSettings({ enabled: true })
    await store.setChannelEnabled('im-slack', true)
    const key = await store.rotateKey('im-slack')
    const server = new IMWebhookServer({
      configStore: store,
      replayStore: new IMWebhookReplayStore({
        filePath: path.join(dir, 'replay.json'),
      }),
      maxRequestsPerMinute: 1,
      pushMessage: vi.fn(),
    })
    const started = await server.start(0)

    try {
      const firstBody = eventBody('evt-rate-1')
      const timestamp = Date.now()
      const first = await post(
        started.port,
        '/hooks/im/im-slack',
        firstBody,
        signedHeaders(key.keyId, key.secret, 'nonce-rate-1-123456', timestamp, firstBody),
      )
      expect(first.status).toBe(202)

      const secondBody = eventBody('evt-rate-2')
      const second = await post(
        started.port,
        '/hooks/im/im-slack',
        secondBody,
        signedHeaders(key.keyId, key.secret, 'nonce-rate-2-123456', timestamp, secondBody),
      )
      expect(second.status).toBe(429)
      expect(second.json.errorCode).toBe('RATE_LIMITED')
    } finally {
      await server.stop()
    }
  })

  it('bounds concurrent deliveries instead of accepting an unbounded queue', async () => {
    const dir = tempDir()
    cleanup.push(dir)
    const store = makeStore(dir)
    await store.updateServerSettings({ enabled: true })
    await store.setChannelEnabled('im-discord', true)
    const key = await store.rotateKey('im-discord')
    let releaseDelivery: (() => void) | undefined
    let markEntered: (() => void) | undefined
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve
    })
    const server = new IMWebhookServer({
      configStore: store,
      replayStore: new IMWebhookReplayStore({
        filePath: path.join(dir, 'replay.json'),
      }),
      maxConcurrentRequests: 1,
      maxRequestsPerMinute: 10,
      pushMessage: () => new Promise<void>((resolve) => {
        releaseDelivery = resolve
        markEntered?.()
      }),
    })
    const started = await server.start(0)

    try {
      const firstBody = eventBody('evt-concurrent-1')
      const timestamp = Date.now()
      const firstPromise = post(
        started.port,
        '/hooks/im/im-discord',
        firstBody,
        signedHeaders(key.keyId, key.secret, 'nonce-concurrent-1', timestamp, firstBody),
      )
      await entered

      const secondBody = eventBody('evt-concurrent-2')
      const second = await post(
        started.port,
        '/hooks/im/im-discord',
        secondBody,
        signedHeaders(key.keyId, key.secret, 'nonce-concurrent-2', timestamp, secondBody),
      )
      expect(second.status).toBe(503)
      expect(second.json.errorCode).toBe('SERVER_BUSY')

      releaseDelivery?.()
      expect((await firstPromise).status).toBe(202)
    } finally {
      releaseDelivery?.()
      await server.stop()
    }
  })
})
