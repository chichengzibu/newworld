/**
 * New World - Channel / IMConfigStore (W7.1)
 *
 * 各 IM 通道鉴权信息存储:持久化到 userData/im-config.json.enc(safeStorage 加密)。
 */

import { LogManager } from '../core/LogManager'
import { getHost } from '../platform/runtime'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ChannelKind } from './ChannelTypes'
import {
  SECURE_STORE_SCHEMA_VERSION,
  healthForSecureRead,
  isSecureStorageAvailable,
  readSecureJson,
  writeSecureJson,
} from '../core/secureJsonStore'
import {
  assertPlainRecord,
  sanitizeJsonValue,
  type PersistenceHealth,
} from '../core/persistedJson'
import { migrateLegacyPlaintextFile } from '../core/legacyConfigMigration'
import type { ImplicitMentionsConfig } from './MentionDetection'
import type { SendGovernancePolicy } from './ChannelSendGuard'
import type { FailureNoticeGovernancePolicy } from './FailureNoticeGuard'
import type { GroupMentionPolicy } from './GroupReplyPolicy'

export interface IMConfig {
  channelKind: ChannelKind
  /** 各平台通用字段（通道实际读取的字段） */
  appId?: string
  appSecret?: string
  botToken?: string
  webhookUrl?: string
  /** 通用字段 */
  apiBaseUrl?: string
  accessToken?: string
  accessTokenExpiresAt?: number
  /**
   * 平台特有字段（IM 真连通批次补）。
   * ImManagement 的表单一直用 appKey / corpId / agentId / wxId 等原名保存，
   * 但通道只读 appId / appSecret —— 配置存了却永远不生效。
   * 这里把原名纳入 schema，通道侧按「特有字段 ?? 通用字段」读取，双向兼容：
   * 老配置(appId/appSecret) 与新 UI 配置都能跑。
   */
  appKey?: string
  corpId?: string
  corpSecret?: string
  agentId?: string
  wxId?: string
  signingSecret?: string
  phoneNumberId?: string
  /**
   * 【M4.9 免公网入站字段】
   *   · appToken   —— Slack Socket Mode 的 app-level token（xapp- 开头）。
   *                   与 botToken(xoxb-) 是两个不同的东西，缺了连不上。
   *   · userId     —— Rocket.Chat 的个人用户 id（`X-User-Id` header 用）。
   *   · channelIds —— Rocket.Chat 要监听的房间/私聊 id 列表
   *                   （Rocket.Chat 没有"我所有会话"的聚合接口，必须显式给）。
   *   · inc-36:QQ 机器人 Gateway 入站复用 appId/appSecret(getAppAccessToken 取 token),
   *     apiBaseUrl 可选覆盖默认 https://api.bot.qq.com,见 QQGatewayReceiver。
   */
  appToken?: string
  userId?: string
  channelIds?: string[]
  /**
   * 【inc-326】附件投递允许根 —— [[attach:<path>]] 指令路径根守卫的显式扩展面:
   * 入站媒体根恒在允许列表; 此字段为用户显式追加的多根; 根外路径诚实丢弃。
   */
  attachAllowedRoots?: string[]
  /**
   * 【inc-335】通道级附件自动重试开关三态 —— 缺位(undefined) = 跟随全局开关;
   * true = 强制启用(全局关闭时仍重试); false = 强制停用(全局启用时也不重试)。
   * 消费方: channel.ts resolveAttachAutoRetryEnabled(按台账条目 channelKind 解析)。
   */
  attachAutoRetryEnabled?: boolean
  /**
   * 【inc-339】语音气泡意图门控(openclaw audioAsVoice 等价): true = 非原生 Opus
   * 音频经本地 ffmpeg 转码为飞书语音气泡; 失败/ffmpeg 缺位 → 诚实降级文件发送。
   * 原生 ogg/opus 恒走语音气泡, 无需门控。消费方: FileTransferManager.uploadFeishu。
   */
  audioAsVoice?: boolean
  /**
   * 【inc-23 企业微信回调端点】
   *   · callbackToken          —— 回调 URL 验证 / 消息签名的 token。
   *   · callbackEncodingAesKey —— 43 位 EncodingAESKey(回调消息加密密钥)。
   * enabled + corpId(corpid) + 上述两字段齐全时回调端点才会启动,
   * 见 vendor/WechatWorkCallbackServer。
   * inc-28 起飞书通道复用 callbackToken 作 Verification Token
   * (配置按 channelKind 隔离,两厂商互不影响)。
   * inc-32 起公众号通道复用 callbackToken + callbackEncodingAesKey(安全模式;
   * appId 作 receiveid 校验目标,见 vendor/WechatMpCallbackServer)。
   * inc-34 起 WhatsApp 通道复用 callbackToken 作 Verify Token(GET 验证),
   * appSecret 作 X-Hub-Signature-256 验签密钥,见 vendor/WhatsAppCallbackServer。
   */
  callbackToken?: string
  callbackEncodingAesKey?: string
  /**
   * 【inc-26 企业微信回调固定端口】
   *   · callbackPort —— 回调端点监听端口;0/缺省 = 每次启动由 OS 自动分配(临时),
   *     1-65535 整数 = 固定监听(回调 URL 跨重启稳定);非法值回落自动分配,
   *     见 vendor/WechatWorkCallbackServer 的 normalizeCallbackPort。
   *   · inc-30:钉钉回调复用同一字段(钉钉验签只需 appSecret,无需新增凭证字段)。
   */
  callbackPort?: number
  /**
   * 【inc-28 飞书回调端点】
   *   · callbackEncryptKey —— 飞书开放平台「事件与回调 > 加密策略」Encrypt Key
   *     (事件解密与 X-Lark-Signature 验签用);明文模式仅需 callbackToken。
   * 两字段可单独配置但至少其一非空,且通道 enabled 时端点才启动,
   * 见 vendor/FeishuCallbackServer。
   */
  callbackEncryptKey?: string
  /**
   * 【inc-248】群聊隐式提及开关(openclaw channels.<channel>.implicitMentions 等价,
   * ChannelImplicitMentionsSchema 三可选布尔)。每项缺位 = 允许(replyToBot !== false 语义),
   * 等价 openclaw shipped defaults 全 true; openclaw account/defaults 两层解析本项目无对应物
   * (单账号通道), 偏离如实声明。v1 仅产出 reply_to_bot 种类(Telegram/Discord/Slack),
   * quotedBot/threadParticipation 字段为策略面预留(证据源落地即生效)。
   * 消费方: InboundBridge 经 resolveImplicitMentionDecision(运行时归一经 normalizeImplicitMentionsConfig)。
   */
  implicitMentions?: ImplicitMentionsConfig
  /**
   * 【inc-254】群回复门控开关(openclaw channels.<channel>.requireMention 等价)。
   * true = 群消息检测到提及本 bot 才分派回复回合(直聊永不门控; 平台缺 mention 事实不静默);
   * 缺位/false = 保持逐条回复行为(缺省)。
   * 消费方: InboundBridge 经 resolveGroupReplyDecision(纯函数决策, 取证见 GroupReplyPolicy)。
   * 偏离如实声明: openclaw 另有 account/groups.<chatId> 两层覆盖与缺省随 groupPolicy 准入策略,
   * 本项目单账号通道 + 准入面独立, v1 仅通道级布尔; 每群覆盖已于 inc-275 闭合(groupMentions 字段); account 层覆盖仍无对应物。
   */
  requireMention?: boolean
  /**
   * 【inc-274】bot 线程提及覆盖三态(openclaw requireMentionInBotThreads 契约等价):
   * true = bot 所有权线程仅显式提及有效(隐式提及失效); false = bot 所有权线程免提及;
   * 缺位 = 不覆盖(跟随通道级 requireMention)。所有权事实面 = 本地出站跟踪(BotThreadOwnership,
   * openclaw 根作者判定的参与近似, 偏离如实声明); 消费方 InboundBridge 经 resolveBotThreadMentionPolicy。
   */
  requireMentionInBotThreads?: boolean
  /**
   * 【inc-275】每群提及策略覆盖(openclaw channels.<channel>.groups.<chatId> requireMention 等价):
   * 键 = 会话 ID(trim 非空且 ≤ 200, 原型链键拒收), '*' = 会话通配, 有界 100 条目;
   * 【inc-276】条目携双字段 requireMention / requireMentionInBotThreads(openclaw 群条目继承同字段契约等价),
   * 逐项只收显式布尔, 至少一个显式布尔才写条目(无显式字段的条目不写 —— 空条目无解析面);
   * 级联(字段间不串扰) = 每群覆盖 > 通道级(normalizeGroupMentions 有界归一 + pickGroupScopedBoolean 字段级解析:
   * 精确会话键 > 大小写不敏感会话键 [inc-281] > '*' 通配 > 缺位, 取证见 GroupReplyPolicy)。消费方: InboundBridge 群回复门控 + bot 线程策略
   * (requireMention 基值 + requireMentionInBotThreads 每群 ?? 通道级继承, openclaw feishu group ?? account 等价)。
   * 偏离如实声明: openclaw account 层覆盖本项目无对应物(单账号通道); openclaw 未配置群缺省要求提及,
   * 本项目通道级缺省 false(inc-254 纪律) —— 每群 requireMention=true 可在通道门控关闭时为单群启用门控(超集面)。
   */
  groupMentions?: Record<string, GroupMentionPolicy>
  /**
   * 【inc-278】群消息待处理历史窗口上限(openclaw channels.<channel>.historyLimit ?? messages.groupChat.historyLimit 等价,
   * resolvePromptHistoryLimit 归一: 缺省 50 / 上限 200 / 0 = 禁用)。openclaw 两层配置面(每通道 ?? 全局 groupChat)
   * 本项目仅通道级面(单账号通道, 如实声明)。消费方: InboundBridge(门控静默记录 + 分派侧上下文 + 记录,
   * openclaw chatHistories 等价); 内存态不持久化(openclaw chatHistories 亦进程内 Map, 同构)。
   */
  groupHistoryLimit?: number
  /**
   * 【inc-258/inc-284】回复线程治理开关(openclaw channels.<channel>.replyToMode 等价,
   * 全集 off|first|all|batched —— threads-and-sessions.md 活体取证)。
   * 'off' = 剥离回复元数据(replyToMessageId/threadId/rootMessageId 不携带, 顶层发送;
   * ack/typing 不受影响 —— 反应级独立参照); 'all' = 正常携带(缺省, 保持既有行为)。
   * 【inc-284】first/batched 单次模式接受: 本项目每事件单回复, 每回合唯一回复即首个回复,
   * 单次与 all 可观测等价(接受 = 配置面忠实, 外部配置携 first/batched 不再被静默改写;
   * 折叠声明与规划器 backlog 见 ReplyToMode.ts 头注)。未知值诚实回落 'all'(resolveReplyToMode 归一)。
   * 消费方: InboundBridge 同通道回复路径 + IPC channel:send 显式回复参照治理
   * (openclaw off 亦禁用显式 [[reply_to_*]] 参照纪律等价; 调研文档 inc-284)。
   */
  replyToMode?: 'off' | 'first' | 'all' | 'batched'
  /**
   * 【inc-258/inc-284】每会话类型覆盖(openclaw replyToModeByChatType 等价) —— 优先序:
   * replyToModeByChatType[chatType] ?? replyToMode ?? 'all'(每 chat-type 覆盖通道缺省)。
   * 主动发送路径(IPC channel:send)无 conversationType, 仅通道级生效(如实声明)。
   */
  replyToModeByChatType?: { direct?: 'off' | 'first' | 'all' | 'batched'; group?: 'off' | 'first' | 'all' | 'batched' }
  /**
   * 【inc-261】发送失败治理参数(每通道可配, ChannelSendGuard 策略面消费)。
   * failureThreshold = 连续失败达此次数后臂冷却(缺省 3); cooldownMs = 冷却时长 ms(缺省 60_000)。
   * 消费方: ChannelRouter.register 经 normalizeSendGovernance 有界归一(阈值 1..100, 冷却 0..1h,
   * 非法字段逐项丢弃回落缺省)后 setChannelPolicy; channel-config:save → refreshChannels 热更新跟随;
   * unregister 清除策略(重注册按当时配置重新应用)。openclaw active-memory circuitBreakerCooldownMs
   * resolveIntegerOption 有界配置纪律等价(偏离如实声明: openclaw 无每通道出站发送冷却可配项,
   * 本面为出站发送路径自身的治理配置化; maxLedgerEntries 维持 guard 级常量, 台账全通道共享)。
   */
  sendGovernance?: SendGovernancePolicy
  /**
   * 【inc-263】失败通知治理参数(每通道可配, FailureNoticeGuard 策略面消费)。
   * policy = 'always'(缺省, 指纹去重通知) / 'once'(每 scope 窗内至多一条) / 'silent'(永不通知, 事件照常发布);
   * cooldownMs = 同 scope + 同指纹两次通知最小间隔(缺省 1h = openclaw failure-alerts
   * DEFAULT_FAILURE_ALERT_COOLDOWN_MS 等价, 可配至 7 天(inc-266 上限); telegram-error-policy 族缺省 4h
   * 偏离如实声明; 同因静默窗实际取 max(24h, 本值) —— 至多每日提醒一次);
   * afterFailures = 连续失败达此次数才通知(缺省 1, openclaw after 等价)。
   * 【inc-268】overrides = 每会话覆盖(「会话 → 覆盖项」映射; openclaw telegram errorPolicy 层叠等价):
   * 键 = 会话目标(to, trim 非空且 ≤ 200, 原型链键拒收), '*' = 会话通配回落, 有界 100 条目;
   * 解析级联 = 精确会话键 > '*' > 通道级字段 > 缺省值(resolveFailureNoticeGovernanceFor);
   * 【inc-272】覆盖项可携带 topics 子表(话题级覆盖, openclaw topics 字段合并纪律等价): 传入 threadId 时
   * 话题合并字段 > 会话条目字段 > 通道级 > 缺省。
   * 消费方: InboundBridge 生成失败 / 发送失败回执路径(normalizeFailureNoticeGovernance 有界归一,
   * 非法字段逐项丢弃回落缺省); 治理状态经 FailureNoticeGovernanceStore 快照持久化(inc-264, 跨重启水合;
   * 存储引擎与 openclaw cron job state 的偏离如实声明)。
   */
  failureNoticeGovernance?: FailureNoticeGovernancePolicy  /** 元信息 */
  enabled: boolean
  updatedAt: number
}

/**
 * IMConfigStore: 各 IM 通道鉴权信息存储
 * 持久化到 userData/im-config.json.enc(safeStorage 加密)
 * 提供 get(key) / set(key, config) / list() / remove(key)
 */
export class IMConfigStore {
  private static instance: IMConfigStore
  private log = LogManager.getInstance()
  private storePath: string
  private configs: Map<string, IMConfig> = new Map()
  private writeBlocked = false
  private health: PersistenceHealth | null = null

  private constructor() {
    this.storePath = path.join(getHost().getPath('userData'), 'im-config.json.enc')
    this.loadFromDisk()
  }

  public static getInstance(): IMConfigStore {
    if (!IMConfigStore.instance) IMConfigStore.instance = new IMConfigStore()
    return IMConfigStore.instance
  }

  get(channelKind: ChannelKind): IMConfig | undefined {
    return this.configs.get(channelKind)
  }

  set(channelKind: ChannelKind, patch: Partial<IMConfig>): void {
    const existing = this.configs.get(channelKind) ?? {
      channelKind,
      enabled: false,
      updatedAt: Date.now(),
    }
    const next: IMConfig = { ...existing, ...patch, channelKind, updatedAt: Date.now() }
    this.configs.set(channelKind, next)
    this.persistToDisk()
    this.log.info(`IMConfigStore: ${channelKind} config updated`)
  }

  list(): IMConfig[] {
    return [...this.configs.values()]
  }

  remove(channelKind: ChannelKind): boolean {
    const ok = this.configs.delete(channelKind)
    if (ok) this.persistToDisk()
    return ok
  }

  private loadFromDisk(): void {
    if (!isSecureStorageAvailable()) {
      this.log.warn('IMConfigStore: safeStorage encryption not available, using plaintext fallback')
    }

    const result = readSecureJson(this.storePath, SECURE_STORE_SCHEMA_VERSION, 'channels')
    this.health = healthForSecureRead(this.storePath, SECURE_STORE_SCHEMA_VERSION, result)
    if (result.kind === 'missing') {
      this.migrateFromLegacyPlaintext()
      return
    }
    if (result.kind === 'future-schema' || result.kind === 'unreadable') {
      this.writeBlocked = true
      this.log.error('IMConfigStore: configuration is protected and will not be overwritten', this.health)
      return
    }
    if (result.kind === 'corrupt') {
      this.configs.clear()
      this.log.error('IMConfigStore: corrupt configuration was preserved; starting empty', this.health)
      return
    }

    try {
      const arr = this.normalizeConfigs(result.value, 'IM 通道配置')
      this.configs.clear()
      for (const c of arr) this.configs.set(c.channelKind, c)
      if (result.kind === 'legacy' || result.kind === 'plaintext-legacy') {
        this.persistToDisk()
      }
    } catch (error) {
      this.configs.clear()
      this.writeBlocked = true
      this.health = {
        status: 'protected',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.error('IMConfigStore: invalid configuration was protected', error)
    }
  }

  private migrateFromLegacyPlaintext(): void {
    const result = migrateLegacyPlaintextFile<IMConfig>({
      legacyPath: path.join(getHost().getPath('userData'), 'im-config.json'),
      storePath: this.storePath,
      schemaVersion: SECURE_STORE_SCHEMA_VERSION,
      label: 'IMConfigStore',
      log: this.log,
      normalize: (raw) => this.normalizeConfigs(raw, '旧版 IM 通道配置'),
      apply: (items) => {
        for (const c of items) this.configs.set(c.channelKind, c)
      },
      persist: () => this.persistToDisk(),
    })
    if (result.kind === 'absent') return
    this.health = result.health
    if (result.kind === 'protected') this.writeBlocked = true
  }

  private persistToDisk(): void {
    if (this.writeBlocked) {
      throw new Error('IM 通道配置由更高版本或不可读环境保护，当前版本不会覆盖该文件')
    }
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true })
      writeSecureJson(
        this.storePath,
        SECURE_STORE_SCHEMA_VERSION,
        'channels',
        [...this.configs.values()],
      )
    } catch (e) {
      this.health = {
        status: 'write-error',
        filePath: this.storePath,
        schemaVersion: SECURE_STORE_SCHEMA_VERSION,
        error: e instanceof Error ? e.message : String(e),
        detectedAt: Date.now(),
      }
      this.log.warn('IMConfigStore: persist failed', e)
      throw e
    }
  }

  private normalizeConfigs(configs: unknown, label: string): IMConfig[] {
    if (!Array.isArray(configs)) throw new Error(`${label}必须是数组`)
    const kinds = new Set<string>()
    return configs.map((raw, index) => {
      assertPlainRecord(raw, `${label}[${index}]`)
      if (typeof raw.channelKind !== 'string' || !raw.channelKind.trim()) {
        throw new Error(`${label}[${index}].channelKind 非法`)
      }
      if (kinds.has(raw.channelKind)) {
        throw new Error(`${label}包含重复通道: ${raw.channelKind}`)
      }
      kinds.add(raw.channelKind)
      return sanitizeJsonValue(raw, `${label}[${index}]`) as unknown as IMConfig
    })
  }

  public getPersistenceHealth(): PersistenceHealth | null {
    return this.health ? { ...this.health } : null
  }
}
