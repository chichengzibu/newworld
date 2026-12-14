/**
 * New World - Channel / bootstrap (W8 → IM 真连通)
 *
 * 应用启动时：
 *  1. 把 IMConfigStore 中「已启用」的通道注册进 ChannelRouter；
 *  2. 启动 InboundBridge（订阅 im:channel:incoming → 生成回复 → ChannelRouter.send）；
 *  3. Telegram 已启用时启动 getUpdates 入站长轮询。
 *
 * 配置保存 / 删除后调 refreshChannels() 热重载，避免「改完配置必须重启 App
 * 才能发消息」。shutdownChannels() 在退出时停止轮询，避免后台残留请求。
 */

import { LogManager } from '../core/LogManager'
import { IMConfigStore } from './IMConfigStore'
import { ChannelRouter } from './ChannelRouter'
import { SendFailureLedgerStore } from './SendFailureLedger'
import { attachSlackThreadParticipationStore } from './SlackThreadParticipation'
import { SlackThreadParticipationStore } from './SlackThreadParticipationStore'
import { attachBotThreadOwnershipStore } from './BotThreadOwnership'
import { BotThreadOwnershipStore } from './BotThreadOwnershipStore'
import { attachFailureNoticeGovernanceStore } from './FailureNoticeGuard'
import { FailureNoticeGovernanceStore } from './FailureNoticeGovernanceStore'
import { DeadLetterAutoRetry } from './DeadLetterAutoRetry'
import { createChannelByKind, ALL_CHANNEL_KINDS } from './factory'
import { TelegramChannel } from './TelegramChannel'
import { TelegramPoller } from './TelegramPoller'
import { DiscordGatewayReceiver } from './DiscordGatewayReceiver'
import { SlackSocketReceiver } from './SlackSocketReceiver'
import { scheduleBotIdentityRetry } from './BotIdentityRetry'
import { RocketChatPoller } from './RocketChatPoller'
import { QQGatewayReceiver } from './QQGatewayReceiver'
import { InboundBridge } from './InboundBridge'
import { createLlmReplyGenerator } from './LlmReplyGenerator'
import { createAttachDelivery } from './AttachDelivery'
import { AttachDeliveryLedger } from './AttachDeliveryLedger'
import { IMWebhookConfigStore } from './IMWebhookConfigStore'
import { IMWebhookServer, type IMWebhookServerStatus } from './IMWebhookServer'
import {
  WechatWorkCallbackServer,
  resolveWechatWorkCallbackConfig,
  normalizeCallbackPort,
  type WechatWorkCallbackServerStatus,
} from './vendor/WechatWorkCallbackServer'
import {
  FeishuCallbackServer,
  resolveFeishuCallbackConfig,
  type FeishuCallbackServerStatus,
} from './vendor/FeishuCallbackServer'
import {
  DingTalkCallbackServer,
  resolveDingTalkCallbackConfig,
  type DingTalkCallbackServerStatus,
} from './vendor/DingTalkCallbackServer'
import {
  WechatMpCallbackServer,
  resolveWechatMpCallbackConfig,
  type WechatMpCallbackServerStatus,
} from './vendor/WechatMpCallbackServer'
import {
  WhatsAppCallbackServer,
  resolveWhatsAppCallbackConfig,
  type WhatsAppCallbackServerStatus,
} from './vendor/WhatsAppCallbackServer'
import type { ChannelKind } from './ChannelTypes'
import * as nodePath from 'node:path'
import { EventBus } from '../runtime/bridge/EventBus'
import { FeishuInboundMediaStore } from './FeishuInboundMediaStore'
import type { ChannelMessage, ChannelInboundReactionEvent, ChannelInboundPinEvent, InboundMediaInfo } from '../contracts/types'

/** 通道里支持"免公网真入站"的接收器 */
interface InboundReceiver {
  start: () => void
  stop: () => Promise<void>
  isRunning?: () => boolean
  getMessageCount?: () => number
}

let poller: TelegramPoller | null = null
/** M4.9：其余免公网入站接收器（Discord Gateway / Slack Socket Mode / Rocket.Chat 轮询） */
const receivers = new Map<ChannelKind, InboundReceiver>()
let webhookServer: IMWebhookServer | null = null
const webhookMessageCounts = new Map<ChannelKind, number>()
/** inc-23:企业微信回调端点(厂商回调,与签名中继同类,需用户侧自行公网暴露) */
let wechatWorkCallbackServer: WechatWorkCallbackServer | null = null
let wechatWorkInboundCount = 0
/** inc-28:飞书事件订阅回调端点(厂商回调,需用户侧自行公网暴露) */
let feishuCallbackServer: FeishuCallbackServer | null = null
let feishuInboundCount = 0
/** inc-251:Lark 事件订阅回调端点(飞书/Lark 族 —— 同类 FeishuCallbackServer, im-lark 配置源; 需用户侧自行公网暴露) */
let larkCallbackServer: FeishuCallbackServer | null = null

/** 【inc-322】入站媒体持久化根 —— main.ts 于 initChannels 前注入 userData/media/feishu-inbound;
 *  未注入(单测上下文)回落 cwd 目录 —— 解析器仅在回调启动且配置在位时惰性构造 */
let inboundMediaRoot: string | null = null

/** 【inc-322】入站媒体持久化根注入面(main.ts 调用) */
export function setInboundMediaRoot(root: string): void {
  inboundMediaRoot = root
}

export function resolveInboundMediaRoot(): string {
  return inboundMediaRoot ?? nodePath.join(process.cwd(), 'data', 'media', 'feishu-inbound')
}

/**
 * 【inc-322】入站媒体下载解析器 —— FeishuInboundMediaStore 真实接线(inc-321 键事实 → 本地路径):
 * 推送先行(键事实入台账), 下载异步(3 秒应答纪律; openclaw 为等待式下载 —— 其走长连接无此约束,
 * 偏离如实声明); 成功 → 就地回写 message.media(台账同引用 —— 消息查看器可见)+ 发布
 * im:message:media-updated; 失败/providerMessageId 缺位 → 键事实保留(诚实降级, inc-321 纪律)。
 */
function createInboundMediaResolver(
  channelId: 'im-feishu' | 'im-lark',
  domain: 'feishu' | 'lark',
): (args: { message: ChannelMessage; media: InboundMediaInfo[] }) => Promise<void> {
  const store = new FeishuInboundMediaStore({
    getCredentials: () => {
      const config = IMConfigStore.getInstance().get(channelId)
      return config ? { appId: config.appId, appSecret: config.appSecret } : undefined
    },
    domain,
    mediaRoot: resolveInboundMediaRoot(),
  })
  return async ({ message, media }) => {
    if (!message.providerMessageId) return
    const resolved = await store.resolveResources({
      messageId: message.providerMessageId,
      facts: media,
    })
    const gained = resolved.some((item, index) => Boolean(item.path) && !media[index]?.path)
    if (!gained) return
    message.media = resolved
    await EventBus.getInstance().publish(
      'im:message:media-updated',
      { channelId, messageId: message.providerMessageId },
      'bootstrap',
    )
  }
}
let larkInboundCount = 0
/** inc-30:钉钉企业机器人 HTTP 模式回调端点(厂商回调,需用户侧自行公网暴露) */
let dingtalkCallbackServer: DingTalkCallbackServer | null = null
let dingtalkInboundCount = 0
/** inc-32:微信公众号回调端点(厂商回调,需用户侧自行公网暴露) */
let wechatMpCallbackServer: WechatMpCallbackServer | null = null
let wechatMpInboundCount = 0
/** inc-34:WhatsApp 回调端点(厂商回调,需用户侧自行公网暴露) */
let whatsappCallbackServer: WhatsAppCallbackServer | null = null
let whatsappInboundCount = 0
let channelTransition: Promise<void> = Promise.resolve()

function enqueueChannelTransition(task: () => Promise<void>): Promise<void> {
  const next = channelTransition.then(task, task)
  channelTransition = next.catch(() => undefined)
  return next
}

function registerEnabledChannels(): number {
  const log = LogManager.getInstance()
  const configStore = IMConfigStore.getInstance()
  const router = ChannelRouter.getInstance()
  let registered = 0
  for (const kind of ALL_CHANNEL_KINDS) {
    const cfg = configStore.get(kind)
    if (!cfg?.enabled) continue
    try {
      const channel = createChannelByKind(kind, kind)
      router.register(channel, {
        id: kind,
        kind,
        displayName: kind,
        enabled: true,
        priority: 0,
        configRef: kind,
      })
      registered++
    } catch (e) {
      log.warn(`initChannels: 注册 ${kind} 失败`, e)
    }
  }
  log.info(`initChannels: 共注册 ${registered} 个已启用通道`)
  return registered
}

/** 入站 → 回复闭环，全局只启动一次 */
function ensureBridge(): void {
  // 【inc-324】回复生成器接媒体根(视觉图片读取; resolveInboundMediaRoot 惰性求值 —— setInboundMediaRoot 之后生效)
  // 【inc-326】附件投递面接线: 根守卫(入站媒体根 + 通道配置 attachAllowedRoots)+ 平台映射上传
  const bridge = InboundBridge.getInstance({
    replyGenerator: createLlmReplyGenerator({ mediaRoot: resolveInboundMediaRoot }),
    attachDelivery: createAttachDelivery({ resolveRoot: resolveInboundMediaRoot }),
  })
  if (!bridge.isStarted()) bridge.start()
}

/**
 * Telegram 入站长轮询。
 * 只在通道已启用且 botToken 存在时启动；apiBaseUrl 由 TelegramChannel 统一读取，
 * 因此本机 mock server / 自托管端点同样生效。
 */
function startPoller(): void {
  const log = LogManager.getInstance()
  if (poller) return
  const cfg = IMConfigStore.getInstance().get('im-telegram')
  if (!cfg?.enabled || !cfg.botToken) {
    log.info('initChannels: Telegram 未启用，跳过入站长轮询')
    return
  }
  const channel = ChannelRouter.getInstance().get('im-telegram') as TelegramChannel | undefined
  if (!channel || typeof channel.__pushIncoming !== 'function') {
    log.warn('initChannels: Telegram 实例缺少入站注入点，跳过轮询')
    return
  }
  poller = new TelegramPoller({
    onMessage: (msg) => channel.__pushIncoming(msg),
    // 【inc-297】消息上下文快照种子 —— 平台回报 available_reactions 时直接入通道缓存, 后续预取免 getChat
    onChatSnapshot: (chatRef, chat) => channel.seedAllowedReactionsFromChat(chatRef, chat),
    // 【inc-307】入站反应事件 —— message_reaction 更新映射后入通道订阅链 + 有界留痕
    onInboundReaction: (ev) => channel.__pushReactionEvent(ev),
  })
  poller.start()
}

async function stopPoller(): Promise<void> {
  if (!poller) return
  const current = poller
  poller = null
  await current.stop()
}

/**
 * 【M4.9】启动其余免公网入站接收器。
 *
 * 四条都走"纯客户端出站"，本机无公网 IP / 域名 / 证书也能收消息：
 *   · Discord   —— Gateway WebSocket（需 botToken）
 *   · Slack     —— Socket Mode（需 app-level token xapp-）
 *   · Rocket.Chat —— REST 轮询（需 authToken + userId + 频道 id）
 *   · QQ 机器人  —— Gateway WebSocket（inc-36，需 appId + appSecret）
 *
 * 需要公网回调的两家（WhatsApp / 微信公众号）不在此列 ——
 * 它们在本机环境物理上不可能真入站，强行加只会造一个假的"已连通"。
 * 企业微信已单独增加回调端点（inc-23，vendor/WechatWorkCallbackServer），
 * 同样需要用户自行把监听地址暴露到公网才能收到。
 */
function startInboundReceivers(): void {
  const log = LogManager.getInstance()
  const configStore = IMConfigStore.getInstance()
  const router = ChannelRouter.getInstance()

  const pushTo = (kind: ChannelKind, msg: ChannelMessage): void => {
    const ch = router.get(kind) as { __pushIncoming?: (m: ChannelMessage) => void } | undefined
    if (ch && typeof ch.__pushIncoming === 'function') {
      ch.__pushIncoming(msg)
    } else {
      log.warn(`[bootstrap] ${kind} 实例缺少入站注入点，消息被丢弃`)
    }
  }

  // ── Discord Gateway ──
  if (!receivers.has('im-discord')) {
    const cfg = configStore.get('im-discord')
    if (cfg?.enabled && cfg.botToken) {
      try {
        const r = new DiscordGatewayReceiver({
          botToken: cfg.botToken,
          onMessage: (m) => pushTo('im-discord', m),
          // 【inc-308】入站反应事件 —— MESSAGE_REACTION_ADD/REMOVE 映射后入通道订阅链 + 有界留痕
          onReactionEvent: (ev) => {
            const ch = router.get('im-discord') as { __pushReactionEvent?: (e: ChannelInboundReactionEvent) => void } | undefined
            if (ch && typeof ch.__pushReactionEvent === 'function') ch.__pushReactionEvent(ev)
          },
          ...(cfg.apiBaseUrl ? { gatewayUrl: cfg.apiBaseUrl } : {}),
        })
        r.start()
        receivers.set('im-discord', r)
        log.info('[bootstrap] Discord Gateway 入站已启动')
      } catch (e) {
        log.warn('[bootstrap] Discord 入站启动失败', e)
      }
    }
  }

  // ── Slack Socket Mode ──
  if (!receivers.has('im-slack')) {
    const cfg = configStore.get('im-slack')
    if (cfg?.enabled && cfg.botToken) {
      // Slack Socket Mode 需要 app-level token (xapp-)；
      // 老配置可能把 xapp- 存在 signingSecret 里，这里两者都认。
      const appToken = cfg.appToken ?? (cfg as { signingSecret?: string }).signingSecret ?? ''
      try {
        const r = new SlackSocketReceiver({
          botToken: cfg.botToken,
          appToken,
          onMessage: (m) => pushTo('im-slack', m),
          // 【inc-309】入站反应事件 —— reaction_added/removed 映射后入通道订阅链 + 有界留痕
          onReactionEvent: (ev) => {
            const ch = router.get('im-slack') as { __pushReactionEvent?: (e: ChannelInboundReactionEvent) => void } | undefined
            if (ch && typeof ch.__pushReactionEvent === 'function') ch.__pushReactionEvent(ev)
          },
          // 【inc-316】入站置顶事件 —— pin_added/pin_removed 映射后入通道订阅链 + 有界留痕
          onPinEvent: (ev) => {
            const ch = router.get('im-slack') as { __pushPinEvent?: (e: ChannelInboundPinEvent) => void } | undefined
            if (ch && typeof ch.__pushPinEvent === 'function') ch.__pushPinEvent(ev)
          },
          ...(cfg.apiBaseUrl ? { apiBaseUrl: cfg.apiBaseUrl } : {}),
        })
        r.start()
        receivers.set('im-slack', r)
        log.info('[bootstrap] Slack Socket Mode 入站已启动')
      } catch (e) {
        log.warn('[bootstrap] Slack 入站启动失败', e)
      }
    }
  }

  // ── Rocket.Chat 轮询 ──
  if (!receivers.has('im-rocket')) {
    const cfg = configStore.get('im-rocket')
    if (cfg?.enabled && cfg.apiBaseUrl && cfg.botToken) {
      try {
        const roomIds = cfg.channelIds ?? []
        const r = new RocketChatPoller({
          serverUrl: cfg.apiBaseUrl,
          authToken: cfg.botToken,
          userId: cfg.userId ?? '',
          channelIds: roomIds,
          onMessage: (m) => pushTo('im-rocket', m),
        })
        r.start()
        receivers.set('im-rocket', r)
        log.info('[bootstrap] Rocket.Chat 轮询入站已启动')
      } catch (e) {
        log.warn('[bootstrap] Rocket.Chat 入站启动失败', e)
      }
    }
  }

  // ── QQ 机器人 Gateway（inc-36）──
  if (!receivers.has('im-qq')) {
    const cfg = configStore.get('im-qq')
    if (cfg?.enabled && cfg.appId && cfg.appSecret) {
      try {
        const r = new QQGatewayReceiver({
          appId: cfg.appId,
          appSecret: cfg.appSecret,
          onMessage: (m) => pushTo('im-qq', m),
          ...(cfg.apiBaseUrl ? { apiBaseUrl: cfg.apiBaseUrl } : {}),
        })
        r.start()
        receivers.set('im-qq', r)
        log.info('[bootstrap] QQ Gateway 入站已启动')
      } catch (e) {
        log.warn('[bootstrap] QQ 入站启动失败', e)
      }
    }
  }
}

async function startWebhookIngress(): Promise<void> {
  if (webhookServer) return
  const log = LogManager.getInstance()
  const store = IMWebhookConfigStore.getInstance()
  store.reloadFromDisk()
  if (!store.hasRunnableChannel()) {
    log.info('[bootstrap] signed IM webhook ingress is disabled or has no active key')
    return
  }

  const router = ChannelRouter.getInstance()
  const server = new IMWebhookServer({
    configStore: store,
    pushMessage: (kind, message) => {
      const channel = router.get(kind) as {
        __pushIncoming?: (msg: ChannelMessage) => void
      } | undefined
      if (!channel || typeof channel.__pushIncoming !== 'function') {
        throw new Error(`channel ${kind} does not expose an inbound entry point`)
      }
      channel.__pushIncoming(message)
      webhookMessageCounts.set(
        kind,
        (webhookMessageCounts.get(kind) ?? 0) + 1,
      )
    },
  })
  webhookServer = server
  const result = await server.start()
  if (!result.ok) {
    log.warn('[bootstrap] signed IM webhook ingress failed to start', result)
    if (webhookServer === server) webhookServer = null
  }
}

/** 停止全部免公网接收器 */
async function stopInboundReceivers(): Promise<void> {
  const pending: Array<Promise<void>> = []
  for (const [kind, r] of receivers) {
    pending.push(
      r.stop().catch((e) => {
        LogManager.getInstance().warn(`[bootstrap] 停止 ${kind} 入站失败`, e)
      }),
    )
  }
  receivers.clear()
  await Promise.all(pending)
}

async function stopWebhookIngress(): Promise<void> {
  const current = webhookServer
  webhookServer = null
  webhookMessageCounts.clear()
  if (!current) return
  await current.stop().catch((error) => {
    LogManager.getInstance().warn('[bootstrap] stopping IM webhook ingress failed', error)
  })
}

/**
 * inc-23:企业微信回调端点。enabled + corpid/token/EncodingAESKey 齐全时启动。
 * 与签名中继一样,监听地址需要用户自行暴露到公网(反向代理 / 隧道);
 * 默认回环监听,不对外。
 * inc-26:callbackPort 可固定监听端口(缺省/0 仍为每次启动自动分配)。
 */
async function startWechatWorkCallback(): Promise<void> {
  if (wechatWorkCallbackServer) return
  const imConfig = IMConfigStore.getInstance().get('im-wechat-work')
  const config = resolveWechatWorkCallbackConfig(imConfig)
  if (!config || !imConfig) {
    LogManager.getInstance().info('[bootstrap] WechatWork callback disabled or not configured')
    return
  }
  const router = ChannelRouter.getInstance()
  // inc-26:固定端口支持 —— 0/缺省 = 每次启动自动分配;非法值回落自动分配并记日志
  const configuredPort = imConfig.callbackPort
  const listenPort = normalizeCallbackPort(configuredPort)
  if (configuredPort !== undefined && configuredPort !== 0 && listenPort === 0) {
    LogManager.getInstance().warn(
      '[bootstrap] invalid WechatWork callbackPort, falling back to ephemeral port',
      configuredPort,
    )
  }
  const server = new WechatWorkCallbackServer({
    pushMessage: (message) => {
      const channel = router.get('im-wechat-work') as {
        __pushIncoming?: (msg: ChannelMessage) => void
      } | undefined
      if (!channel || typeof channel.__pushIncoming !== 'function') {
        throw new Error('channel im-wechat-work does not expose an inbound entry point')
      }
      channel.__pushIncoming(message)
      wechatWorkInboundCount += 1
    },
    port: listenPort,
  })
  wechatWorkCallbackServer = server
  const result = await server.start()
  if (!result.ok) {
    LogManager.getInstance().warn('[bootstrap] WechatWork callback server failed to start', result)
    if (wechatWorkCallbackServer === server) wechatWorkCallbackServer = null
  }
}

async function stopWechatWorkCallback(): Promise<void> {
  const current = wechatWorkCallbackServer
  wechatWorkCallbackServer = null
  wechatWorkInboundCount = 0
  if (!current) return
  await current.stop().catch((error) => {
    LogManager.getInstance().warn('[bootstrap] stopping WechatWork callback failed', error)
  })
}

/**
 * inc-28:飞书事件订阅回调端点。enabled 且 Verification Token / Encrypt Key
 * 至少其一配置时启动。与签名中继一样,监听地址需要用户自行暴露到公网
 * (反向代理 / 隧道);默认回环监听,不对外。
 * callbackPort 沿用 inc-26 固定端口语义(0/缺省 = 每次启动自动分配)。
 */
/**
 * 【inc-313 → inc-319】飞书/Lark 族 bot 身份后台探测(openclaw startBotIdentityRecovery 融合等价):
 * 通道注册后 fire-and-forget 探测 im-feishu/im-lark bot open_id —— 不阻塞启动, 失败非致命(保留既有身份);
 * 初次探测失败 → 后台五段退避重试链 [60s,120s,300s,600s,900s](openclaw monitor.bot-identity.ts 等价,
 * inc-319 融合): 每次探测经 router.get 重解析通道实例(配置热重载后探测最新实例),
 * 同通道活跃链在时跳过(防双链并发探测, 本项目多触发源如实声明)。
 */
function refreshFeishuFamilyBotIdentities(): void {
  const router = ChannelRouter.getInstance()
  for (const channelId of ['im-feishu', 'im-lark']) {
    const ch = router.get(channelId) as { refreshBotIdentity?: () => Promise<boolean> } | undefined
    if (!ch || typeof ch.refreshBotIdentity !== 'function') continue
    void ch.refreshBotIdentity()
      .then((ok) => {
        if (ok) return
        scheduleBotIdentityRetry({
          channelId,
          probe: async () => {
            const cur = router.get(channelId) as { refreshBotIdentity?: () => Promise<boolean> } | undefined
            if (!cur || typeof cur.refreshBotIdentity !== 'function') return false
            return cur.refreshBotIdentity()
          },
        })
      })
      .catch((error) => {
        LogManager.getInstance().warn('[bootstrap] bot identity refresh failed: ' + channelId, error)
      })
  }
}

async function startFeishuCallback(): Promise<void> {
  if (feishuCallbackServer) return
  const imConfig = IMConfigStore.getInstance().get('im-feishu')
  const config = resolveFeishuCallbackConfig(imConfig)
  if (!config || !imConfig) {
    LogManager.getInstance().info('[bootstrap] Feishu callback disabled or not configured')
    return
  }
  const router = ChannelRouter.getInstance()
  const configuredPort = imConfig.callbackPort
  const listenPort = normalizeCallbackPort(configuredPort)
  if (configuredPort !== undefined && configuredPort !== 0 && listenPort === 0) {
    LogManager.getInstance().warn(
      '[bootstrap] invalid Feishu callbackPort, falling back to ephemeral port',
      configuredPort,
    )
  }
  const server = new FeishuCallbackServer({
    pushMessage: (message) => {
      const channel = router.get('im-feishu') as {
        __pushIncoming?: (msg: ChannelMessage) => void
      } | undefined
      if (!channel || typeof channel.__pushIncoming !== 'function') {
        throw new Error('channel im-feishu does not expose an inbound entry point')
      }
      channel.__pushIncoming(message)
      feishuInboundCount += 1
    },
    // 【inc-310】入站反应事件 —— reaction.created/deleted_v1 映射后入通道订阅链 + 有界留痕
    pushReactionEvent: (ev) => {
      const ch = router.get('im-feishu') as { __pushReactionEvent?: (e: ChannelInboundReactionEvent) => void } | undefined
      if (ch && typeof ch.__pushReactionEvent === 'function') ch.__pushReactionEvent(ev)
    },
    // 【inc-314】bot 身份提供者(inc-313 身份面) —— wasMentioned 精确核对; 未解析 → 存在性启发回落
    getBotOpenId: () => {
      const ch = router.get('im-feishu') as { botOpenId?: () => string | undefined } | undefined
      return ch && typeof ch.botOpenId === 'function' ? ch.botOpenId() : undefined
    },
    // 【inc-322】入站媒体异步下载(tenant_access_token + 持久化目录 + 落盘; 3 秒纪律 fire-and-forget)
    resolveMedia: createInboundMediaResolver('im-feishu', 'feishu'),
    port: listenPort,
  })
  feishuCallbackServer = server
  const result = await server.start()
  if (!result.ok) {
    LogManager.getInstance().warn('[bootstrap] Feishu callback server failed to start', result)
    if (feishuCallbackServer === server) feishuCallbackServer = null
  }
}

async function stopFeishuCallback(): Promise<void> {
  const current = feishuCallbackServer
  feishuCallbackServer = null
  feishuInboundCount = 0
  if (!current) return
  await current.stop().catch((error) => {
    LogManager.getInstance().warn('[bootstrap] stopping Feishu callback failed', error)
  })
}

/**
 * inc-251:Lark 事件订阅回调端点 —— 飞书/Lark 族双实例(同类 FeishuCallbackServer)。
 * openclaw 单一 feishu 扩展双域证据(client.ts resolveSdkDomain: domain 'lark' → Lark.Domain.Lark,
 * 官方 @larksuiteoapi/node-sdk 同服两域): Lark 与飞书事件 schema/验签/加密机制同构, 仅 API 域不同
 * (open.larksuite.com vs open.feishu.cn)。与飞书实例的差异仅在配置源: getConfig 显式注入
 * im-lark(每请求活读, 热重载跟随); 推送目标 router.get('im-lark')。
 * wire 路径沿用族约定 /feishu/callback(独立端口, 状态面板如实展示各自地址)。
 */
async function startLarkCallback(): Promise<void> {
  if (larkCallbackServer) return
  const imConfig = IMConfigStore.getInstance().get('im-lark')
  const config = resolveFeishuCallbackConfig(imConfig)
  if (!config || !imConfig) {
    LogManager.getInstance().info('[bootstrap] Lark callback disabled or not configured')
    return
  }
  const router = ChannelRouter.getInstance()
  const configuredPort = imConfig.callbackPort
  const listenPort = normalizeCallbackPort(configuredPort)
  if (configuredPort !== undefined && configuredPort !== 0 && listenPort === 0) {
    LogManager.getInstance().warn(
      '[bootstrap] invalid Lark callbackPort, falling back to ephemeral port',
      configuredPort,
    )
  }
  const server = new FeishuCallbackServer({
    getConfig: () => resolveFeishuCallbackConfig(IMConfigStore.getInstance().get('im-lark')),
    pushMessage: (message) => {
      const channel = router.get('im-lark') as {
        __pushIncoming?: (msg: ChannelMessage) => void
      } | undefined
      if (!channel || typeof channel.__pushIncoming !== 'function') {
        throw new Error('channel im-lark does not expose an inbound entry point')
      }
      channel.__pushIncoming(message)
      larkInboundCount += 1
    },
    // 【inc-310】入站反应事件(Lark 域同构) —— reaction.created/deleted_v1 映射后入通道订阅链 + 有界留痕
    pushReactionEvent: (ev) => {
      const ch = router.get('im-lark') as { __pushReactionEvent?: (e: ChannelInboundReactionEvent) => void } | undefined
      if (ch && typeof ch.__pushReactionEvent === 'function') ch.__pushReactionEvent(ev)
    },
    // 【inc-314】bot 身份提供者(Lark 域同构) —— wasMentioned 精确核对; 未解析 → 存在性启发回落
    getBotOpenId: () => {
      const ch = router.get('im-lark') as { botOpenId?: () => string | undefined } | undefined
      return ch && typeof ch.botOpenId === 'function' ? ch.botOpenId() : undefined
    },
    // 【inc-322】入站媒体异步下载(Lark 域同构 —— open.larksuite.com)
    resolveMedia: createInboundMediaResolver('im-lark', 'lark'),
    port: listenPort,
  })
  larkCallbackServer = server
  const result = await server.start()
  if (!result.ok) {
    LogManager.getInstance().warn('[bootstrap] Lark callback server failed to start', result)
    if (larkCallbackServer === server) larkCallbackServer = null
  }
}

async function stopLarkCallback(): Promise<void> {
  const current = larkCallbackServer
  larkCallbackServer = null
  larkInboundCount = 0
  if (!current) return
  await current.stop().catch((error) => {
    LogManager.getInstance().warn('[bootstrap] stopping Lark callback failed', error)
  })
}

/**
 * inc-30:钉钉企业机器人 HTTP 模式回调端点。enabled 且 appSecret 配置时启动。
 * 与签名中继一样,监听地址需要用户自行暴露到公网(反向代理 / 隧道);
 * 默认回环监听,不对外。
 * callbackPort 沿用 inc-26 固定端口语义(0/缺省 = 每次启动自动分配)。
 */
async function startDingTalkCallback(): Promise<void> {
  if (dingtalkCallbackServer) return
  const imConfig = IMConfigStore.getInstance().get('im-dingtalk')
  const config = resolveDingTalkCallbackConfig(imConfig)
  if (!config || !imConfig) {
    LogManager.getInstance().info('[bootstrap] DingTalk callback disabled or not configured')
    return
  }
  const router = ChannelRouter.getInstance()
  const configuredPort = imConfig.callbackPort
  const listenPort = normalizeCallbackPort(configuredPort)
  if (configuredPort !== undefined && configuredPort !== 0 && listenPort === 0) {
    LogManager.getInstance().warn(
      '[bootstrap] invalid DingTalk callbackPort, falling back to ephemeral port',
      configuredPort,
    )
  }
  const server = new DingTalkCallbackServer({
    pushMessage: (message) => {
      const channel = router.get('im-dingtalk') as {
        __pushIncoming?: (msg: ChannelMessage) => void
      } | undefined
      if (!channel || typeof channel.__pushIncoming !== 'function') {
        throw new Error('channel im-dingtalk does not expose an inbound entry point')
      }
      channel.__pushIncoming(message)
      dingtalkInboundCount += 1
    },
    port: listenPort,
  })
  dingtalkCallbackServer = server
  const result = await server.start()
  if (!result.ok) {
    LogManager.getInstance().warn('[bootstrap] DingTalk callback server failed to start', result)
    if (dingtalkCallbackServer === server) dingtalkCallbackServer = null
  }
}

async function stopDingTalkCallback(): Promise<void> {
  const current = dingtalkCallbackServer
  dingtalkCallbackServer = null
  dingtalkInboundCount = 0
  if (!current) return
  await current.stop().catch((error) => {
    LogManager.getInstance().warn('[bootstrap] stopping DingTalk callback failed', error)
  })
}

/**
 * inc-32:启动微信公众号回调端点。
 * 配置齐备(enabled + appId + callbackToken + callbackEncodingAesKey)才启动;
 * callbackPort 沿用 inc-26 固定端口语义(0/缺省 = 每次启动自动分配)。
 */
async function startWechatMpCallback(): Promise<void> {
  if (wechatMpCallbackServer) return
  const imConfig = IMConfigStore.getInstance().get('im-wechat')
  const config = resolveWechatMpCallbackConfig(imConfig)
  if (!config || !imConfig) {
    LogManager.getInstance().info('[bootstrap] WechatMp callback disabled or not configured')
    return
  }
  const router = ChannelRouter.getInstance()
  const configuredPort = imConfig.callbackPort
  const listenPort = normalizeCallbackPort(configuredPort)
  if (configuredPort !== undefined && configuredPort !== 0 && listenPort === 0) {
    LogManager.getInstance().warn(
      '[bootstrap] invalid WechatMp callbackPort, falling back to ephemeral port',
      configuredPort,
    )
  }
  const server = new WechatMpCallbackServer({
    pushMessage: (message) => {
      const channel = router.get('im-wechat') as {
        __pushIncoming?: (msg: ChannelMessage) => void
      } | undefined
      if (!channel || typeof channel.__pushIncoming !== 'function') {
        throw new Error('channel im-wechat does not expose an inbound entry point')
      }
      channel.__pushIncoming(message)
      wechatMpInboundCount += 1
    },
    port: listenPort,
  })
  wechatMpCallbackServer = server
  const result = await server.start()
  if (!result.ok) {
    LogManager.getInstance().warn('[bootstrap] WechatMp callback server failed to start', result)
    if (wechatMpCallbackServer === server) wechatMpCallbackServer = null
  }
}

async function stopWechatMpCallback(): Promise<void> {
  const current = wechatMpCallbackServer
  wechatMpCallbackServer = null
  wechatMpInboundCount = 0
  if (!current) return
  await current.stop().catch((error) => {
    LogManager.getInstance().warn('[bootstrap] stopping WechatMp callback failed', error)
  })
}

/**
 * inc-34:启动 WhatsApp 回调端点。
 * 配置齐备(enabled + appSecret + callbackToken)才启动;
 * callbackPort 沿用 inc-26 固定端口语义(0/缺省 = 每次启动自动分配)。
 */
async function startWhatsAppCallback(): Promise<void> {
  if (whatsappCallbackServer) return
  const imConfig = IMConfigStore.getInstance().get('im-whatsapp')
  const config = resolveWhatsAppCallbackConfig(imConfig)
  if (!config || !imConfig) {
    LogManager.getInstance().info('[bootstrap] WhatsApp callback disabled or not configured')
    return
  }
  const router = ChannelRouter.getInstance()
  const configuredPort = imConfig.callbackPort
  const listenPort = normalizeCallbackPort(configuredPort)
  if (configuredPort !== undefined && configuredPort !== 0 && listenPort === 0) {
    LogManager.getInstance().warn(
      '[bootstrap] invalid WhatsApp callbackPort, falling back to ephemeral port',
      configuredPort,
    )
  }
  const server = new WhatsAppCallbackServer({
    pushMessage: (message) => {
      const channel = router.get('im-whatsapp') as {
        __pushIncoming?: (msg: ChannelMessage) => void
      } | undefined
      if (!channel || typeof channel.__pushIncoming !== 'function') {
        throw new Error('channel im-whatsapp does not expose an inbound entry point')
      }
      channel.__pushIncoming(message)
      whatsappInboundCount += 1
    },
    port: listenPort,
  })
  whatsappCallbackServer = server
  const result = await server.start()
  if (!result.ok) {
    LogManager.getInstance().warn('[bootstrap] WhatsApp callback server failed to start', result)
    if (whatsappCallbackServer === server) whatsappCallbackServer = null
  }
}

async function stopWhatsAppCallback(): Promise<void> {
  const current = whatsappCallbackServer
  whatsappCallbackServer = null
  whatsappInboundCount = 0
  if (!current) return
  await current.stop().catch((error) => {
    LogManager.getInstance().warn('[bootstrap] stopping WhatsApp callback failed', error)
  })
}
/** 应用启动入口（main.ts 调用） */
/**
 * inc-239: 发送失败台账持久化挂接(dead letter 跨重启可见 + 可重投; 存储故障非致命)。
 */
function attachSendFailureLedger(): void {
  try {
    ChannelRouter.getInstance().sendGuard.attachLedger(new SendFailureLedgerStore(SendFailureLedgerStore.defaultPath()))
  } catch (e) {
    LogManager.getInstance().warn('[bootstrap] 发送失败台账挂接失败(非致命)', e)
  }
}

/**
 * inc-262: Slack 线程参与持久化挂接(openclaw sent-thread-cache persistent keyed store 等价;
 * 重启保留参与记录 —— bot 线程 stay engaged 跨重启; 存储故障非致命, 发送路径不受影响)。
 */
function attachSlackThreadParticipation(): void {
  try {
    attachSlackThreadParticipationStore(new SlackThreadParticipationStore(SlackThreadParticipationStore.defaultPath()))
  } catch (e) {
    LogManager.getInstance().warn('[bootstrap] 线程参与持久化挂接失败(非致命)', e)
  }
}

/**
 * inc-277: bot 线程所有权持久化挂接(openclaw 三平台线程参与持久状态等价;
 * 重启保留所有权记录 —— bot 线程提及策略事实面跨重启; 存储故障非致命, 回复路径不受影响)。
 */
function attachBotThreadOwnership(): void {
  try {
    attachBotThreadOwnershipStore(new BotThreadOwnershipStore(BotThreadOwnershipStore.defaultPath()))
  } catch (e) {
    LogManager.getInstance().warn('[bootstrap] bot 线程所有权持久化挂接失败(非致命)', e)
  }
}

/**
 * inc-264: 失败通知治理状态持久化挂接(openclaw cron job state 持久化冷却等价;
 * 重启保留冷却窗与连续失败计数 —— 故障持续期重启不再刷屏; 存储故障非致命, 回复路径不受影响)。
 */
function attachFailureNoticeGovernance(): void {
  try {
    attachFailureNoticeGovernanceStore(new FailureNoticeGovernanceStore(FailureNoticeGovernanceStore.defaultPath()))
  } catch (e) {
    LogManager.getInstance().warn('[bootstrap] 失败通知治理持久化挂接失败(非致命)', e)
  }
}
/** inc-242: 死信有界自动重投调度器(全局单例; 合格性由持久台账派生, 重启自然恢复) */
let deadLetterAutoRetry: DeadLetterAutoRetry | null = null

function ensureDeadLetterAutoRetry(): void {
  if (deadLetterAutoRetry !== null) return
  deadLetterAutoRetry = new DeadLetterAutoRetry()
  deadLetterAutoRetry.start(ChannelRouter.getInstance())
}

export function initChannels(): void {
  attachSendFailureLedger()
  attachSlackThreadParticipation()
  attachBotThreadOwnership()
  attachFailureNoticeGovernance()
  ensureDeadLetterAutoRetry()
  registerEnabledChannels()
  ensureBridge()
  startPoller()
  startInboundReceivers()
  refreshFeishuFamilyBotIdentities()
  void enqueueChannelTransition(startWebhookIngress).catch((error) => {
    LogManager.getInstance().warn('[bootstrap] starting IM webhook ingress failed', error)
  })
  void enqueueChannelTransition(startWechatWorkCallback).catch((error) => {
    LogManager.getInstance().warn('[bootstrap] starting WechatWork callback failed', error)
  })
  void enqueueChannelTransition(startFeishuCallback).catch((error) => {
    LogManager.getInstance().warn('[bootstrap] starting Feishu callback failed', error)
  })
  void enqueueChannelTransition(startLarkCallback).catch((error) => {
    LogManager.getInstance().warn('[bootstrap] starting Lark callback failed', error)
  })
  void enqueueChannelTransition(startDingTalkCallback).catch((error) => {
    LogManager.getInstance().warn('[bootstrap] starting DingTalk callback failed', error)
  })
  void enqueueChannelTransition(startWechatMpCallback).catch((error) => {
    LogManager.getInstance().warn('[bootstrap] starting WechatMp callback failed', error)
  })
  void enqueueChannelTransition(startWhatsAppCallback).catch((error) => {
    LogManager.getInstance().warn('[bootstrap] starting WhatsApp callback failed', error)
  })
}

/** 配置变更后的热重载：先停轮询 → 清空旧注册 → 重新注册 → 重启轮询 */
export function refreshChannels(): Promise<void> {
  return enqueueChannelTransition(async () => {
    await stopPoller()
    await stopInboundReceivers()
    await stopWebhookIngress()
    await stopWechatWorkCallback()
    await stopFeishuCallback()
    await stopLarkCallback()
    await stopDingTalkCallback()
    await stopWechatMpCallback()
    await stopWhatsAppCallback()
    const router = ChannelRouter.getInstance()
    for (const meta of router.listMetadata()) router.unregister(meta.id)
    registerEnabledChannels()
    ensureBridge()
    startPoller()
    startInboundReceivers()
    refreshFeishuFamilyBotIdentities()
    await startWebhookIngress()
    await startWechatWorkCallback()
    await startFeishuCallback()
    await startLarkCallback()
    await startDingTalkCallback()
    await startWechatMpCallback()
    await startWhatsAppCallback()
  })
}

/** 应用退出前停止后台轮询 */
export function shutdownChannels(): Promise<void> {
  return enqueueChannelTransition(async () => {
    await stopPoller()
    await stopInboundReceivers()
    await stopWebhookIngress()
    await stopWechatWorkCallback()
    await stopFeishuCallback()
    await stopLarkCallback()
    await stopDingTalkCallback()
    await stopWechatMpCallback()
    await stopWhatsAppCallback()
    InboundBridge.getInstance().stop()
    // inc-242: 停止自动重投扫描(避免后台定时器残留); 复位实例, 重启后可再由 initChannels 拉起
    deadLetterAutoRetry?.stop()
    deadLetterAutoRetry = null
    // inc-337: 退出前即时冲刷台账待决防抖写(避免防抖窗内最后入账丢失)
    AttachDeliveryLedger.flushIfActive()
  })
}

/** 供状态页 / 测试读取当前各通道入站状态 */
export function getInboundStatus(): Record<string, { running: boolean; messages: number; callback?: WechatWorkCallbackServerStatus | FeishuCallbackServerStatus | DingTalkCallbackServerStatus | WechatMpCallbackServerStatus | WhatsAppCallbackServerStatus }> {
  const out: Record<string, { running: boolean; messages: number; callback?: WechatWorkCallbackServerStatus | FeishuCallbackServerStatus | DingTalkCallbackServerStatus | WechatMpCallbackServerStatus | WhatsAppCallbackServerStatus }> = {
    'im-telegram': {
      running: poller?.isRunning() ?? false,
      // 【v4.13】原为硬编码 0 —— TelegramPoller 此前没统计消息数，
      // 面板只能显示「运行中但 0 条」，与事实不符（可能一直在收）。
      messages: poller?.getMessageCount() ?? 0,
    },
  }
  for (const [kind, r] of receivers) {
    out[kind] = {
      running: r.isRunning?.() ?? true,
      messages: r.getMessageCount?.() ?? 0,
    }
  }
  const wechatWorkConfig = IMConfigStore.getInstance().get('im-wechat-work')
  if (resolveWechatWorkCallbackConfig(wechatWorkConfig)) {
    out['im-wechat-work'] = {
      running: wechatWorkCallbackServer?.isRunning() ?? false,
      messages: wechatWorkInboundCount,
      // inc-25:附带回调端点状态(含实际绑定端口与路径),供管理页如实展示回调地址
      ...(wechatWorkCallbackServer ? { callback: wechatWorkCallbackServer.getStatus() } : {}),
    }
  }
  const feishuConfig = IMConfigStore.getInstance().get('im-feishu')
  if (resolveFeishuCallbackConfig(feishuConfig)) {
    out['im-feishu'] = {
      running: feishuCallbackServer?.isRunning() ?? false,
      messages: feishuInboundCount,
      // inc-28:附带回调端点状态(含实际绑定端口与路径),与企微同形状
      ...(feishuCallbackServer ? { callback: feishuCallbackServer.getStatus() } : {}),
    }
  }
  const larkConfig = IMConfigStore.getInstance().get('im-lark')
  if (resolveFeishuCallbackConfig(larkConfig)) {
    out['im-lark'] = {
      running: larkCallbackServer?.isRunning() ?? false,
      messages: larkInboundCount,
      // inc-251:Lark 复用飞书/Lark 族回调端点(同类, im-lark 配置源),与飞书同形状
      ...(larkCallbackServer ? { callback: larkCallbackServer.getStatus() } : {}),
    }
  }

  const dingtalkConfig = IMConfigStore.getInstance().get('im-dingtalk')
  if (resolveDingTalkCallbackConfig(dingtalkConfig)) {
    out['im-dingtalk'] = {
      running: dingtalkCallbackServer?.isRunning() ?? false,
      messages: dingtalkInboundCount,
      // inc-30:附带回调端点状态(含实际绑定端口与路径),与企微/飞书同形状
      ...(dingtalkCallbackServer ? { callback: dingtalkCallbackServer.getStatus() } : {}),
    }
  }
  const wechatMpConfig = IMConfigStore.getInstance().get('im-wechat')
  if (resolveWechatMpCallbackConfig(wechatMpConfig)) {
    out['im-wechat'] = {
      running: wechatMpCallbackServer?.isRunning() ?? false,
      messages: wechatMpInboundCount,
      // inc-32:附带回调端点状态(含实际绑定端口与路径),与企微/飞书/钉钉同形状
      ...(wechatMpCallbackServer ? { callback: wechatMpCallbackServer.getStatus() } : {}),
    }
  }
  const whatsappConfig = IMConfigStore.getInstance().get('im-whatsapp')
  if (resolveWhatsAppCallbackConfig(whatsappConfig)) {
    out['im-whatsapp'] = {
      running: whatsappCallbackServer?.isRunning() ?? false,
      messages: whatsappInboundCount,
      // inc-34:附带回调端点状态(含实际绑定端口与路径),与企微/飞书/钉钉/公众号同形状
      ...(whatsappCallbackServer ? { callback: whatsappCallbackServer.getStatus() } : {}),
    }
  }
  const webhookConfig = IMWebhookConfigStore.getInstance().getRuntimeConfig()
  const webhookStatus = webhookServer?.getStatus()
  for (const channel of webhookConfig.channels) {
    if (!channel.enabled) continue
    out[channel.kind] = {
      running: webhookStatus?.running ?? false,
      messages: webhookMessageCounts.get(channel.kind) ?? 0,
    }
  }
  return out
}

/** 供状态页 / 测试读取当前轮询状态 */
export function getTelegramPollerStatus(): { running: boolean; offset: number; polls: number } {
  return {
    running: poller?.isRunning() ?? false,
    offset: poller?.getOffset() ?? 0,
    polls: poller?.getPollCount() ?? 0,
  }
}

export function getWebhookIngressStatus(): IMWebhookServerStatus {
  if (webhookServer) return webhookServer.getStatus()
  const config = IMWebhookConfigStore.getInstance().getRuntimeConfig()
  return {
    running: false,
    host: config.host,
    port: config.port,
    basePath: config.basePath,
    protocol: config.tlsEnabled ? 'https' : 'http',
    accepted: 0,
    rejected: 0,
  }
}
