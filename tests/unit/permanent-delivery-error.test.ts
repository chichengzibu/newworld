/**
 * New World - tests/unit/permanent-delivery-error.test.ts (inc-293)
 *
 * 永久投递错误识别单测(openclaw isPermanentDeliveryError 融合等价)。
 * 覆盖: 十条模式表命中(Telegram 系措辞) / 大小写不敏感 / 瞬态错误不命中 / 空值诚实不猜 /
 * Error 对象取 message / 非字符串非 Error 输入 false。
 */
import { describe, it, expect } from 'vitest'
import {
  PERMANENT_DELIVERY_ERROR_PATTERNS,
  isPermanentDeliveryError,
} from '../../electron/channel/PermanentDeliveryError'

describe('inc-293: isPermanentDeliveryError 永久投递错误判定', () => {
  it('模式表十条(openclaw PERMANENT_ERROR_PATTERNS 融合等价)', () => {
    expect(PERMANENT_DELIVERY_ERROR_PATTERNS).toHaveLength(10)
  })

  it('Telegram 系平台拒绝措辞命中(真实错误文本形态)', () => {
    expect(isPermanentDeliveryError('Telegram sendMessage: API 400 Bad Request: chat not found')).toBe(true)
    expect(isPermanentDeliveryError('Telegram sendMessage: API 403 Forbidden: bot was kicked from the group chat')).toBe(true)
    expect(isPermanentDeliveryError('Telegram sendMessage: API 403 Forbidden: bot was blocked by the user')).toBe(true)
    expect(isPermanentDeliveryError('Telegram sendMessage: API 400 Bad Request: chat_id is empty')).toBe(true)
    expect(isPermanentDeliveryError('Telegram sendMessage: API 400 Bad Request: user not found')).toBe(true)
  })

  it('大小写不敏感(openclaw /i 标志等价)', () => {
    expect(isPermanentDeliveryError('CHAT NOT FOUND')).toBe(true)
    expect(isPermanentDeliveryError('User Alice not in room')).toBe(true)
  })

  it('瞬态/本端错误不命中(诚实不猜)', () => {
    expect(isPermanentDeliveryError('Telegram sendMessage: HTTP 502 Bad Gateway')).toBe(false)
    expect(isPermanentDeliveryError('fetch failed: ECONNRESET')).toBe(false)
    expect(isPermanentDeliveryError('channel im-tg in send cooldown, 30s remaining')).toBe(false)
    expect(isPermanentDeliveryError('')).toBe(false)
  })

  it('Error 对象取 message 判定; 非字符串非 Error 输入 false', () => {
    expect(isPermanentDeliveryError(new Error('Bad Request: chat not found'))).toBe(true)
    expect(isPermanentDeliveryError(undefined)).toBe(false)
    expect(isPermanentDeliveryError(null)).toBe(false)
    expect(isPermanentDeliveryError(42)).toBe(false)
    expect(isPermanentDeliveryError({ message: 'chat not found' })).toBe(false)
  })
})
