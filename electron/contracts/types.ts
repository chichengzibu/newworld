/**
 * New World - 能力域间契约(W3 骨架)
 *
 * 域间所有通信必须经过 Capability interface,不允许直接跨域调用内部方法。
 * 本文件只定义接口,实现由各域在 W5-W12 提供。
 */

/**
 * 能力(Capability):域内对外暴露的最小可执行单元
 */
export interface Capability {
  /** 能力唯一 id(域内唯一,推荐格式 `<domain>:<verb>`) */
  id: string
  /** 人类可读名(用于 UI 展示) */
  displayName: string
  /** 描述(LLM tool 描述,200 字内) */
  description: string
  /** 执行函数(参数和返回由各 capability 自定义) */
  execute: (args: Record<string, unknown>, ctx: ExecutionContext) => Promise<unknown>
  /** 子能力(嵌套) */
  capabilities?: readonly Capability[]
}

/**
 * 执行上下文(由 CapabilityRegistry 注入)
 */
export interface ExecutionContext {
  /** 当前会话 id(可选) */
  conversationId?: string
  /** 当前用户 id(可选) */
  userId?: string
  /** 权限 token(可选,未设置时 CapabilityRegistry 兜底拒绝) */
  permissionToken?: string
  /** 链路追踪 span(W7 之后填充) */
  trace?: { spanId: string; parentSpanId?: string }
}

/**
 * 域(Domain):一组 Capability 的容器
 */
export interface Domain {
  /** 域 id,与 AGENT_DOMAIN.id 对齐 */
  id: string
  /** 人类可读名 */
  displayName: string
  /** 描述(用于 Insights 页/About 页) */
  description: string
  /** 当前域版本(语义化版本) */
  version: string
  /** 本域暴露的全部 Capability */
  capabilities: readonly Capability[]
  /** 依赖的其他域 id(启动顺序依据) */
  dependencies: readonly string[]
}

/**
 * Agent 域入口(参考 spec 段 4 "关键接口签名")
 */
export interface AgentBrain {
  think(ctx: AgentContext): Promise<Decision>
  call(tool: ToolCall): Promise<ToolResult>
  spawn(subtask: SubTask): Promise<SubAgent>
  checkpoint(): Promise<string>
  restore(id: string): Promise<void>
}

/**
 * Memory 域入口(参考 spec 段 4)
 */
export interface HermesMemory {
  recall(query: string, opts?: RecallOptions): Promise<Memory[]>
  store(memory: Memory): Promise<void>
  curate(): Promise<CuratorReport>
  evolve(): Promise<EvolutionReport>
}

/**
 * Skill 域入口(参考 spec 段 4)
 */
export interface Skill {
  name: string
  signature: string
  execute(input: SkillInput, ctx: SkillContext): Promise<SkillOutput>
}

/**
 * 出站回执(inc-288, openclaw MessageReceipt.platformMessageIds 全集等价) —— 通道回报的逐块平台消息 id
 *  (发送序; 块为单逻辑发送的有序平台消息)。主 id = platformMessageIds[0](归一去重后首个,
 *  openclaw primaryPlatformMessageId 等价); 聚合纪律见 electron/channel/MessageReceipt.ts。
 *  无法回报 id 的通道如实返回 undefined(hasProviderIdentity 纪律: 无身份不回执)。
 */
export interface ChannelSendReceipt {
  platformMessageIds: readonly string[]
}

/**
 * Channel 域入口(参考 spec 段 4)
 */
export interface Channel {
  id: string
  /** 出站发送(inc-285 → inc-288, openclaw MessageReceipt 全集融合等价) —— 返回本次发送的回执:
   *  逐块平台消息 id(发送序; 多块发送回报全部块 id, 主 id = platformMessageIds[0] 归一后首个,
   *  openclaw platformMessageIds 全集等价; inc-285 仅回报首块, inc-288 起全集);
   *  无法回报 id 的平台如实返回 undefined(openclaw hasProviderIdentity 纪律: 无身份不回执, 不编造)。 */
  send(msg: ChannelMessage): Promise<ChannelSendReceipt | undefined>
  onMessage(handler: MessageHandler): Disposable
  healthCheck(): Promise<ChannelHealth>
  /** 输入状态指示器(inc-243, openclaw typing-lifecycle 等价) —— 可选能力: 无原生原语的平台不实现。
   *  'start' 触发平台 typing 指示器(Telegram sendChatAction typing / Discord POST /channels/{id}/typing);
   *  'stop' 在无停止原语的平台为 no-op(指示器自然过期, 只停刷新)。ref = 会话参照(同 msg.to)。
   *  【inc-249】msgRef = 入站平台消息 id —— 飞书 typing = 给入站消息加 "Typing" 反应, 需消息级参照
   *  (openclaw typingTargetMessageId 等价); 不需消息参照的平台忽略之。
   *  生命周期纪律(失败跳闸 + TTL + in-flight 门)由 TypingIndicator 统一治理, 失败非致命。 */
  typing?(action: 'start' | 'stop', ref: string, msgRef?: string): Promise<void>
  /** 消息反应(inc-244 → inc-296, openclaw ack-reactions 原语等价) —— 可选能力: 无原生原语的平台不实现。
   *  'add' 给消息附加 emoji(Telegram setMessageReaction / Discord PUT reactions/@me);
   *  纯数字 emoji 由 Telegram 判别为 custom_emoji_id(inc-296, openclaw 数字判别纪律等价);
   *  'remove' 移除(Telegram 无逐 emoji 移除原语 → 空列表整体清除, 语义差异如实; Discord DELETE 该 emoji 自己的反应)。
   *  失败经调用方治理(ack 句柄 Promise<boolean> + 非致命纪律), 本原语失败抛错。 */
  reaction?(action: 'add' | 'remove', ref: ChannelReactionRef): Promise<void>
  /** 未知发送对账（inc-282, openclaw delivery-queue-recovery 重投前对账门等价）—— 可选能力: 无法自证投递的平台不实现。
   *  对账语义: 上一次发送尝试留下投递身份且确定性非 definitely-not-delivered 时, 人工重投前先问本钩子
   *  原消息是否已实际到达平台; sent + messageId = 证明已投递(调用方终结条目不再重投; duplicated = 同身份重复投递, 投递事实仍成立);
   *  unresolved = 无法判定(调用方按原失败路径继续重投)。对账异常抛错, 调用方非致命治理。 */
  reconcileUnknownSend?(params: {
    deliveryIdentity: string
    channelId: string
    threadTs?: string
    /** 原发送失败时刻（ms）—— 对账历史扫描窗锚点 */
    sentAt: number
  }): Promise<
    | { status: 'sent'; messageId: string; duplicated?: boolean }
    | { status: 'unresolved'; error: string }
  >
  /** 会话允许反应预取（inc-295, openclaw resolveTelegramAllowedReactions 融合等价）—— 可选能力: 无预取原语的平台不实现。
   *  返回该会话当前允许的反应 emoji 全集(归一后字符串, 去重保序); undefined = 平台未回报(未知, 不编造);
   *  抛错 = 平台事实(调用方诚实透传)。消费面: 反应操作前过滤不可用 emoji(点击前已知, 而非点了才被拒)。
   *  仅 Telegram 实现(getChat available_reactions; Discord/Slack/飞书族无允许集原语,
   *  inc-298 活体取证 allowed_reactions 0 命中, supported=false 诚实缺位); custom_emoji 以 custom:<id> 标记回传(inc-296,
   *  消费面剥离前缀按原始 id 提交, Telegram reaction 纯数字判别为 custom_emoji_id)。 */
  allowedReactions?(chatRef: string): Promise<readonly string[] | undefined>
  /** 【inc-292】逐块断点续投能力 —— 可选声明: 出站文本经确定性分块(MessageChunker)的通道声明 true。
   *  重投面以台账部分失败证据(sentChunks 计数)携带 ChannelMessage.resumeAfterChunks 跳过已投递前缀块,
   *  不重复投递已到达平台的块(超越 openclaw final-text-replay 全量回放面)。
   *  未声明的通道不接收断点参数(调用方诚实回落全量回放, opt-in 消费纪律同 reaction/typing)。 */
  readonly supportsChunkResume?: boolean
  /** 【inc-299】消息反应读取原语(审计留痕面, openclaw fetchReactionsDiscord/listReactionsFeishu 融合等价) —— 可选能力: 无枚举原语的平台不实现。
   *  includeOperators(inc-300) = opt-in 操作者明细: 缺省/false 仅存量盘点; true = 逐反应拉操作者(用户列表 N+1 成本,
   *  消费面封顶纪律见各实现声明); 实现可忽略该参数(飞书族操作者逐实例自带, 无额外成本)。
   *  Telegram Bot API 无反应枚举原语 / Slack 无 get-reactions 端点(反应随消息体携带) → 不实现, IPC 诚实 supported=false。
   *  返回数组(空数组 = 平台明确回报无反应, 诚实空集); 抛错 = 平台事实(调用方诚实透传)。 */
  listMessageReactions?(params: { chatRef: string; messageRef: string; includeOperators?: boolean }): Promise<readonly ChannelReactionSummary[]>
  /** 【inc-301】移除本 bot 全部反应(组合原语, openclaw removeOwnReactionsDiscord 融合等价) —— 可选能力: 无枚举或逐 emoji 移除原语的平台不实现。
   *  语义: 移除该消息上由本 bot 附加的全部反应(平台原生形态标识符数组回报移除清单)。
   *  Telegram 不实现 —— reaction('remove') 原语本身即整体清除(reaction:[] 空列表), 语义已覆盖(如实声明);
   *  Slack/飞书族无对应组合原语(未取证/无枚举) → 不实现, IPC 诚实 supported=false。
   *  抛错 = 平台事实(调用方诚实透传)。 */
  removeOwnMessageReactions?(params: { chatRef: string; messageRef: string }): Promise<readonly string[]>
  /** 【inc-302】消息动作面(PROVIDER_WRITE 治理) —— 可选能力组: 无对应原语的平台不实现。
   *  editMessage: 修改平台侧已发消息文本(Discord PATCH content / Telegram editMessageText);
   *  deleteMessage: 删除消息(不可逆, 消费面确认门禁);
   *  setPinned: 置顶/取消置顶(Discord PUT/DELETE pins / Telegram pinChatMessage/unpinChatMessage)。
   *  四平台全动作实现: Discord + Telegram + Slack + 飞书族(edit/delete/pin 全量, 活体取证在案)。
   *  抛错 = 平台事实(调用方诚实透传)。 */
  editMessage?(params: { chatRef: string; messageRef: string; text: string }): Promise<void>
  deleteMessage?(params: { chatRef: string; messageRef: string }): Promise<void>
  setPinned?(params: { chatRef: string; messageRef: string; pinned: boolean }): Promise<void>
  /** 【inc-306】置顶存量盘点(openclaw listPinsDiscord/listPinsFeishu/listSlackPins 融合等价) —— 可选能力: 无枚举原语的平台不实现。
   *  Telegram Bot API 无置顶枚举方法(pin/unpin 有, list 无) → 不实现, IPC 诚实 supported=false。
   *  返回数组(空数组 = 平台明确回报无置顶, 诚实空集); 抛错 = 平台事实(调用方诚实透传)。 */
  listPinnedMessages?(params: { chatRef: string }): Promise<readonly ChannelPinnedMessage[]>
  /** 【inc-307 → inc-310】入站反应事件订阅(openclaw message_reaction / DiscordReactionListener / Slack reaction / 飞书 reaction 事件绑定融合等价) —— 现全 IM 平台达成(Telegram / Discord / Slack / 飞书族)。
   *  平台事实: Telegram 仅对 bot 自己发送的消息投递 message_reaction(Bot API 约束); Discord 需 GUILD/DIRECT_MESSAGE_REACTIONS intent(inc-308 已扩);
   *  Slack 需 App 订阅 reaction_added/reaction_removed 事件(inc-309);
   *  飞书需事件订阅 im.message.reaction.created_v1/deleted_v1(inc-310, 回调端点需公网暴露);
   *  企微/QQ 无对应事件面取证(诚实缺位)。 */
  onInboundReaction?(handler: (ev: ChannelInboundReactionEvent) => void): Disposable
  /** 【inc-307 → inc-311】近期入站反应事件留痕(IPC 读取面) —— 持久化快照(persistedJson 原子写, 跨重启保留, 有界 200);
   *  limit 正整数取最近 N 条(缺省全量 ≤ 台账上限 200)。 */
  recentReactionEvents?(limit?: number): readonly ChannelInboundReactionEvent[]
  /** 【inc-316】入站置顶事件订阅(openclaw monitor/events.ts pin_added/pin_removed 订阅等价) —— 现仅 Slack 取证达成;
   *  Slack 需 App 订阅 pin_added/pin_removed 用户事件; 其它平台无对应入站事件(诚实缺位)。 */
  onInboundPinEvent?(handler: (ev: ChannelInboundPinEvent) => void): Disposable
  /** 【inc-316】近期入站置顶事件留痕(IPC 读取面) —— 持久化快照(persistedJson 原子写, 跨重启保留, 有界 200);
   *  limit 正整数取最近 N 条(缺省全量 ≤ 台账上限 200)。 */
  recentPinEvents?(limit?: number): readonly ChannelInboundPinEvent[]
}

/** 消息反应参照(inc-244) */
export interface ChannelReactionRef {
  /** 会话参照(Telegram chat_id / Discord channel id) */
  chatRef: string
  /** 平台消息 id(ChannelMessage.providerMessageId) */
  messageRef: string
  /** emoji */
  emoji: string
}

/** 反应操作者(inc-299) —— 平台侧操作者事实(openclaw feishu operator 等价); 平台不回报者不编造 */
export interface ChannelReactionOperator {
  /** 平台侧操作者 id(缺位如实回报空串, 不编造) */
  id: string
  /** 操作者类型(openclaw operatorType 等价: app / user / unknown 不可识别) */
  kind: 'app' | 'user' | 'unknown'
  /** 显示名(inc-300, openclaw DiscordReactionUser.tag 融合等价) —— 平台可回报者(Discord username[/#discriminator]); 缺位 = 平台未回报, 不编造 */
  name?: string
}

/**
 * 消息反应读取摘要(inc-299, 审计留痕面, openclaw fetchReactionsDiscord/listReactionsFeishu 融合等价)。
 * emoji 保持平台原生形态(emoji 字形 / Discord name:id / 飞书 emoji_type 枚举)—— 不强行归一形态;
 * operators 缺位 = 平台未回报或调用方未 opt-in(includeOperators, inc-300: Discord 用户列表 N+1 封顶消费, 缺省不拉)。
 */
export interface ChannelReactionSummary {
  /** 反应标识(平台原生形态) */
  emoji: string
  /** 平台侧该反应实例计数(count) */
  count: number
  /** 操作者明细(平台可回报者; 缺位 = 未回报, 不编造) */
  operators?: readonly ChannelReactionOperator[]
}

/** 【inc-307】入站反应事件(入站反应事件面, openclaw message_reaction 事件绑定融合等价)。
 *  added/removed 为本次快照差分键: emoji 原字面 或 custom:<id>(与 allowedReactions 口径一致, inc-296);
 *  平台不回报者(operatorId/atMs)不编造(缺位字段如实缺位)。 */
export interface ChannelInboundReactionEvent {
  /** 会话参照(Telegram chat_id) */
  chatRef: string
  /** 被反应的消息 id */
  messageRef: string
  /** 反应操作者 user id —— 平台未回报者缺位不编造 */
  operatorId?: string
  /** 本次新增的反应键(emoji 原字面 / custom:<id>) */
  added: readonly string[]
  /** 本次移除的反应键(同键口径) */
  removed: readonly string[]
  /** 平台事件时间(Unix 秒 ×1000) —— 缺位/非法如实缺位 */
  atMs?: number
}

/** 【inc-316】入站置顶事件(Slack pin_added/pin_removed 融合等价; 审计语义留痕) —— 平台不回报者不编造 */
export interface ChannelInboundPinEvent {
  /** 会话参照(平台原生形态: Slack channel_id) */
  chatRef: string
  /** 被置顶/取消置顶的消息 id(平台原生形态: Slack message ts) */
  messageRef: string
  /** 操作者(平台侧 id; 缺位 = 平台未回报, 不编造) */
  operatorId?: string
  /** 方向(pinned = pin_added / unpinned = pin_removed) */
  action: 'pinned' | 'unpinned'
  /** 条目类型(平台原生形态: Slack item.type message/file 等; 缺位不编造) */
  itemType?: string
  /** 平台事件时间(Slack event_ts 秒 ×1000) —— 缺位/非法如实缺位 */
  atMs?: number
}

/** 【inc-306】置顶消息条目(置顶存量盘点面) —— 平台侧置顶事实; 平台不回报者不编造(缺位字段如实缺位) */
export interface ChannelPinnedMessage {
  /** 平台消息 id(平台原生形态: Discord message id / Slack ts / 飞书 message_id) */
  messageRef: string
  /** 置顶操作者(平台侧 id; 缺位 = 平台未回报, 不编造) */
  pinnedBy?: string
  /** 置顶时间(毫秒时间戳; 缺位 = 平台未回报, 不编造) */
  pinnedAtMs?: number
}

/**
 * P7 Sandbox 域入口(参考 spec 段 4)
 */
export interface Sandbox {
  execute(cmd: string, opts?: ExecOptions): Promise<ExecResult>
  preview(): Promise<PreviewURL>
  stop(): Promise<void>
  audit(): Promise<AuditEntry[]>
}

/**
 * Connector 域入口(参考 spec 段 4)
 */
export interface Connector {
  id: string
  execute(intent: ConnectorIntent, ctx: ConnectorContext): Promise<ConnectorResult>
}

// ============ 类型占位(后续 W4-W12 填充) ============

export interface AgentContext { conversationId?: string; [k: string]: unknown }
export interface Decision { action: 'think' | 'call' | 'spawn' | 'stop' | 'reply'; payload: unknown }
export interface ToolCall { name: string; args: Record<string, unknown> }
export interface ToolResult { ok: boolean; data?: unknown; error?: string }
export interface SubTask { instruction: string; parentTaskId?: string }
export interface SubAgent { id: string; brain: AgentBrain }
export interface RecallOptions { topK?: number; minScore?: number }
export interface Memory { id: string; content: string; score?: number; createdAt: number }
export interface CuratorReport {
  removed: number
  promoted: number
  /** 使用反馈修正上调条数（长期记忆闭环 v1，旧实现可省略） */
  boosted?: number
  /** 使用反馈修正冷却条数（长期记忆闭环 v1，旧实现可省略） */
  cooled?: number
}
export interface EvolutionReport {
  newMemories: number
  mutated: number
  /** 语义归并条数（长期记忆闭环 v2；词面归并与强化计入 mutated，旧实现可省略） */
  semanticMerged?: number
}
export interface SkillInput { [k: string]: unknown }
export interface SkillContext { userId?: string; permissionToken?: string }
export interface SkillOutput { ok: boolean; data?: unknown; error?: string }
/** 入站媒体事实(inc-321; openclaw FeishuMediaInfo 融合等价 + 资源键扩展)—— 入站产出, 出站不携带 */
export interface InboundMediaInfo {
  /** 媒体种类(openclaw resolveFeishuMediaKind 等价: image/document/audio/video) */
  kind: 'image' | 'document' | 'audio' | 'video'
  /** Provider 资源键(下载侧参照; 不可解析时诚实缺位 —— openclaw 无键降级等价) */
  key?: string
  /** 原始文件名(事件载荷 file_name; 缺位诚实缺位) */
  fileName?: string
  /** 下载持久化后的本地路径(未下载/下载失败诚实缺位 —— 下载侧待持久化目录接线, inc-322) */
  path?: string
  /** 资源 Content-Type(下载后存在) */
  contentType?: string
}
/**
 * 通道消息。
 *
 * 【M3-F 补】`from` / `subject` 是 IMMessageStore 一直在用的字段
 * (按发送者过滤、按标题加权检索),但契约里没声明 → 4 处类型错误。
 * 契约漏字段比代码写错更隐蔽:运行时一切正常,只有类型系统在报。
 */
export interface ChannelMessage {
  to: string
  /** 发送方 id —— 供「按发送者过滤」用 */
  from?: string
  text?: string
  /** 入站到达时刻(毫秒 epoch) —— ChannelRouter 单点收口盖印(inc-230, openclaw admitted-message 时间等价); 出站消息不携带 */
  receivedAt?: number
  /** Provider 上报的发送者 UTC 偏移(分钟, inc-238; QQ RFC3339 timestamp 尾部偏移) —— 信封发送者时区渲染元数据(readSenderArrival 等价); 出站消息不携带 */
  senderUtcOffsetMinutes?: number
  /** 平台消息 id(inc-244; Telegram message_id / Discord message id) —— 主平台消息 id(回执 platformMessageIds[0]);
   *  出站消息发送时不携带; inc-285 起出站台账记录由 ChannelRouter 回填通道回报的平台消息 id
   *  (openclaw primaryPlatformMessageId 等价, 消息查看器快速回复可参照出站消息) */
  providerMessageId?: string
  /** 平台消息 id 全集(inc-288; 逐块平台 id, 发送序) —— 出站台账记录由 ChannelRouter 经回执聚合回填
   *  (openclaw platformMessageIds 全集等价); providerMessageId = 主 id(首块), 二者同源同存;
   *  无法回报 id 的通道二者均诚实缺位 */
  providerMessageIds?: string[]
  /** 引用回复目标消息 id(inc-253, openclaw defaultReplyTargetMessageId 等价) —— 出站消息携带(入站不产出); 飞书/Lark 族发送编排经 reply 端点引用回复, 目标撤回回落直发 */
  replyToMessageId?: string
  /** 原生引用文本(inc-279, openclaw native-quote.ts buildTelegramNativeQuoteCandidate 等价) —— 出站消息携带(入站不产出);
   *  入站原文前缀截断 1024 UTF-16 码元(引用为目标消息文本的前缀, position 恒 0); 仅 Telegram 消费
   *  (sendMessage reply_parameters.quote), 其余平台如实忽略(opt-in 消费纪律) */
  replyQuoteText?: string
  /** 引用起始位置(恒 0 —— 前缀引用纪律, openclaw native-quote.ts position 纪律等价) —— 出站消息携带;
   *  仅 Telegram 消费(reply_parameters.quote_position) */
  replyQuotePosition?: number
  /** 线程锚点(inc-256, openclaw monitor.message-handler.ts root_id/thread_id 等价) —— 入站可产出(飞书话题/线程事件: root_id 优先 thread_id 兜底); 出站可携带(飞书族 reply_in_thread 钉住 + 线程回复不回落顶层); 其余平台暂不产出/不消费(如实) */
  threadId?: string
  /** 跨尝试投递身份（inc-283, openclaw deliveryIntentId/queueId 稳定复用等价）—— 出站可携带;
   *  具备对账能力的通道(重投对账门)在重投回放时以其为本次尝试投递身份, 保证多次尝试的标记
   *  同身份可合并对账; 不具备该能力的通道如实忽略(opt-in 消费纪律, replyQuoteText 同构);
   *  常规发送不携带(通道内部自生身份)。 */
  deliveryIdentity?: string
  /** 逐块断点续投序数（inc-292）—— 仅重投携带: 前 N 块已证明投递, 通道跳过前 N 块不再发送;
   *  仅声明 supportsChunkResume 的通道消费(其余通道如实忽略, opt-in 消费纪律, deliveryIdentity 同构);
   *  常规发送不携带。 */
  resumeAfterChunks?: number
  /** 话题根锚点(inc-257, openclaw message-send.ts create 分支 root_id + reply-dispatcher.ts rootId 等价) —— 入站可产出(飞书话题事件 root_id, 原生 om_ id, 区别于 threadId 之 thread_id 兜底); 出站可携带(飞书族直发话题钉住 root_id + 线程回复撤回话题锚定回落); 其余平台暂不产出/不消费(如实) */
  rootMessageId?: string
  /** 会话类型(inc-244; Telegram chat.type private→direct, group/supergroup/channel→group; Discord guild_id 有→group, 无/null→direct) —— ack 反应门控元数据; 出站消息不携带 */
  conversationType?: 'direct' | 'group'
  /** mention 事实(inc-245; openclaw InboundMentionFacts 等价) —— wasMentioned: 平台证据表明本消息 @ 了本 bot(Discord 含 @everyone, 作者非 bot 由接收端过滤保证); 出站消息不携带 */
  wasMentioned?: boolean
  /** canDetectMention(inc-245) —— 平台侧具备 mention 检测所需身份(Telegram getMe / Discord READY botUserId); 缺位则群消息不 ack(保守如实) */
  canDetectMention?: boolean
  /** implicitMentionKinds(inc-247; openclaw InboundMentionFacts.implicitMentionKinds 等价) —— 隐式提及证据种类(v1 仅产出 reply_to_bot: 群内回复 bot 消息); 策略层 allowlist 过滤后合入 effectiveWasMentioned; 出站消息不携带 */
  implicitMentionKinds?: readonly string[]
  /** 标题/主题 —— 检索时权重更高(命中 +2) */
  subject?: string
  /** 入站媒体事实(inc-321; openclaw FeishuMediaInfo 融合等价)—— 入站产出
   * (飞书 image/file/audio/video/media 直连消息与 post 内嵌附件), 出站不携带;
   * 纯媒体消息 text 诚实缺位(消息台账仍记录 —— 消息查看器可见;
   * inc-324 起 InboundBridge 消费本字段: 事实行进理解提示, 已下载图片走视觉路径) */
  media?: InboundMediaInfo[]
  attachments?: unknown[]
}
export type MessageHandler = (msg: ChannelMessage) => void | Promise<void>
export interface Disposable { dispose(): void }
export interface ChannelHealth { healthy: boolean; latencyMs?: number; error?: string }
export interface ExecOptions { cwd?: string; env?: Record<string, string>; timeoutMs?: number }
export interface ExecResult { exitCode: number; stdout: string; stderr: string; durationMs: number }
export interface PreviewURL { url: string; port: number; expiresAt: number }
export interface AuditEntry { ts: number; action: string; args?: unknown; result?: 'ok' | 'denied' | 'error' }
export interface ConnectorIntent { verb: string; args: Record<string, unknown> }
export interface ConnectorContext { userId?: string; permissionToken?: string }
export interface ConnectorResult { ok: boolean; data?: unknown; error?: string }
