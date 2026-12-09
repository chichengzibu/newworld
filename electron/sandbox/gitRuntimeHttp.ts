import type {
  GitHttpRequest,
  GitHttpResponse,
  HttpClient,
} from 'isomorphic-git/http/node'

const MAX_REDIRECTS = 5
const MAX_REPLAYABLE_BODY_BYTES = 64 * 1024 * 1024
const MAX_REMOTE_URL_LENGTH = 8_192

function hasControlCharacters(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0) ?? 0
    return code < 0x20 || code === 0x7f
  })
}

export function parsePublicHttpsGitUrl(raw: string): URL {
  if (raw.length > MAX_REMOTE_URL_LENGTH) {
    throw new Error(`remote URL exceeds ${MAX_REMOTE_URL_LENGTH} characters`)
  }
  if (hasControlCharacters(raw)) {
    throw new Error('remote URL contains control characters')
  }
  if (/^[^/@\s]+@[^:\s]+:.+/.test(raw)) {
    throw new Error(
      'only unauthenticated HTTPS remotes are enabled; SSH, HTTP and local transports fail closed',
    )
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('remote URL must be an absolute HTTPS Git URL')
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(
      'only unauthenticated HTTPS remotes are enabled; SSH, HTTP and local transports fail closed',
    )
  }
  if (parsed.username || parsed.password) {
    throw new Error('credentials in remote URLs are rejected')
  }
  if (!parsed.hostname || parsed.pathname === '/' || parsed.pathname === '') {
    throw new Error('remote URL must include a host and repository path')
  }
  return parsed
}

async function collectBody(
  body: GitHttpRequest['body'],
): Promise<Buffer | undefined> {
  if (!body) return undefined
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of body as AsyncIterable<Uint8Array>) {
    const buffer = Buffer.from(chunk)
    total += buffer.length
    if (total > MAX_REPLAYABLE_BODY_BYTES) {
      throw new Error('Git HTTP request body exceeded the 64 MiB replay budget')
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks, total)
}

function normalizedHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  headers.forEach((value, key) => {
    result[key] = value
  })
  return result
}

export function createPublicHttpsGitClient(fetchImpl: typeof fetch = globalThis.fetch): HttpClient {
  return {
    async request(input: GitHttpRequest): Promise<GitHttpResponse> {
      let url = parsePublicHttpsGitUrl(input.url)
      let method = (input.method ?? 'GET').toUpperCase()
      let body = await collectBody(input.body)
      const headers: Record<string, string> = {
        'user-agent': 'new-world-git/1',
        ...Object.fromEntries(
          Object.entries(input.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]),
        ),
      }

      for (let redirects = 0; ; redirects++) {
        const response = await fetchImpl(url.toString(), {
          method,
          headers,
          ...(body ? { body: body as unknown as BodyInit } : {}),
          redirect: 'manual',
          ...(input.signal ? { signal: input.signal } : {}),
        })
        const location = response.headers.get('location')
        if (
          !location ||
          response.status < 300 ||
          response.status >= 400 ||
          (response.status !== 301 &&
            response.status !== 302 &&
            response.status !== 303 &&
            response.status !== 307 &&
            response.status !== 308)
        ) {
          return {
            url: url.toString(),
            method,
            headers: normalizedHeaders(response.headers),
            body: response.body as unknown as AsyncIterableIterator<Uint8Array> | undefined,
            statusCode: response.status,
            statusMessage: response.statusText,
          }
        }

        if (redirects >= MAX_REDIRECTS) throw new Error('too many Git HTTP redirects')
        const next = parsePublicHttpsGitUrl(new URL(location, url).toString())
        if (next.origin !== url.origin) {
          delete headers.authorization
          delete headers.cookie
        }
        if (
          response.status === 303 ||
          (response.status === 301 && method === 'POST') ||
          (response.status === 302 && method === 'POST')
        ) {
          method = 'GET'
          body = undefined
          delete headers['content-length']
          delete headers['content-type']
        }
        url = next
      }
    },
  }
}

export const PUBLIC_HTTPS_GIT_HTTP = createPublicHttpsGitClient()
