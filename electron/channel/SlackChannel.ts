/**
 * New World - Channel / SlackChannel (W8)
 *
 * Slack Web API(真实 fetch 实现)。
 * 发消息: https://slack.com/api/chat.postMessage
 * 健康检查: https://slack.com/api/auth.test
 * 配置: IMConfigStore['im-slack'].botToken(xoxb-...)
 */

import { LogManager } from '../core/LogManager'
import { IMConfigStore } from './IMConfigStore'
import { EventBus } from '../runtime/bridge/EventBus'
import { chunkForChannelLimit, sendChunksSequentially, SLACK_TEXT_CHUNK_LIMIT } from './MessageChunker'
import { normalizeSlackThreadTs } from './ReplyReference'
import { recordSlackThreadParticipation } from './SlackThreadParticipation'
import type {
  Channel,
  ChannelMessage,
  MessageHandler,
  Disposable,
  ChannelHealth,
  ChannelReactionRef,
} from '../contracts/types'

/**
 * 【inc-246】Slack emoji shortcode 映射(openclaw extensions/slack/src/actions.ts SLACK_EMOJI_SHORTNAME_BY_GLYPH 等价)。
 * Slack reactions.add/remove 只收 shortcode 名, 永不收原始 Unicode 字形 —— 映射常见项使反应不被静默丢弃;
 * 未知字形原样透传(无回归)。肤色修饰符剥离后按 shortname::skin-tone-N 组合(openclaw 同)。
 */
const SLACK_EMOJI_SKIN_TONE_MODIFIER_RE = /[\u{1F3FB}-\u{1F3FF}]/u
const SLACK_EMOJI_VARIATION_SELECTOR_RE = /[\uFE0E\uFE0F]/g
const SLACK_EMOJI_SKIN_TONE_BY_MODIFIER = new Map([
  ['🏻', 2],
  ['🏼', 3],
  ['🏽', 4],
  ['🏾', 5],
  ['🏿', 6],
])
const SLACK_EMOJI_SHORTNAME_BY_GLYPH = new Map([
  ['✅', 'white_check_mark'],
  ['❌', 'x'],
  ['👍', 'thumbsup'],
  ['👎', 'thumbsdown'],
  ['🎉', 'tada'],
  ['❤', 'heart'],
  ['😄', 'smile'],
  ['😂', 'joy'],
  ['🚀', 'rocket'],
  ['👀', 'eyes'],
  ['🙏', 'pray'],
  ['🔥', 'fire'],
  ['🞯', '100'],
  ['⚠', 'warning'],
  ['➕', 'heavy_plus_sign'],
  ['➖', 'heavy_minus_sign'],
  ['🤔', 'thinking_face'],
  ['👨‍💻', 'male-technologist'],
  ['👨💻', 'male-technologist'],
  ['👩‍💻', 'female-technologist'],
  ['⚡', 'zap'],
  ['🌐', 'globe_with_meridians'],
  ['😱', 'scream'],
  ['🥱', 'yawning_face'],
  ['😨', 'fearful'],
  ['⏳', 'hourglass_flowing_sand'],
  ['✍', 'writing_hand'],
  ['🗜', 'compression'],
  ['🧠', 'brain'],
  ['🛠', 'hammer_and_wrench'],
  ['💻', 'computer'],
])

/** openclaw normalizeSlackEmojiName 等价: 去冒号/剥肤色修饰/剥变化选择符/字形→shortcode 映射; 空 → 抛错 */
function normalizeSlackEmojiName(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('SlackChannel: reaction 需要非空 emoji')
  const withoutColons = trimmed.replace(/^:+|:+$/g, '')
  const modifier = withoutColons.match(SLACK_EMOJI_SKIN_TONE_MODIFIER_RE)?.[0]
  const glyphKey = withoutColons
    .replace(SLACK_EMOJI_SKIN_TONE_MODIFIER_RE, '')
    .replace(SLACK_EMOJI_VARIATION_SELECTOR_RE, '')
  const shortname = SLACK_EMOJI_SHORTNAME_BY_GLYPH.get(glyphKey)
  const skinTone = modifier ? SLACK_EMOJI_SKIN_TONE_BY_MODIFIER.get(modifier) : undefined
  if (!shortname || !skinTone) return shortname ?? withoutColons
  return shortname + '::skin-tone-' + skinTone
}
export class SlackChannel implements Channel {
  public readonly id: string
  private log = LogManager.getInstance()
  private configStore = IMConfigStore.getInstance()
  private bus = EventBus.getInstance()
  private handlers: MessageHandler[] = []

  constructor(id: string = 'slack-main') {
    this.id = id
  }

  async send(msg: ChannelMessage): Promise<void> {
    const config = this.configStore.get('im-slack')
    if (!config?.enabled) throw new Error('SlackChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('SlackChannel: 缺少 botToken')
    // inc-235: 出站分块发送 —— Slack 官方硬限 40000 字符(超过截断 + message_truncated 警告)/
    // 推荐值 4000 / openclaw SLACK_TEXT_LIMIT = 8000(extensions/slack/src/limits.ts);
    // inc-236: 顺序发送走 sendChunksSequentially —— 中途失败抛 ChunkSendError 携带已发块数/总块数。
    const chunks = chunkForChannelLimit(msg.text ?? '', SLACK_TEXT_CHUNK_LIMIT)
    // 【inc-255】引用回复(openclaw thread-ts.ts 等价): thread_ts = 父消息 ts(Slack 消息 id 即 ts 本身,
    // 接收端已接线 String(event.ts)); trim + /^\d+\.\d+$/ 归一, 非法值诚实丢弃 → 正常发送; 仅挂首块。
    // 偏离如实声明: 父消息已删场景无回落(官方错误码未取证, 失败如实抛错, 留 backlog);
    // replyToMode 'off'|'first'|'thread' 配置面未接(字段本身 opt-in, 取证见 ReplyReference)。
    // 【inc-260】线程锚点优先(openclaw resolveSlackReplyThreadTs threadId ?? replyToId 等价):
    // 入站 threadId(线程根 ts)优先于 replyToMessageId(父消息 ts)—— 线程内回复钉住根 ts, 直发回复钉住父 ts。
    const threadTs = normalizeSlackThreadTs(msg.threadId) ?? normalizeSlackThreadTs(msg.replyToMessageId)
    await sendChunksSequentially(chunks, async (chunk, index) => {
      const res = await fetch('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Authorization: `Bearer ${config.botToken}`,
        },
        body: JSON.stringify({
          channel: msg.to,
          text: chunk,
          ...(index === 0 && threadTs ? { thread_ts: threadTs } : {}),
        }),
      })
      const data = (await res.json()) as { ok?: boolean; error?: string }
      if (!res.ok || !data.ok) {
        throw new Error(`SlackChannel: ${data.error ?? 'HTTP ' + res.status}`)
      }
    })
    // 【inc-260】线程参与记录(openclaw sent-thread-cache.ts recordSlackThreadParticipation 等价):
    // 成功投递且处于线程(thread_ts 可解析)→ 记录参与, 同线程后续消息免 @提及(bot_thread_participant 证据)。
    if (threadTs) recordSlackThreadParticipation(msg.to, threadTs)
    void this.bus.publish('im:channel:send:ok', { channelId: this.id, msgTo: msg.to }, 'SlackChannel')
    this.log.info(`SlackChannel: 消息已发送到 ${msg.to}`)
  }

  /**
   * 消息反应(inc-246): reactions.add / reactions.remove —— openclaw extensions/slack/src/actions.ts 取证等价。
   * Slack 只收 shortcode 名(openclaw SLACK_EMOJI_SHORTNAME_BY_GLYPH 映射, 👀 → eyes);
   * 幂等纪律(openclaw createSlackReactionUpdater 等价): add 遇 already_reacted / remove 遇 no_reaction 视为无操作,
   * 其余 envelope ok:false 与非 2xx 如实抛错(调用方句柄失败纪律); 未配置抛错。
   */
  async reaction(action: 'add' | 'remove', ref: ChannelReactionRef): Promise<void> {
    const config = this.configStore.get('im-slack')
    if (!config?.enabled) throw new Error('SlackChannel: 通道未启用或未配置')
    if (!config.botToken) throw new Error('SlackChannel: 缺少 botToken')
    const name = normalizeSlackEmojiName(ref.emoji)
    const method = action === 'add' ? 'add' : 'remove'
    const res = await fetch('https://slack.com/api/reactions.' + method, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${config.botToken}`,
      },
      body: JSON.stringify({ channel: ref.chatRef, timestamp: ref.messageRef, name }),
    })
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
    if (!res.ok) throw new Error('SlackChannel: HTTP ' + res.status)
    if (!data.ok) {
      // openclaw 幂等纪律: 仅本方法的 unchangedError 视为无操作, 其余如实抛错
      const unchanged = action === 'add' ? 'already_reacted' : 'no_reaction'
      if (data.error === unchanged) return
      throw new Error('SlackChannel: ' + (data.error ?? 'unknown error'))
    }
  }

  onMessage(handler: MessageHandler): Disposable {
    this.handlers.push(handler)
    return { dispose: () => { const i = this.handlers.indexOf(handler); if (i >= 0) this.handlers.splice(i, 1) } }
  }

  __pushIncoming(msg: ChannelMessage): void {
    for (const h of this.handlers) void h(msg)
  }

  async healthCheck(): Promise<ChannelHealth> {
    const config = this.configStore.get('im-slack')
    if (!config?.enabled || !config.botToken) return { healthy: false, error: 'not configured' }
    const start = Date.now()
    try {
      const res = await fetch('https://slack.com/api/auth.test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.botToken}` },
      })
      const data = (await res.json()) as { ok?: boolean; error?: string; url?: string }
      if (!res.ok || !data.ok) return { healthy: false, error: data.error ?? `HTTP ${res.status}` }
      return { healthy: true, latencyMs: Date.now() - start }
    } catch (e) {
      return { healthy: false, error: String(e) }
    }
  }
}
