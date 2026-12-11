/**
 * New World - SandboxProxy
 *
 * 把 renderer 的预览请求转发到本机沙箱内服务。目标限定为回环 origin，
 * 响应体有硬预算，错误只返回纯文本，避免把未转义内容作为 HTML 注入预览框。
 */

import { LogManager } from '../core/LogManager'

const PROXY_TIMEOUT_MS = 8_000
const PROXY_MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const PROXY_MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

export interface ProxyRequest {
  method: string
  url: string
  headers: Record<string, string>
  body?: string
}

export interface ProxyResponse {
  statusCode: number
  headers: Record<string, string>
  body: string
  durationMs: number
  stub: boolean
  error?: string
}

class ProxyInputError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message)
  }
}

export class SandboxProxy {
  private static instance: SandboxProxy
  private log = LogManager.getInstance()

  private constructor() {}

  public static getInstance(): SandboxProxy {
    if (!SandboxProxy.instance) SandboxProxy.instance = new SandboxProxy()
    return SandboxProxy.instance
  }

  async forward(req: ProxyRequest, targetUrl: string): Promise<ProxyResponse> {
    const startMs = Date.now()
    let url: URL
    try {
      url = buildLoopbackUrl(targetUrl, req.url)
      const headers: Record<string, string> = {}
      for (const [key, value] of Object.entries(req.headers)) {
        if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) headers[key] = value
      }
      headers.host = url.host
      const fetchInit: RequestInit = {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : (req.body ?? ''),
      }
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), PROXY_TIMEOUT_MS)
      fetchInit.signal = ctrl.signal
      try {
        const { response: resp, finalUrl } = await fetchLoopbackWithRedirects(url, fetchInit)
        const body = await readBoundedResponseBody(resp)
        const responseHeaders: Record<string, string> = {}
        resp.headers.forEach((v, k) => { responseHeaders[k] = v })
        this.log.info(`SandboxProxy.forward: ${req.method} ${finalUrl.toString()} → ${resp.status} (${Date.now() - startMs}ms)`)
        return {
          statusCode: resp.status,
          headers: responseHeaders,
          body,
          durationMs: Date.now() - startMs,
          stub: false,
        }
      } finally {
        clearTimeout(timer)
      }
    } catch (e) {
      const err = String((e as Error).message ?? e)
      const statusCode = e instanceof ProxyInputError ? e.statusCode : 502
      this.log.warn(`SandboxProxy.forward failed: ${req.method} ${req.url} (${err})`)
      return {
        statusCode,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'x-content-type-options': 'nosniff',
        },
        body: `${statusCode === 400 || statusCode === 403 ? 'proxy rejected' : 'proxy error'}: ${req.method} ${req.url}\n${err}`,
        durationMs: Date.now() - startMs,
        stub: true,
        error: err,
      }
    }
  }
}

function buildLoopbackUrl(targetUrl: string, requestPath: string): URL {
  let target: URL
  try {
    target = new URL(targetUrl)
  } catch {
    throw new ProxyInputError('invalid proxy target URL', 400)
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new ProxyInputError('proxy target protocol must be http or https', 400)
  }
  if (!isLoopbackHostname(target.hostname)) {
    throw new ProxyInputError('proxy target must be a loopback endpoint', 403)
  }

  const basePath = target.pathname.endsWith('/') ? target.pathname : `${target.pathname}/`
  let resolved: URL
  try {
    resolved = new URL(requestPath.replace(/^\/+/, ''), `${target.origin}${basePath}`)
  } catch {
    throw new ProxyInputError('invalid proxy request path', 400)
  }
  if (resolved.origin !== target.origin) {
    throw new ProxyInputError('proxy request must stay on the target origin', 403)
  }
  return resolved
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1'
}

async function fetchLoopbackWithRedirects(
  initialUrl: URL,
  initialInit: RequestInit,
): Promise<{ response: Response; finalUrl: URL }> {
  const origin = initialUrl.origin
  let url = initialUrl
  let method = (initialInit.method ?? 'GET').toUpperCase()
  let body = initialInit.body
  const headers = { ...(initialInit.headers as Record<string, string>) }

  for (let redirectCount = 0; ; redirectCount++) {
    headers.host = url.host
    const response = await fetch(url, {
      ...initialInit,
      method,
      headers,
      body,
      redirect: 'manual',
    })
    const location = response.headers.get('location')
    if (!location || !REDIRECT_STATUSES.has(response.status)) {
      return { response, finalUrl: url }
    }
    if (redirectCount >= PROXY_MAX_REDIRECTS) {
      throw new Error(`proxy exceeded ${PROXY_MAX_REDIRECTS} redirects`)
    }

    let next: URL
    try {
      next = new URL(location, url)
    } catch {
      throw new ProxyInputError('invalid proxy redirect location', 403)
    }
    if (
      (next.protocol !== 'http:' && next.protocol !== 'https:')
      || !isLoopbackHostname(next.hostname)
      || next.origin !== origin
    ) {
      throw new ProxyInputError('proxy redirect must stay on the loopback target origin', 403)
    }

    if (
      response.status === 303
      || ((response.status === 301 || response.status === 302) && method === 'POST')
    ) {
      method = 'GET'
      body = undefined
      delete headers['content-length']
      delete headers['content-type']
    }
    url = next
  }
}

async function readBoundedResponseBody(resp: Response): Promise<string> {
  const declaredLength = Number(resp.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > PROXY_MAX_RESPONSE_BYTES) {
    throw new Error(`proxy response exceeds ${PROXY_MAX_RESPONSE_BYTES} byte budget`)
  }
  if (!resp.body) return ''

  const reader = resp.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > PROXY_MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw new Error(`proxy response exceeds ${PROXY_MAX_RESPONSE_BYTES} byte budget`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}
