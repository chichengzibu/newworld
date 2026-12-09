import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'

export class BoundedHttpBodyError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly errorCode: string,
    message: string,
  ) {
    super(message)
    this.name = 'BoundedHttpBodyError'
  }
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function isJsonMediaType(headers: IncomingHttpHeaders): boolean {
  const raw = firstHeader(headers['content-type'])
  if (!raw) return false
  const mediaType = raw.split(';', 1)[0]?.trim().toLowerCase()
  return mediaType === 'application/json' ||
    (mediaType?.startsWith('application/') === true && mediaType.endsWith('+json'))
}

function payloadTooLarge(maxBytes: number): BoundedHttpBodyError {
  return new BoundedHttpBodyError(
    413,
    'PAYLOAD_TOO_LARGE',
    `request body exceeds ${maxBytes} bytes`,
  )
}

/**
 * Reads exact request bytes with a hard memory bound.
 *
 * The caller can hash or verify the bytes before parsing JSON, which is
 * required for webhook signatures. Rejected bodies are drained to keep one
 * abusive client from wedging the HTTP listener.
 */
/** Content-Length 预检:通过返回 null,否则返回应拒绝的错误。 */
function checkContentLength(
  req: IncomingMessage,
  maxBytes: number,
): BoundedHttpBodyError | null {
  const rawLength = firstHeader(req.headers['content-length'])
  if (rawLength === undefined) return null
  if (!/^\d+$/.test(rawLength)) {
    req.resume()
    return new BoundedHttpBodyError(
      400,
      'INVALID_CONTENT_LENGTH',
      'Content-Length must be a non-negative integer',
    )
  }
  const declared = Number(rawLength)
  if (!Number.isSafeInteger(declared)) {
    req.resume()
    return new BoundedHttpBodyError(
      400,
      'INVALID_CONTENT_LENGTH',
      'Content-Length is outside the safe integer range',
    )
  }
  if (declared > maxBytes) {
    req.resume()
    return payloadTooLarge(maxBytes)
  }
  return null
}

/**
 * 读取不限 content-type 的原始请求体。
 *
 * 供回调体不是 JSON 的厂商使用(如企业微信的 XML 回调)。
 * 边界语义与 readBoundedJsonRawBody 一致:硬内存上限 + 空 body 拒绝。
 */
export function readBoundedRawBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    return Promise.reject(new TypeError('maxBytes must be a positive safe integer'))
  }
  const lengthError = checkContentLength(req, maxBytes)
  if (lengthError) {
    return Promise.reject(lengthError)
  }
  return readChunkedBody(req, maxBytes)
}

export function readBoundedJsonRawBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    return Promise.reject(new TypeError('maxBytes must be a positive safe integer'))
  }
  if (!isJsonMediaType(req.headers)) {
    req.resume()
    return Promise.reject(new BoundedHttpBodyError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'only application/json or application/*+json is accepted',
    ))
  }

  const lengthError = checkContentLength(req, maxBytes)
  if (lengthError) {
    return Promise.reject(lengthError)
  }

  return readChunkedBody(req, maxBytes)
}

function readChunkedBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let received = 0
    let settled = false

    const cleanup = (): void => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('aborted', onAborted)
      req.off('error', onError)
    }

    const fail = (error: Error, drain = false): void => {
      if (settled) return
      settled = true
      cleanup()
      if (drain) req.resume()
      reject(error)
    }

    const onData = (chunk: Buffer | string): void => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      received += buffer.length
      if (received > maxBytes) {
        fail(payloadTooLarge(maxBytes), true)
        return
      }
      chunks.push(buffer)
    }

    const onEnd = (): void => {
      if (settled) return
      settled = true
      cleanup()
      if (received === 0) {
        reject(new BoundedHttpBodyError(400, 'EMPTY_BODY', 'request body is empty'))
        return
      }
      resolve(Buffer.concat(chunks, received))
    }

    const onAborted = (): void => {
      fail(new BoundedHttpBodyError(400, 'REQUEST_ABORTED', 'request was aborted'))
    }

    const onError = (): void => {
      fail(new BoundedHttpBodyError(400, 'REQUEST_BODY_ERROR', 'failed to read request body'))
    }

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('aborted', onAborted)
    req.on('error', onError)
  })
}
