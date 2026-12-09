import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  OpenClawHttpBodyError,
  readOpenClawJsonBody,
} from '../../electron/openclaw/OpenClawHttpBody'

const MAX_BYTES = 128

let server: Server
let port = 0

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(payload))
}

function readRequest(
  path: string,
  headers: Record<string, string | number>,
  chunks: Buffer[] = [],
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path,
      method: 'POST',
      headers,
    }, (res: IncomingMessage) => {
      const responseChunks: Buffer[] = []
      res.on('data', (chunk) => responseChunks.push(Buffer.from(chunk)))
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          body: JSON.parse(Buffer.concat(responseChunks).toString('utf-8')) as Record<string, unknown>,
        })
      })
    })
    req.on('error', reject)
    for (const chunk of chunks) req.write(chunk)
    req.end()
  })
}

describe('OpenClaw HTTP request body boundary', () => {
  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
      try {
        const body = await readOpenClawJsonBody(req, MAX_BYTES)
        sendJson(res, path === '/echo' ? 200 : 404, body)
      } catch (error) {
        if (error instanceof OpenClawHttpBodyError) {
          res.setHeader('Connection', 'close')
          sendJson(res, error.statusCode, {
            errorCode: error.errorCode,
            error: error.message,
          })
          return
        }
        sendJson(res, 500, { errorCode: 'TEST_FAILURE' })
      }
    })
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('missing test port')
        port = address.port
        resolve()
      })
    })
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    })
  })

  it('accepts JSON content types within the byte budget', async () => {
    const body = Buffer.from('{"ok":true}', 'utf-8')
    const result = await readRequest('/echo', {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
    }, [body])

    expect(result).toEqual({ status: 200, body: { ok: true } })
  })

  it('accepts structured +json media types', async () => {
    const body = Buffer.from('{"kind":"event"}', 'utf-8')
    const result = await readRequest('/echo', {
      'Content-Type': 'application/vnd.new-world+json',
      'Content-Length': body.length,
    }, [body])

    expect(result.status).toBe(200)
    expect(result.body).toEqual({ kind: 'event' })
  })

  it('rejects missing or non-JSON content types before buffering', async () => {
    const text = Buffer.from('{"ok":true}', 'utf-8')
    const result = await readRequest('/echo', {
      'Content-Type': 'text/plain',
      'Content-Length': text.length,
    }, [text])

    expect(result.status).toBe(415)
    expect(result.body.errorCode).toBe('UNSUPPORTED_MEDIA_TYPE')
  })

  it('rejects a declared payload larger than the budget', async () => {
    const result = await readRequest('/echo', {
      'Content-Type': 'application/json',
      'Content-Length': MAX_BYTES + 1,
    }, [Buffer.from('{}')])

    expect(result.status).toBe(413)
    expect(result.body.errorCode).toBe('PAYLOAD_TOO_LARGE')
  })

  it('stops a chunked stream as soon as it crosses the budget', async () => {
    const result = await readRequest('/echo', {
      'Content-Type': 'application/json',
    }, [
      Buffer.alloc(80, 0x61),
      Buffer.alloc(80, 0x62),
    ])

    expect(result.status).toBe(413)
    expect(result.body.errorCode).toBe('PAYLOAD_TOO_LARGE')
  })

  it('distinguishes empty, malformed and non-object JSON bodies', async () => {
    const empty = await readRequest('/echo', {
      'Content-Type': 'application/json',
      'Content-Length': 0,
    })
    expect(empty.status).toBe(400)
    expect(empty.body.errorCode).toBe('EMPTY_BODY')

    const malformedBody = Buffer.from('{not-json', 'utf-8')
    const malformed = await readRequest('/echo', {
      'Content-Type': 'application/json',
      'Content-Length': malformedBody.length,
    }, [malformedBody])
    expect(malformed.status).toBe(400)
    expect(malformed.body.errorCode).toBe('INVALID_JSON')

    const arrayBody = Buffer.from('[]', 'utf-8')
    const array = await readRequest('/echo', {
      'Content-Type': 'application/json',
      'Content-Length': arrayBody.length,
    }, [arrayBody])
    expect(array.status).toBe(400)
    expect(array.body.errorCode).toBe('INVALID_JSON_OBJECT')
  })
})
