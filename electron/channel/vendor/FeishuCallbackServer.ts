/**
 * New World - Channel / vendor / FeishuCallbackServer (inc-28)
 *
 * 飞书事件订阅回调端点:URL 验证(POST 挑战)+ 事件接收(POST 事件)。
 * crypto 内核为 FeishuCallbackCrypto(官方文档示例 KAT 逐字节验证)。
 *
 * 【inc-251】飞书/Lark 族双实例: 本类同时服务 Lark 域(open.larksuite.com) ——
 * openclaw 单一 feishu 扩展双域证据(client.ts resolveSdkDomain: domain 'lark' →
 * Lark.Domain.Lark, 官方 @larksuiteoapi/node-sdk 同服两域): Lark 与飞书事件 schema/
 * 验签/加密机制同构, 仅 API 域不同。bootstrap 为 im-lark 实例化第二个实例,
 * getConfig 显式注入 im-lark 配置源(每请求活读); wire 路径沿用族约定
 * /feishu/callback(独立端口, 状态面板如实展示各自地址)。
 *
 * 协议(官方文档《步骤三:接收事件》《将事件发送至开发者服务器》):
 *   POST body={"encrypt":"<base64>"}(配置 Encrypt Key 时,带签名请求头)
 *     → X-Lark-Signature 验签(sha256(timestamp+nonce+encryptKey+原始 body),
 *       请求头 X-Lark-Request-Timestamp / X-Lark-Request-Nonce)
 *     → AES-256-CBC 解密 → URL 验证则 1 秒内明文 {"challenge"} 应答(两种模式均明文);
 *       事件则幂等去重 → 文本消息映射 → 注入标准入站管线 → 200 应答。
 *   POST 明文 body(明文模式,未配置 Encrypt Key):
 *     {"challenge","token","type":"url_verification"} → token 校验 → 明文 challenge 应答;
 *     事件体(v1.0 顶层 token / v2.0 header.token)→ token 校验 → 注入 → 200 应答。
 *
 * 校验矩阵(失败关闭):
 *   · 配置 encryptKey → 加密体必须验签通过;明文体拒绝(ENCRYPT_KEY 缺失时反之);
 *   · 配置 verificationToken → 明文体 token 必须一致;加密模式解密后 payload 的 token
 *     在配置时同样校验(未配置时签名已保证来源,跳过);
 *   · 两者均未配置 → 端点不启动(resolveFeishuCallbackConfig 返回 undefined)。
 *
 * 管线:pushMessage 由 bootstrap 接到已注册 FeishuChannel 的 __pushIncoming,
 * 之后经 ChannelRouter → IMMessageRouter(IMInboundGuard 限流/重放 +
 * IMPermissionManager 默认拒绝 + IMSecurityManager)→ im:channel:incoming → InboundBridge。
 * 与企业微信回调端点同一注入点、同一安全管线。
 *
 * 边界(诚实声明):
 *   - v1 只映射 im.message.receive_v1 文本消息 + 【inc-310】im.message.reaction.created/deleted_v1 入站反应事件;
 *     其它消息类型与其它事件 200 应答不注入。
 *   - 幂等去重为内存 10 分钟窗口(uuid / header.event_id);跨重启重复由下游
 *     IMInboundGuard 重放窗口兜底。无事件 id 的推送不去重(照常处理)。
 *   - 飞书没有加密被动回复:事件在 3 秒内应答 200,LLM 回复走异步主动出站路径。
 *   - 无独立 HTTP 层限流:验签/token 失败关闭 + 有界 body +
 *     下游 IMInboundGuard 令牌桶 / 重放去重兜底。
 *   - 纯 HTTP 监听;生产暴露应经反向代理 / 隧道做 TLS(默认回环)。
 */

import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import { LogManager } from '../../core/LogManager'
import {
  BoundedHttpBodyError,
  readBoundedRawBody,
} from '../../core/BoundedHttpBody'
import type { ChannelMessage, ChannelInboundReactionEvent, InboundMediaInfo } from '../../contracts/types'
import { IMConfigStore, type IMConfig } from '../IMConfigStore'
import { normalizeCallbackPort } from './CallbackPort'
import { normalizeProviderTimestamp } from '../InboundEnvelope'
import { resolveFeishuConversationType } from '../FeishuLiveness'
import { isFeishuBroadcastMention, normalizeFeishuMentionText } from '../FeishuMention'
import { parseFeishuPostContent } from '../FeishuPostContent'
import { resolveFeishuMediaKeyFacts } from '../FeishuMedia'
import {
  decryptFeishuEvent,
  verifyFeishuSignature,
  type FeishuDecryptFailureReason,
} from './FeishuCallbackCrypto'

export const FEISHU_CALLBACK_PATH = '/feishu/callback'

const DEFAULT_MAX_BODY_BYTES = 256 * 1024
const MAX_TEXT_LENGTH = 64 * 1024
/** 【inc-321】直连媒体消息类型(openclaw resolveFeishuMediaList mediaTypes 除 post 等价)—— 媒体事实映射, 无 text */
const DIRECT_MEDIA_MESSAGE_TYPES: ReadonlySet<string> = new Set(['image', 'file', 'audio', 'video', 'media'])
const EVENT_DEDUP_TTL_MS = 10 * 60 * 1000

export interface FeishuCallbackConfig {
  /** 飞书开放平台「事件与回调 > 加密策略」Encrypt Key(可选;明文模式仅需 Verification Token) */
  encryptKey?: string
  /** 飞书开放平台「事件与回调」Verification Token(未配置 Encrypt Key 时必填) */
  verificationToken?: string
}

export interface FeishuCallbackServerOptions {
  /** 配置源;默认读 IMConfigStore('im-feishu'),未启用或凭证不全返回 undefined */
  getConfig?: () => FeishuCallbackConfig | undefined
  /** 入站注入点;一般为已注册 FeishuChannel 的 __pushIncoming */
  pushMessage?: (message: ChannelMessage) => void | Promise<void>
  /** 【inc-310】入站反应事件注入点;一般为已注册 FeishuChannel 的 __pushReactionEvent;缺位 = 无事件路径(200 应答不注入) */
  pushReactionEvent?: (ev: ChannelInboundReactionEvent) => void
  /**
   * 【inc-314】bot open_id 身份提供者;一般为已注册 FeishuChannel 的 botOpenId()(inc-313 身份面)。
   * 已知 → wasMentioned 精确核对(mentions 含 bot open_id 或广播提及);
   * 缺位/未解析 → 存在性启发回落(inc-249 原语义, 不倒退不编造)。
   */
  getBotOpenId?: () => string | undefined
  /**
   * 【inc-322】入站媒体异步下载钩子 —— pushMessage 成功后 fire-and-forget(不阻塞 3 秒
   * 应答纪律); 钩子内部下载完成后就地更新 message.media(台账同引用, 消息查看器可见)。
   * 缺位 = 仅键事实入站(inc-321 语义)。
   */
  resolveMedia?: (args: { message: ChannelMessage; media: InboundMediaInfo[] }) => Promise<void> | void
  host?: string
  port?: number
  maxBodyBytes?: number
}

export interface FeishuCallbackServerStatus {
  running: boolean
  host: string
  port: number
  /** 端口来源 —— configured = 固定监听,ephemeral = 每次启动由 OS 自动分配(inc-26 同口径) */
  portSource: 'configured' | 'ephemeral'
  path: string
  accepted: number
  rejected: number
  lastError?: string
  lastAcceptedAt?: number
}

/**
 * 从 IMConfig 提取回调端点所需的最小配置集;
 * enabled 且 Verification Token / Encrypt Key 至少其一非空时返回,否则 undefined(失败关闭)。
 * callbackToken 复用为飞书 Verification Token(配置按 channelKind 隔离,与企微互不影响)。
 */
export function resolveFeishuCallbackConfig(
  config: IMConfig | undefined,
): FeishuCallbackConfig | undefined {
  if (!config?.enabled) return undefined
  const verificationToken = (config.callbackToken ?? '').trim()
  const encryptKey = (config.callbackEncryptKey ?? '').trim()
  if (!verificationToken && !encryptKey) return undefined
  const resolved: FeishuCallbackConfig = {}
  if (verificationToken) resolved.verificationToken = verificationToken
  if (encryptKey) resolved.encryptKey = encryptKey
  return resolved
}

function defaultGetConfig(): FeishuCallbackConfig | undefined {
  return resolveFeishuCallbackConfig(
    IMConfigStore.getInstance().get('im-feishu'),
  )
}
type FeishuPayload = Record<string, unknown>

function asPlainRecord(value: unknown): FeishuPayload | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as FeishuPayload)
    : undefined
}

function headerString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? ''
  return value ?? ''
}

/** v2.0 header.event_id 优先,其次 v1.0 uuid;均无返回 undefined(不去重)。 */
function extractEventId(payload: FeishuPayload): string | undefined {
  const headerEventId = asPlainRecord(payload.header)?.event_id
  if (typeof headerEventId === 'string' && headerEventId.length > 0) return headerEventId
  const uuid = payload.uuid
  if (typeof uuid === 'string' && uuid.length > 0) return uuid
  return undefined
}

/** v1.0 顶层 token / v2.0 header.token;均无返回 undefined。 */
function extractToken(payload: FeishuPayload): string | undefined {
  const token = payload.token
  if (typeof token === 'string') return token
  const headerToken = asPlainRecord(payload.header)?.token
  if (typeof headerToken === 'string') return headerToken
  return undefined
}

// 【inc-318】isFeishuBroadcastMention 移入共享模块 FeishuMention(openclaw mention.ts 融合等价, 单一来源)。

/**
 * 【inc-314】wasMentioned 判定(openclaw mention.ts bot open_id 校验等价):
 * 身份已知 → 精确核对(mentions 含 bot open_id 或广播提及);
 * 身份未知 → 存在性启发(inc-249 原语义 —— bot open_id 未解析前不倒退不编造)。
 */
function resolveFeishuWasMentioned(mentions: unknown, botOpenId: string | undefined): boolean {
  if (!Array.isArray(mentions)) return false
  if (!botOpenId) return mentions.length > 0
  return mentions.some((item) => {
    const m = asPlainRecord(item)
    if (!m) return false
    if (isFeishuBroadcastMention(m)) return true
    const id = asPlainRecord(m.id)
    return typeof id?.open_id === 'string' && id.open_id.trim() === botOpenId
  })
}

type FeishuEventParseResult =
  | { kind: 'text'; message: ChannelMessage }
  | { kind: 'media'; message: ChannelMessage }
  | { kind: 'reaction'; event: ChannelInboundReactionEvent }
  | { kind: 'ignored' }
  | { kind: 'malformed' }

/**
 * 事件 payload → ChannelMessage(【inc-320】text + post 富文本映射; 【inc-321】直连媒体类型
 * image/file/audio/video/media 媒体事实映射 —— openclaw resolveFeishuMediaList 等价, 无 text 诚实缺位;
 * 其余类型诚实不覆盖)。
 * to = 回复目标(【inc-250】): 群会话 = chat_id(oc_, 回复落群 —— openclaw bot.ts
 * feishuTo = isGroup ? chat:chatId : user:openId 等价); 单聊 = 发送者 open_id(既有约定不变;
 * 飞书发送接口按目标前缀推断 receive_id_type, 两者必须一致 —— FeishuLiveness.resolveFeishuReceiveIdType)。
 * 【inc-249】另输出活性事实: providerMessageId / conversationType / canDetectMention / wasMentioned
 * (v1 schema 无 chat_type → 收口 direct + canDetectMention false, 如实声明)。
 */
function parseFeishuEventPayload(payload: FeishuPayload, botOpenId?: string): FeishuEventParseResult {
  const event = asPlainRecord(payload.event)
  if (!event) return { kind: 'ignored' }
  const message = asPlainRecord(event.message)
  // 【inc-310】无 message 体 → 尝试反应事件解析(非反应事件仍 ignored)
  if (!message) return parseFeishuReactionEvent(payload, event)
  const messageType = message.message_type
  // 【inc-320】text + post 双类型映射(openclaw parsePostContent 融合等价);
  // 【inc-321】直连媒体类型(image/file/audio/video/media)媒体事实映射; 其余类型诚实不覆盖
  const isDirectMedia = typeof messageType === 'string' && DIRECT_MEDIA_MESSAGE_TYPES.has(messageType)
  if (messageType !== 'text' && messageType !== 'post' && !isDirectMedia) return { kind: 'ignored' }
  const content = message.content
  if (typeof content !== 'string' || content.length === 0 || content.length > MAX_TEXT_LENGTH) {
    return { kind: 'malformed' }
  }
  let text: unknown
  if (messageType === 'text') {
    try {
      text = asPlainRecord(JSON.parse(content))?.text
    } catch {
      return { kind: 'malformed' }
    }
  } else if (messageType === 'post') {
    // 【inc-320】post 富文本渲染(title + 段落 + 行内元素); 解析失败/空 → 回落字面量(openclaw 等价)
    text = parseFeishuPostContent(content).text
  }
  // 【inc-321】直连媒体类型无 text —— 媒体事实即本体(text 诚实缺位, 不编造)
  if (!isDirectMedia && (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT_LENGTH)) {
    return { kind: 'malformed' }
  }
  const senderId = asPlainRecord(asPlainRecord(event.sender)?.sender_id)
  const openId = senderId?.open_id
  if (typeof openId !== 'string' || openId.length === 0) return { kind: 'malformed' }
  // 【inc-231】provider 原生时间: v2 header.create_time(毫秒字符串) / v1 顶层 ts(秒级字符串);
  // 非法 → undefined, 路由收口盖印到达时刻
  const header = asPlainRecord(payload.header)
  // 【inc-249】活性事实(openclaw extensions/feishu bot.ts / monitor.message-handler.ts mention 纪律等价):
  // providerMessageId = reaction/typing 消息级参照(缺位 → ack 不具备资格, 如实);
  // conversationType/canDetectMention = chat_type 归一(inc-253, openclaw chat-type.ts 等价 —— topic_group 亦为群;
  // v1 schema 无 chat_type → direct + false);
  // wasMentioned(【inc-314】openclaw mention.ts bot open_id 校验等价):
  // 身份已知(getBotOpenId 注入) → 精确核对: mentions 含 bot open_id 或广播提及
  // (@all —— ack 语义包含机器人; openclaw 将 @all 排除出渲染校验提及, 此处沿 inc-249 ack 口径);
  // 身份未知 → 存在性启发(inc-249 原语义 —— bot open_id 未解析前不倒退不编造;
  // 飞书群消息默认仅在 @ 机器人时推送, 存在性 ≈ 机器人被提及)。
  const messageId = typeof message.message_id === 'string' && message.message_id.length > 0 ? message.message_id : undefined
  const chatId = typeof message.chat_id === 'string' && message.chat_id.length > 0 ? message.chat_id : undefined
  const chatType = message.chat_type
  const mentions = Array.isArray(message.mentions) ? message.mentions : undefined
  // 【inc-253】chat_type 归一(openclaw chat-type.ts normalizeFeishuChatType 等价): topic_group 亦为群 ——
  // 误判 direct 会令话题群消息丢失群语义(回复目标/ack 门控/mention 检测全错)。
  const conversationType = resolveFeishuConversationType(chatType)
  // 【inc-256】线程锚点(openclaw monitor.message-handler.ts 等价: root_id?.trim() || thread_id?.trim()):
  // 话题/线程事件携带 root_id 或 thread_id —— root_id 优先(openclaw 优先序), 仅收非空字符串;
  // 缺位 → undefined(非话题消息诚实缺位, 出站线程纪律不触发);
  // 【inc-257】root_id 另独立捕获 rootMessageId(openclaw reply-dispatcher.ts rootId 等价 —— 话题根锚点,
  // 区别于 thread_id 兜底; 直发话题钉住与线程回复撤回话题锚定回落的数据源)。
  const rootIdRaw = typeof message.root_id === 'string' ? message.root_id.trim() : ''
  const threadIdRaw = typeof message.thread_id === 'string' ? message.thread_id.trim() : ''
  const threadAnchor = rootIdRaw || threadIdRaw || undefined
  // 【inc-321】媒体事实(openclaw resolveFeishuMediaList 等价, 键接线面; 下载侧
  // resolveFeishuMediaFacts 待媒体持久化目录 + 理解 runner —— inc-322 挂账)。
  // post → 内嵌附件(img/media/顶层 files); 直连媒体类型 → 消息级资源键。
  const mediaFacts =
    isDirectMedia || messageType === 'post'
      ? resolveFeishuMediaKeyFacts(messageType as string, content)
      : []
  return {
    kind: isDirectMedia ? 'media' : 'text',
    message: {
      // 【inc-250】群会话回复目标 = chat_id(回复落群, 非 DM 式发给发送者);
      // 单聊 → 发送者 open_id(既有约定不变); 群但 chat_id 缺失 → 回落 openId(防御,
      // 飞书事件恒携带 chat_id)。
      to: conversationType === 'group' && chatId ? chatId : openId,
      from: openId,
      // 【inc-318】提及渲染归一(openclaw normalizeFeishuMentionSource 融合等价):
      // 入站文本 @_user_N 占位键 → <at user_id="open_id">name</at>(id 缺位回落 @name),
      // 模型侧获得可读提及文本; mentions 缺位/无键命中 → 原样返回(inc-318 纪律)。
      // 【inc-321】直连媒体类型无 text —— 字段诚实缺位(不编造)。
      ...(typeof text === 'string' ? { text: normalizeFeishuMentionText(text, mentions) } : {}),
      ...(mediaFacts.length > 0 ? { media: mediaFacts } : {}),
      receivedAt: normalizeProviderTimestamp(header?.create_time ?? payload.ts),
      ...(messageId ? { providerMessageId: messageId } : {}),
      ...(threadAnchor ? { threadId: threadAnchor } : {}),
      ...(rootIdRaw ? { rootMessageId: rootIdRaw } : {}),
      conversationType,
      canDetectMention: conversationType === 'group',
      wasMentioned: resolveFeishuWasMentioned(mentions, botOpenId),
    },
  }
}

/**
 * 【inc-310】反应事件(im.message.reaction.created_v1 / deleted_v1) → ChannelInboundReactionEvent。
 * openclaw monitor.account.ts resolveReactionSyntheticEvent 融合等价(审计语义):
 *   · 方向双形态判定(【inc-312】取证补全): 2.0 形态 header.event_type /
 *     1.0 形态顶层 type 'event_callback' + event.type(corsair lark/webhooks
 *     eventTypeOf —— larksuite/node-sdk 语义等价); 双缺位 → 方向不可判定 → ignored 不编造;
 *   · 跳过 operator_type app(应用自反应)与 emoji_type Typing(飞书打字伪表情惯例, openclaw 同);
 *   · emoji 键 = emoji_type 枚举名原样(与 inc-299 读取面飞书原生形态同构);
 *   · operatorId = user_id.open_id || user_id.user_id(双缺位畸形跳过);
 *   · chat_id/message_id 缺位跳过(参照缺位无法给出契约 chatRef)。
 *     【inc-312】取证: 官方反应事件 schema 不含 chat_id/chat_type(corsair zod schema +
 *     larksuite/openclaw-lark 显式注释 + openclaw chat_id 可选类型三源一致) ——
 *     openclaw 以 getMessageFeishu 拉消息回落 chatId; 我们审计语义不做额外 API 调用(挂账),
 *     事件携带 chat_id 时照常消费;
 *   · action_time【inc-312】单位取证达成: 官方 schema 'Timestamp ... in ms' 毫秒字符串 ——
 *     纯数字串消费为 atMs, 其余缺位不编造。
 */
function parseFeishuReactionEvent(payload: FeishuPayload, event: FeishuPayload): FeishuEventParseResult {
  const header = asPlainRecord(payload.header)
  // 【inc-312】方向判定双形态: 2.0 = header.event_type; 1.0 = 顶层 type 'event_callback' + event.type;
  // 双缺位 → 方向不可判定 → ignored 不编造。
  const headerType = typeof header?.event_type === 'string' ? header.event_type : ''
  const callbackType =
    payload.type === 'event_callback' && typeof event.type === 'string' ? event.type : ''
  const eventType = headerType || callbackType
  const isCreated = eventType === 'im.message.reaction.created_v1'
  const isDeleted = eventType === 'im.message.reaction.deleted_v1'
  if (!isCreated && !isDeleted) return { kind: 'ignored' }
  const messageId = typeof event.message_id === 'string' ? event.message_id.trim() : ''
  const chatId = typeof event.chat_id === 'string' ? event.chat_id.trim() : ''
  if (!messageId || !chatId) return { kind: 'ignored' }
  if (event.operator_type === 'app') return { kind: 'ignored' }
  const emojiType = asPlainRecord(event.reaction_type)?.emoji_type
  if (typeof emojiType !== 'string' || emojiType.length === 0 || emojiType.length > MAX_TEXT_LENGTH) return { kind: 'ignored' }
  if (emojiType === 'Typing') return { kind: 'ignored' }
  const userIdRec = asPlainRecord(event.user_id)
  const openId = typeof userIdRec?.open_id === 'string' ? userIdRec.open_id.trim() : ''
  const plainUserId = typeof userIdRec?.user_id === 'string' ? userIdRec.user_id.trim() : ''
  const operatorId = openId || plainUserId
  if (!operatorId) return { kind: 'ignored' }
  // 【inc-312】action_time 毫秒字符串(官方 schema 'in ms' 取证): 纯数字串 → atMs, 其余缺位不编造
  const rawAtMs = typeof event.action_time === 'string' ? event.action_time.trim() : ''
  const atMs = /^\d+$/.test(rawAtMs) ? Number(rawAtMs) : Number.NaN
  return {
    kind: 'reaction',
    event: {
      chatRef: chatId,
      messageRef: messageId,
      operatorId,
      added: isCreated ? [emojiType] : [],
      removed: isDeleted ? [emojiType] : [],
      ...(Number.isFinite(atMs) ? { atMs } : {}),
    },
  }
}

function decryptFailureStatus(reason: FeishuDecryptFailureReason): number {
  // invalid-key = 服务端密钥配置异常(500);其余为请求体问题(400)。
  if (reason === 'invalid-key') return 500
  return 400
}
export class FeishuCallbackServer {
  private readonly getConfig: NonNullable<FeishuCallbackServerOptions['getConfig']>
  private readonly pushMessage?: FeishuCallbackServerOptions['pushMessage']
  private readonly pushReactionEvent?: FeishuCallbackServerOptions['pushReactionEvent']
  private readonly getBotOpenId?: FeishuCallbackServerOptions['getBotOpenId']
  private readonly resolveMedia?: FeishuCallbackServerOptions['resolveMedia']
  private readonly host: string
  private readonly port: number
  private readonly maxBodyBytes: number
  private readonly log = LogManager.getInstance()
  private server: Server | null = null
  private accepted = 0
  private rejected = 0
  private lastError: string | undefined
  private lastAcceptedAt: number | undefined
  /** 事件幂等去重:事件 id → 过期时间戳(内存 10 分钟窗口)。 */
  private readonly seenEventIds = new Map<string, number>()

  constructor(options: FeishuCallbackServerOptions = {}) {
    this.getConfig = options.getConfig ?? defaultGetConfig
    this.pushMessage = options.pushMessage
    this.pushReactionEvent = options.pushReactionEvent
    this.getBotOpenId = options.getBotOpenId
    this.resolveMedia = options.resolveMedia
    this.host = options.host ?? '127.0.0.1'
    this.port = normalizeCallbackPort(options.port)
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  }

  async start(): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.server) return { ok: true }
    const server = createServer((req, res) => {
      void this.handleRequest(req, res)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => reject(error)
        server.once('error', onError)
        server.listen(this.port, this.host, () => {
          server.off('error', onError)
          resolve()
        })
      })
    } catch (error) {
      server.close()
      this.log.warn('[FeishuCallbackServer] start failed', error)
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    this.server = server
    this.log.info(
      `[FeishuCallbackServer] listening on http://${this.host}:${this.boundPort()}${FEISHU_CALLBACK_PATH}`,
    )
    return { ok: true }
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      // Node >= 18.2:强制断开 keep-alive 连接,避免 stop 挂在空闲连接上。
      server.closeAllConnections()
    })
  }

  isRunning(): boolean {
    return this.server !== null
  }

  getStatus(): FeishuCallbackServerStatus {
    return {
      running: this.isRunning(),
      host: this.host,
      port: this.boundPort(),
      portSource: this.port === 0 ? 'ephemeral' : 'configured',
      path: FEISHU_CALLBACK_PATH,
      accepted: this.accepted,
      rejected: this.rejected,
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
      ...(this.lastAcceptedAt !== undefined
        ? { lastAcceptedAt: this.lastAcceptedAt }
        : {}),
    }
  }

  private boundPort(): number {
    const address = this.server?.address()
    if (address && typeof address === 'object') return address.port
    return this.port
  }

  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname !== FEISHU_CALLBACK_PATH) {
        this.reject(res, 404, 'NOT_FOUND')
        return
      }
      const config = this.getConfig()
      if (!config) {
        this.reject(res, 403, 'CALLBACK_DISABLED')
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST')
        this.reject(res, 405, 'METHOD_NOT_ALLOWED')
        return
      }
      let rawBody: Buffer
      try {
        rawBody = await readBoundedRawBody(req, this.maxBodyBytes)
      } catch (error) {
        if (error instanceof BoundedHttpBodyError) {
          if (error.statusCode === 413) res.setHeader('Connection', 'close')
          this.reject(res, error.statusCode, error.errorCode)
          return
        }
        this.log.warn('[FeishuCallbackServer] body read failed', error)
        this.reject(res, 400, 'REQUEST_BODY_ERROR')
        return
      }
      const rawText = rawBody.toString('utf8')
      let body: FeishuPayload | undefined
      try {
        body = asPlainRecord(JSON.parse(rawText))
      } catch {
        body = undefined
      }
      if (!body) {
        this.reject(res, 400, 'INVALID_BODY')
        return
      }
      const encryptField = body.encrypt
      if (typeof encryptField === 'string' && encryptField.length > 0) {
        await this.handleEncryptedPush(req, res, config, rawText, encryptField)
        return
      }
      await this.handlePlainPush(res, config, body)
    } catch (error) {
      this.log.warn('[FeishuCallbackServer] unhandled request failure', error)
      this.reject(res, 500, 'INTERNAL_ERROR')
    }
  }
  /** 加密推送:验签(作用于原始 body)→ 解密 → 路由。任一失败即拒绝,不抛异常。 */
  private async handleEncryptedPush(
    req: IncomingMessage,
    res: ServerResponse,
    config: FeishuCallbackConfig,
    rawText: string,
    encrypt: string,
  ): Promise<void> {
    if (!config.encryptKey) {
      this.reject(res, 403, 'ENCRYPT_KEY_NOT_CONFIGURED')
      return
    }
    const timestamp = headerString(req.headers['x-lark-request-timestamp'])
    const nonce = headerString(req.headers['x-lark-request-nonce'])
    const signature = headerString(req.headers['x-lark-signature'])
    if (!timestamp || !nonce || !signature) {
      this.reject(res, 401, 'MISSING_SIGNATURE_HEADERS')
      return
    }
    if (
      !verifyFeishuSignature({
        timestamp,
        nonce,
        encryptKey: config.encryptKey,
        rawBody: rawText,
        signature,
      })
    ) {
      this.reject(res, 401, 'INVALID_SIGNATURE')
      return
    }
    const result = decryptFeishuEvent({ encryptKey: config.encryptKey, encrypt })
    if (!result.ok) {
      this.reject(
        res,
        decryptFailureStatus(result.reason),
        `DECRYPT_${result.reason.replace(/-/g, '_').toUpperCase()}`,
      )
      return
    }
    let payload: FeishuPayload | undefined
    try {
      payload = asPlainRecord(JSON.parse(result.plaintext))
    } catch {
      payload = undefined
    }
    if (!payload) {
      this.reject(res, 400, 'INVALID_PLAINTEXT')
      return
    }
    await this.routePayload(res, config, payload)
  }

  /** 明文推送:必须配置 Verification Token;token 值在 routePayload 内统一校验。 */
  private async handlePlainPush(
    res: ServerResponse,
    config: FeishuCallbackConfig,
    body: FeishuPayload,
  ): Promise<void> {
    if (!config.verificationToken) {
      this.reject(res, 403, 'VERIFICATION_TOKEN_NOT_CONFIGURED')
      return
    }
    await this.routePayload(res, config, body)
  }

  /**
   * URL 验证与事件的统一路由(加密解密后 / 明文原始 payload 均走此)。
   * token 校验:verificationToken 配置时必须一致(明文路径在 handlePlainPush 已保证配置存在);
   * 加密模式未配置 token 时跳过(签名已保证来源)。
   */
  private async routePayload(
    res: ServerResponse,
    config: FeishuCallbackConfig,
    payload: FeishuPayload,
  ): Promise<void> {
    if (payload.type === 'url_verification') {
      const challenge = payload.challenge
      if (
        typeof challenge !== 'string' ||
        challenge.length === 0 ||
        challenge.length > MAX_TEXT_LENGTH
      ) {
        this.reject(res, 400, 'INVALID_CHALLENGE')
        return
      }
      if (config.verificationToken && extractToken(payload) !== config.verificationToken) {
        this.reject(res, 403, 'TOKEN_MISMATCH')
        return
      }
      // 官方要求 1 秒内应答;两种模式响应均为明文 {"challenge"}(飞书无加密被动回复)。
      this.accept()
      this.sendJson(res, 200, { challenge })
      return
    }
    if (config.verificationToken && extractToken(payload) !== config.verificationToken) {
      this.reject(res, 403, 'TOKEN_MISMATCH')
      return
    }
    const parsed = parseFeishuEventPayload(payload, this.getBotOpenId?.())
    if (parsed.kind === 'malformed') {
      this.reject(res, 400, 'INVALID_EVENT')
      return
    }
    if (parsed.kind === 'ignored') {
      // 其它事件 / 未映射消息类型:200 应答止住飞书重试,但不注入(inc-321 映射 text/post/直连媒体类型)。
      this.accept()
      this.sendJson(res, 200, {})
      return
    }
    if (parsed.kind === 'reaction') {
      // 【inc-310】反应事件 —— 审计留痕非致命:sink 缺位/抛错仅告警并 200 应答
      // (不适用消息路径 503/500 重试语义 —— 反应事件是补充观测面, 非业务投递)。
      const eventId = extractEventId(payload)
      if (this.isDuplicateEvent(eventId)) {
        this.accept()
        this.sendJson(res, 200, {})
        return
      }
      if (this.pushReactionEvent) {
        try {
          this.pushReactionEvent(parsed.event)
        } catch (error) {
          this.log.warn('[FeishuCallbackServer] reaction push failed', error)
        }
      }
      // 与消息路径同纪律: 处理后才记 id(缺 sink 也算处理完成, 不留重试尾巴)。
      this.rememberEventId(eventId)
      this.accept()
      this.sendJson(res, 200, {})
      return
    }
    if (!this.pushMessage) {
      this.reject(res, 503, 'DELIVERY_UNAVAILABLE')
      return
    }
    const eventId = extractEventId(payload)
    if (this.isDuplicateEvent(eventId)) {
      // 飞书超时重试(15s/5min/1h/6h,最多 4 次):重复事件应答止重试,不重复注入。
      this.accept()
      this.sendJson(res, 200, {})
      return
    }
    try {
      await this.pushMessage(parsed.message)
    } catch (error) {
      this.log.warn('[FeishuCallbackServer] push failed', error)
      this.reject(res, 500, 'DELIVERY_FAILED')
      return
    }
    // 注入成功后才记 id:首投失败(500)的重试不会被误判为重复而吞掉。
    this.rememberEventId(eventId)
    this.accept()
    this.sendJson(res, 200, {})
    // 【inc-322】媒体异步下载 —— 应答后触发(3 秒纪律); fire-and-forget, 失败仅告警不影响 200。
    const media = parsed.message.media
    if (media && media.length > 0 && this.resolveMedia) {
      const message = parsed.message
      void Promise.resolve()
        .then(() => this.resolveMedia?.({ message, media }))
        .catch((error) => this.log.warn('[FeishuCallbackServer] media resolve failed', error))
    }
  }

  /**
   * 事件幂等去重(只查不记):命中返回 true。惰性清理过期项;无事件 id 不去重。
   * 记录在注入成功后(rememberEventId)—— 首投失败的重试不会被误判为重复而吞掉。
   */
  private isDuplicateEvent(eventId: string | undefined): boolean {
    if (!eventId) return false
    const now = Date.now()
    for (const [key, expiresAt] of this.seenEventIds) {
      if (expiresAt <= now) this.seenEventIds.delete(key)
    }
    return this.seenEventIds.has(eventId)
  }

  /** 注入成功后记录事件 id(10 分钟过期窗口)。 */
  private rememberEventId(eventId: string | undefined): void {
    if (!eventId) return
    this.seenEventIds.set(eventId, Date.now() + EVENT_DEDUP_TTL_MS)
  }

  private reject(res: ServerResponse, status: number, code: string): void {
    this.rejected += 1
    this.lastError = code
    this.sendJson(res, status, { error: code })
  }

  private accept(): void {
    this.accepted += 1
    this.lastAcceptedAt = Date.now()
    this.lastError = undefined
  }

  private sendJson(res: ServerResponse, status: number, body: unknown): void {
    if (res.headersSent || res.writableEnded || res.destroyed) return
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
  }
}
