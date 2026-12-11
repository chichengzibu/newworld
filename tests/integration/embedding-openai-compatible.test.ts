// @vitest-environment node

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'

/**
 * OpenAI-compatible embedding end-to-end guard.
 *
 * Unlike the unit suite, this test uses a real localhost HTTP server and the
 * real EmbeddingService fetch path. It verifies both a single embedding request
 * and probe()'s three-request semantic check without external network access.
 */

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp/newworld-embedding-openai-e2e'),
    getVersion: vi.fn(() => '4.5.0-alpha'),
    getPlatform: vi.fn(() => 'win32'),
    getAppPath: vi.fn(() => '/tmp/newworld-embedding-openai-e2e-app'),
  },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((value: string) => Buffer.from(value, 'utf-8')),
    decryptString: vi.fn((value: Buffer) => value.toString('utf-8')),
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

function mockVector(text: string): number[] {
  const fileTask = /桌面|文件|分类|整理/.test(text) ? 1 : 0
  const weatherTask = /天气|散步/.test(text) ? 1 : 0
  return [fileTask, fileTask ? 0.9 : 0.05, weatherTask, weatherTask ? 0.9 : 0.05]
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  return JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Record<string, unknown>
}

function json(res: ServerResponse, value: unknown, status = 200): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(value))
}

describe('OpenAI-compatible embedding E2E', () => {
  let server: http.Server
  let baseUrl = ''
  const requests: Array<{
    url: string
    authorization: string | undefined
    body: Record<string, unknown>
  }> = []

  beforeAll(async () => {
    server = http.createServer(async (req, res) => {
      const body = await readJson(req)
      requests.push({
        url: req.url ?? '',
        authorization: req.headers.authorization,
        body,
      })
      if (req.method !== 'POST' || req.url !== '/v1/embeddings') {
        json(res, { error: 'not found' }, 404)
        return
      }
      const input = typeof body.input === 'string' ? body.input : ''
      json(res, { data: [{ embedding: mockVector(input) }] })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('embedding mock failed to bind')
    baseUrl = `http://127.0.0.1:${address.port}`
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
      server.closeAllConnections()
    })
  })

  beforeEach(() => {
    requests.length = 0
  })

  async function configureService(overrides: {
    apiKey?: string
    baseUrl?: string
    provider?: 'openai' | 'zhipu'
  } = {}) {
    const { ConfigStore } = await import('../../electron/core/ConfigStore')
    const { EmbeddingService } = await import('../../electron/hermes/EmbeddingService')
    ;(ConfigStore as unknown as { instance: unknown }).instance = undefined
    ;(EmbeddingService as unknown as { instance: unknown }).instance = undefined
    const service = EmbeddingService.getInstance()
    service.setConfig({
      provider: overrides.provider ?? 'openai',
      apiKey: 'sk-mock-embedding-e2e',
      baseUrl: overrides.baseUrl ?? `${baseUrl}/v1`,
      model: 'mock-embed-v1',
      ...(overrides.apiKey !== undefined ? { apiKey: overrides.apiKey } : {}),
    })
    return service
  }

  it('embedText 通过真实 localhost HTTP 请求返回向量与请求形状', async () => {
    const service = await configureService()
    const vector = await service.embedText('把桌面上的文件分类整理', { cache: false })

    expect(vector).toEqual([1, 0.9, 0, 0.05])
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      url: '/v1/embeddings',
      authorization: 'Bearer sk-mock-embedding-e2e',
      body: { model: 'mock-embed-v1', input: '把桌面上的文件分类整理' },
    })
  })

  it('probe 通过真实 HTTP 验证真向量语义门槛', async () => {
    const service = await configureService()
    const result = await service.probe()

    expect(result).toMatchObject({
      ok: true,
      model: 'openai-ada',
      realVectors: true,
      reachable: true,
      dimension: 4,
    })
    expect(result.semanticCheck?.meaningful).toBe(true)
    expect(result.semanticCheck!.similar).toBeGreaterThan(result.semanticCheck!.unrelated)
    expect(requests).toHaveLength(3)
  })

  it('本机 OpenAI-compatible 嵌入服务允许无密钥，且不发送空 Authorization', async () => {
    const service = await configureService({ apiKey: '' })
    const vector = await service.embedText('把桌面上的文件分类整理', { cache: false })

    expect(vector).toEqual([1, 0.9, 0, 0.05])
    expect(requests).toHaveLength(1)
    expect(requests[0]?.authorization).toBeUndefined()
  })

  it('远端 OpenAI-compatible 嵌入服务仍拒绝无密钥配置', async () => {
    const service = await configureService({
      apiKey: '',
      baseUrl: 'https://api.example.com/v1',
    })
    const result = await service.probe()

    expect(result.ok).toBe(false)
    expect(result.error).toContain('缺少 API Key')
    expect(requests).toHaveLength(0)
  })

  it('智谱嵌入即使指向回环地址也仍要求密钥', async () => {
    const service = await configureService({
      provider: 'zhipu',
      apiKey: '',
    })
    const result = await service.probe()

    expect(result.ok).toBe(false)
    expect(result.error).toContain('缺少 API Key')
    expect(requests).toHaveLength(0)
  })
})
