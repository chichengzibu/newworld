import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'

export const DEFAULT_MAX_OPENCLAW_BODY_BYTES = 8 * 1024 * 1024

export class OpenClawHttpBodyError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly errorCode: string,
    message: string,
    public readonly guidance?: string,
  ) {
    super(message)
    this.name = 'OpenClawHttpBodyError'
  }
}

function singleHeader(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function isJsonContentType(headers: IncomingHttpHeaders): boolean {
  const raw = singleHeader(headers['content-type'])
  if (!raw) return false
  const mediaType = raw.split(';', 1)[0]?.trim().toLowerCase()
  if (!mediaType) return false
  return mediaType === 'application/json'
    || (mediaType.startsWith('application/') && mediaType.endsWith('+json'))
}

function parseDeclaredLength(headers: IncomingHttpHeaders): number | null {
  const raw = singleHeader(headers['content-length'])
  if (raw === undefined) return null
  if (!/^\d+$/.test(raw)) {
    throw new OpenClawHttpBodyError(
      400,
      'INVALID_CONTENT_LENGTH',
      'Content-Length 必须是非负整数',
    )
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value)) {
    throw new OpenClawHttpBodyError(
      400,
      'INVALID_CONTENT_LENGTH',
      'Content-Length 超出可解析范围',
    )
  }
  return value
}

function payloadTooLarge(maxBytes: number): OpenClawHttpBodyError {
  return new OpenClawHttpBodyError(
    413,
    'PAYLOAD_TOO_LARGE',
    `请求体超过 ${maxBytes} 字节上限`,
    '请缩小请求内容，或拆分文件写入操作后重试',
  )
}

/**
 * Reads a JSON request body without ever buffering more than maxBytes.
 *
 * The server must send the returned status and close the connection after an
 * error. Draining the request here prevents a rejected upload from wedging the
 * HTTP server while still bounding retained memory.
 */
export function readOpenClawJsonBody(
  req: IncomingMessage,
  maxBytes = DEFAULT_MAX_OPENCLAW_BODY_BYTES,
): Promise<Record<string, unknown>> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    return Promise.reject(new TypeError('maxBytes must be a positive safe integer'))
  }
  if (!isJsonContentType(req.headers)) {
    req.resume()
    return Promise.reject(new OpenClawHttpBodyError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      '仅接受 application/json 请求体',
    ))
  }

  let declaredLength: number | null
  try {
    declaredLength = parseDeclaredLength(req.headers)
  } catch (error) {
    req.resume()
    return Promise.reject(error)
  }
  if (declaredLength !== null && declaredLength > maxBytes) {
    req.resume()
    return Promise.reject(payloadTooLarge(maxBytes))
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let received = 0
    let settled = false

    const cleanup = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('aborted', onAborted)
      req.off('error', onRequestError)
    }

    const fail = (error: Error, drain = false) => {
      if (settled) return
      settled = true
      cleanup()
      if (drain) req.resume()
      reject(error)
    }

    const onData = (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      received += buffer.length
      if (received > maxBytes) {
        fail(payloadTooLarge(maxBytes), true)
        return
      }
      chunks.push(buffer)
    }

    const onEnd = () => {
      if (settled) return
      settled = true
      cleanup()

      if (received === 0) {
        reject(new OpenClawHttpBodyError(
          400,
          'EMPTY_BODY',
          '请求体不能为空',
        ))
        return
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(Buffer.concat(chunks, received).toString('utf-8'))
      } catch {
        reject(new OpenClawHttpBodyError(
          400,
          'INVALID_JSON',
          '请求体不是合法 JSON',
        ))
        return
      }

      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        reject(new OpenClawHttpBodyError(
          400,
          'INVALID_JSON_OBJECT',
          '请求体必须是 JSON 对象',
        ))
        return
      }

      resolve(parsed as Record<string, unknown>)
    }

    const onAborted = () => {
      fail(new OpenClawHttpBodyError(
        400,
        'REQUEST_ABORTED',
        '请求体读取被中止',
      ))
    }

    const onRequestError = () => {
      fail(new OpenClawHttpBodyError(
        400,
        'REQUEST_BODY_ERROR',
        '读取请求体失败',
      ))
    }

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('aborted', onAborted)
    req.on('error', onRequestError)
  })
}
