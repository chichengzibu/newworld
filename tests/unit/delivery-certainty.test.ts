import { describe, it, expect, vi } from 'vitest'

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

/**
 * inc-241: 投递确定性分类器 —— 只输出传输层可证明的语义(HTTP 状态族/连接建立与否/
 * 本端分块部分投递事实/本端发送前置失败); 平台业务错误如实 unknown。
 * 取证纪律: 平台码级证据页全部不可达或空壳(存档 .tmp-build-logs/inc241-research-raw1/2.json) —— 不猜。
 */
import { classifyDeliveryCertainty, isDeliveryCertainty } from '../../electron/channel/DeliveryCertainty'
import { ChunkSendError } from '../../electron/channel/MessageChunker'

describe('inc-241: classifyDeliveryCertainty 传输层语义', () => {
  it('ChunkSendError 部分块已投递 → possibly-delivered(chunk-partial)', () => {
    const v = classifyDeliveryCertainty(new ChunkSendError('partial fail', 1, 2))
    expect(v.certainty).toBe('possibly-delivered')
    expect(v.basis).toBe('chunk-partial')
  })

  it('ChunkSendError 0 块已发 → 按底层错误文本分类(HTTP 401 → 确定未投递)', () => {
    const v = classifyDeliveryCertainty(new ChunkSendError('SlackChannel: HTTP 401 x', 0, 2))
    expect(v.certainty).toBe('definitely-not-delivered')
    expect(v.basis).toBe('http-4xx-rejected')
  })

  it('HTTP 4xx(除 408) → definitely-not-delivered(http-4xx-rejected)', () => {
    for (const s of [400, 401, 403, 404, 413, 422, 429]) {
      const v = classifyDeliveryCertainty(new Error('XChannel: HTTP ' + s + ' rejected'))
      expect(v.certainty, 'status ' + s).toBe('definitely-not-delivered')
      expect(v.basis).toBe('http-4xx-rejected')
    }
  })

  it('HTTP 408 → unknown(http-408-ambiguous, 保守)', () => {
    const v = classifyDeliveryCertainty(new Error('XChannel: HTTP 408 request timeout'))
    expect(v.certainty).toBe('unknown')
    expect(v.basis).toBe('http-408-ambiguous')
  })

  it('HTTP 5xx → possibly-delivered(http-5xx-ambiguous, 保守)', () => {
    for (const s of [500, 502, 503]) {
      const v = classifyDeliveryCertainty(new Error('XChannel: HTTP ' + s + ' server error'))
      expect(v.certainty, 'status ' + s).toBe('possibly-delivered')
      expect(v.basis).toBe('http-5xx-ambiguous')
    }
  })

  it('连接从未建立(ECONNREFUSED/ENOTFOUND/EAI_AGAIN) → definitely-not-delivered', () => {
    for (const s of ['ECONNREFUSED 127.0.0.1:443', 'ENOTFOUND qyapi.weixin.qq.com', 'EAI_AGAIN']) {
      const v = classifyDeliveryCertainty(new Error('fetch failed: ' + s))
      expect(v.certainty, s).toBe('definitely-not-delivered')
      expect(v.basis).toBe('connect-never-established')
    }
  })

  it('歧义网络失败(ECONNRESET/ETIMEDOUT/timed out/fetch failed/socket hang up) → unknown', () => {
    for (const s of ['read ECONNRESET', 'connect ETIMEDOUT 1.2.3.4:443', 'The operation was timed out', 'TypeError: fetch failed', 'socket hang up']) {
      const v = classifyDeliveryCertainty(new Error(s))
      expect(v.certainty, s).toBe('unknown')
      expect(v.basis).toBe('ambiguous-network-failure')
    }
  })

  it('本端发送前置失败(未启用/缺少配置/token 获取失败) → definitely-not-delivered', () => {
    for (const s of ['QQChannel: 通道未启用或未配置', 'WhatsAppChannel: 缺少 botToken 与 appId(phone number id)', 'WechatWorkChannel: accessToken 获取失败', 'DingTalkChannel: access_token 获取失败']) {
      const v = classifyDeliveryCertainty(new Error(s))
      expect(v.certainty, s).toBe('definitely-not-delivered')
      expect(v.basis).toBe('preflight-failure')
    }
  })

  it('平台业务错误(无码级证据) → unknown(no-code-level-evidence, 不猜)', () => {
    for (const s of ['WeChatChannel: invalid credential', 'WechatWorkChannel: errcode 45009 api freq out of limit', 'SlackChannel: channel_not_found', 'WhatsAppChannel: (#100) Param user phone number does not exist']) {
      const v = classifyDeliveryCertainty(new Error(s))
      expect(v.certainty, s).toBe('unknown')
      expect(v.basis).toBe('no-code-level-evidence')
    }
  })

  it('undefined/非 Error 抛出物 → 文本路径兜底', () => {
    expect(classifyDeliveryCertainty(undefined).certainty).toBe('unknown')
    expect(classifyDeliveryCertainty('HTTP 503').certainty).toBe('possibly-delivered')
    expect(classifyDeliveryCertainty({ code: 'X' }).certainty).toBe('unknown')
  })
})

describe('inc-241: isDeliveryCertainty 边界校验(磁盘不可信输入)', () => {
  it('三态合法; 其他值非法', () => {
    expect(isDeliveryCertainty('definitely-not-delivered')).toBe(true)
    expect(isDeliveryCertainty('possibly-delivered')).toBe(true)
    expect(isDeliveryCertainty('unknown')).toBe(true)
    expect(isDeliveryCertainty('maybe')).toBe(false)
    expect(isDeliveryCertainty(undefined)).toBe(false)
    expect(isDeliveryCertainty(42)).toBe(false)
  })
})
