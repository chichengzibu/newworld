import { createHmac, timingSafeEqual } from 'node:crypto'
import type { ChannelKind } from './ChannelTypes'

export const WEBHOOK_KEY_HEADER = 'x-newworld-key-id'
export const WEBHOOK_TIMESTAMP_HEADER = 'x-newworld-timestamp'
export const WEBHOOK_NONCE_HEADER = 'x-newworld-nonce'
export const WEBHOOK_SIGNATURE_HEADER = 'x-newworld-signature'
export const WEBHOOK_DEFAULT_CLOCK_SKEW_MS = 5 * 60_000
export const WEBHOOK_DEFAULT_REPLAY_WINDOW_MS = 15 * 60_000
export const WEBHOOK_DEFAULT_MAX_BODY_BYTES = 1024 * 1024

export interface IMWebhookSigningKey {
  id: string
  secret: string
  createdAt: number
  notAfter?: number
  revokedAt?: number
}

export interface IMWebhookChannelSecurity {
  kind: ChannelKind
  enabled: boolean
  keys: IMWebhookSigningKey[]
}

export type IMWebhookVerifyReason =
  | 'channel-disabled'
  | 'missing-credentials'
  | 'invalid-key'
  | 'revoked-key'
  | 'expired-key'
  | 'invalid-timestamp'
  | 'stale-timestamp'
  | 'invalid-nonce'
  | 'invalid-signature'

export interface IMWebhookVerifyInput {
  channel: IMWebhookChannelSecurity | undefined
  headers: Record<string, string | string[] | undefined>
  rawBody: Buffer
  now?: number
  clockSkewMs?: number
}

export type IMWebhookVerifyResult =
  | {
      ok: true
      keyId: string
      timestamp: number
      nonce: string
    }
  | {
      ok: false
      reason: IMWebhookVerifyReason
    }

function oneHeader(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? ''
}

function safeStringEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

export function computeIMWebhookSignature(
  secret: string,
  timestamp: string,
  nonce: string,
  rawBody: Buffer,
): string {
  const hmac = createHmac('sha256', secret)
  hmac.update(`${timestamp}\n${nonce}\n`)
  hmac.update(rawBody)
  return hmac.digest('hex')
}

export function verifyIMWebhookRequest(
  input: IMWebhookVerifyInput,
): IMWebhookVerifyResult {
  if (!input.channel?.enabled) {
    return { ok: false, reason: 'channel-disabled' }
  }
  if (input.channel.keys.length === 0) {
    return { ok: false, reason: 'missing-credentials' }
  }

  const keyId = oneHeader(input.headers[WEBHOOK_KEY_HEADER])
  const timestampRaw = oneHeader(input.headers[WEBHOOK_TIMESTAMP_HEADER])
  const nonce = oneHeader(input.headers[WEBHOOK_NONCE_HEADER])
  const signatureRaw = oneHeader(input.headers[WEBHOOK_SIGNATURE_HEADER])
  if (!keyId || !timestampRaw || !signatureRaw) {
    return { ok: false, reason: 'missing-credentials' }
  }
  if (!/^\d{13}$/.test(timestampRaw)) {
    return { ok: false, reason: 'invalid-timestamp' }
  }
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
    return { ok: false, reason: 'invalid-nonce' }
  }

  const timestamp = Number(timestampRaw)
  if (!Number.isSafeInteger(timestamp)) {
    return { ok: false, reason: 'invalid-timestamp' }
  }
  const now = input.now ?? Date.now()
  const clockSkewMs = Math.max(1_000, input.clockSkewMs ?? WEBHOOK_DEFAULT_CLOCK_SKEW_MS)
  if (Math.abs(now - timestamp) > clockSkewMs) {
    return { ok: false, reason: 'stale-timestamp' }
  }

  const key = input.channel.keys.find((candidate) => candidate.id === keyId)
  if (!key) return { ok: false, reason: 'invalid-key' }
  if (key.revokedAt !== undefined) {
    return { ok: false, reason: 'revoked-key' }
  }
  if (key.notAfter !== undefined && key.notAfter <= now) {
    return { ok: false, reason: 'expired-key' }
  }
  if (!key.secret) return { ok: false, reason: 'missing-credentials' }

  const expected = `v1=${computeIMWebhookSignature(key.secret, timestampRaw, nonce, input.rawBody)}`
  if (!signatureRaw.startsWith('v1=') || !safeStringEqual(signatureRaw, expected)) {
    return { ok: false, reason: 'invalid-signature' }
  }

  return { ok: true, keyId, timestamp, nonce }
}

export function isWebhookTimestampValid(
  timestamp: number,
  now = Date.now(),
  clockSkewMs = WEBHOOK_DEFAULT_CLOCK_SKEW_MS,
): boolean {
  return Number.isSafeInteger(timestamp) &&
    Math.abs(now - timestamp) <= Math.max(1_000, clockSkewMs)
}

export function webhookKeyState(
  key: IMWebhookSigningKey,
  now = Date.now(),
): 'active' | 'grace' | 'revoked' | 'expired' {
  if (key.revokedAt !== undefined && key.revokedAt <= now) return 'revoked'
  if (key.notAfter !== undefined && key.notAfter <= now) return 'expired'
  if (key.notAfter !== undefined) return 'grace'
  return 'active'
}
