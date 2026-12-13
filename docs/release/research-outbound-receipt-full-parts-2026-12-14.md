# 调研: 出站消息平台回执全集面融合(inc-288)

日期: 2026-12-14. 主题: 出站回执完整 parts 面 —— openclaw MessageReceipt.platformMessageIds 全集纪律融合等价, Channel.send 契约逐块平台 id 全集回报(ChannelSendReceipt), MessageReceipt 聚合模块(归一去重/主 id 回落链/线程 id 歧义纪律/无身份不回执), ChannelRouter 台账全集回填(providerMessageIds), 主 id 兼容面与 IPC 响应不变(渲染端零改动).

## 一、问题与动机

- inc-285 建立回执面: Channel.send 回报主平台消息 id(首块), ChannelRouter 回填出站台账 providerMessageId, 消息查看器快速回复参照出站消息(UI 零改动).
- 多块发送(长文本分块)仅回报首块 id, 后续块平台 id 不留存 —— openclaw MessageReceipt 为 platformMessageIds[] 全集 + parts[] 逐块结构(含 kind/index/threadId/replyToId 元数据), 本项目 inc-285 文档明确挂账 backlog「回执完整 parts 数组面」.
- openclaw 回执纪律族: createMessageReceiptFromOutboundResults 聚合(not_sent 过滤 + 归一去重 + primary = platformMessageIds[0]) / resolveMessageReceiptPrimaryId 回落链 / resolveReceiptThreadId 歧义纪律(多 provider 线程 id → undefined 诚实歧义) / hasProviderIdentity 无身份不回执.
- 目标: 契约面全集化(逐块 id 回报), 聚合纪律模块化(openclaw receipt.ts 等价), 台账全集记录, 主 id 兼容面不变(IPC 响应与 UI 零改动).

## 二、活体取证(本轮 api.github.com 实取, 归档 .tmp-build-logs/inc288-openclaw-*)

1. src/channels/message/receipt.ts(6532B): createMessageReceiptFromOutboundResults —— results[] 聚合: not_sent 过滤, parts 扁平化(有嵌套回执取嵌套部分, 无回执以 resolveReceiptSourceId 构造), platformMessageIds = normalizeUniqueTrimmedStringList(primary + 全部 id + 全部 part id 并集归一), primary 仅非空时存在, threadId 聚合(providerThreadIds 多于 1 → undefined 诚实歧义, 否则首项 ?? requested), sourceResults 溯源(每 result 一条, not_sent 记录 outcome 标记); resolveMessageReceiptPrimaryId 回落链(primary ?? listMessageReceiptPlatformIds 首项 ?? parts 首个非空 id); resolveReceiptThreadId(part threadId 去重, 多于 1 → undefined, 否则 part 首项 ?? receipt.threadId ?? requestedThreadId); listMessageReceiptSourceTargets(嵌套记录目标收集, not_sent 跳过, 见边遍历去重).
2. src/channels/message/types.ts(13183B): MessageReceiptPartKind 全集 text|media|voice|poll|card|preview|unknown; MessageReceiptPart {platformMessageId, kind, index, threadId?, replyToId?, nativeReplyAbsent?, raw?}; MessageReceipt {primaryPlatformMessageId?, platformMessageIds, parts, threadId?, replyToId?, editToken?, deleteToken?, sentAt, raw?, sourceResults?}; MessageReceiptSourceResult {outcome?(not_sent), channel?, messageId?, target?, chatId?, channelId?, roomId?, conversationId?, toJid?, pollId?, timestamp?, meta?}; ChannelMessageSendResult {outcome?, receipt 必填, messageId?, target?}.
3. src/infra/outbound/message-action-result-acceptance.ts(3911B): 验收纪律 hasAcceptedMessageActionResult —— settled + 非 dryRun + 非 partialDelivery + (send 核心路径 deliveryStatus sent 或 primaryPlatformMessageId 存在且非 unknown 哨兵 或 ownerConfirmedMutation); unknown 哨兵显式拒绝(诚实身份, 不编造).
4. src/plugin-sdk/reply-reference.ts(426B) + src/auto-reply/reply/reply-reference.ts(1181B): createReplyReferencePlanner peek/use/markSent 多载荷单次规划器(isSingleUseReplyToMode = first|batched); 本轮取证未消费(本项目每事件单回复, inc-284 单次语义折叠声明延续, 接线留 backlog).
5. src/channels/message/live.ts(19266B): live preview 编辑面(LivePreviewFinalizerDraft flush/seal/discardPending + PublishedPreviewAdapter editFinal/createPreviewReceipt) —— MessageReceipt editToken/deleteToken 的消费方, 本轮未引入(backlog).
6. 检索面: platformMessageIds 168 命中(msteams/irc/discord/zalouser/slack send 面 + receipt.ts); primaryPlatformMessageId 103 命中(receipt.ts + embedded-agent-message-delivery + message-action-result-acceptance + feishu reply-delivery-result 等); ReplyReferencePlanner 11 命中.

## 三、行业交叉参照

- openclaw 为回执全集结构的唯一一等实现; 各平台原生 id 面(Slack ts / Telegram message_id / Discord snowflake / 飞书 om_)均提供逐消息 id, 但无跨平台聚合层标准.
- 学术与社区检索面本轮未发现更多权威实现; 回执聚合属交付治理工程实践, 与投递台账/对账同族(inc-280/282 已融合 delivery-queue-recovery 纪律族).
- 行业参照结论: 全集面 = openclaw platformMessageIds 纪律等价; 可见性 UI 消费无行业先例, 本项目 UI 零改动保持诚实范围(与 inc-287 超出扩展声明同精神).

## 四、设计与实现

- 契约面: ChannelSendReceipt { platformMessageIds: readonly string[] }; Channel.send 返回 Promise<ChannelSendReceipt | undefined>(inc-285 主 id 字符串 → 全集; 无法回报的平台如实 undefined, hasProviderIdentity 纪律不变).
- 新模块 electron/channel/MessageReceipt.ts(146 行, CRLF): normalizeUniqueTrimmedStrings(trim → 空过滤 → 去重保序, undefined/null 与非字符串诚实过滤) / listReceiptPlatformIds(unique 归一幂等) / resolveReceiptPrimaryId(回落链 primary ?? 首归一 id ?? 首 part id) / resolveReceiptThreadId(part threadId 去重, 多于 1 → undefined 诚实歧义, 否则首项 ?? receipt.threadId ?? requested) / buildMessageReceipt(聚合构造: 缺位/空白 id 诚实过滤, 全部缺位 → undefined 无身份不回执, parts kind 缺省 text + index 序内序数位置, sourceResults 单发送单条 {channel, messageId}).
- 5 证据通道逐块捕获: Telegram 逐块 message_id(常规路径 + 原生引用回落路径独立捕获) / Slack 逐块 ts(对账裁决路径单消息回执) / Discord 逐块响应 id(解析失败非致命纪律不变) / 飞书族 reply 端点 + 直发单消息回执(撤回回落直发跟随实际投递面); Lark 族委托同构.
- 6 通道(钉钉/QQ/Rocket/WhatsApp/微信/企业微信): 签名同步 + return undefined 不变(证据链未取证, 不编造, backlog 延续).
- ChannelRouter: buildMessageReceipt 聚合 + resolveReceiptPrimaryId 主 id 解析; 台账记录 providerMessageId = 主 id(inc-285 兼容面) + providerMessageIds = 逐块全集保序; 路由 result 形态 {ok, platformMessageId} 不变 → IPC 响应 messageId 不变 → 渲染端零改动.
- ChannelMessage.providerMessageIds 字段新增(全集, 出站台账记录); providerMessageId 注释演化为主 id 语义(回执 platformMessageIds[0]).

## 五、偏离与如实声明

- openclaw createMessageReceiptFromOutboundResults 为多结果聚合(results[] 跨目标/广播); 本项目为单逻辑发送 → N 块投影, 多结果聚合无消费方未引入(backlog).
- openclaw 构造恒返回结构(platformMessageIds 可空); 本项目无有效 id → undefined(无身份不回执, inc-285 通道诚实纪律升至模块层).
- parts threadId/replyToId 元数据不回填: Slack 多块仅首块携带 thread_ts, 逐块线程归属不同, 诚实缺位(回执消费面迭代).
- kind 缺省 text(出站仅文本块), 全集 media/voice/poll/card/preview/unknown 为预留面.
- editToken/deleteToken(live preview 编辑面 live.ts)未引入(backlog); sourceResults v1 单发送单条(openclaw 多源结构未引入); MessageReceiptSourceResult v1 投影 outcome/channel/messageId 三字段(target/chatId/pollId/meta 未引入).
- createReplyReferencePlanner 多载荷单次规划器本轮取证未消费(接线留 backlog).
- 全集消费面(消息查看器逐块参照/出站锚定反应编辑)未引入 —— providerMessageIds 记录面已建, UI 消费与出站锚定操作面为后续迭代(回执消费面).
- 部分失败(ChunkSendError)路径已发块 id 不留存(回执随抛出丢失) —— 与 inc-236 部分失败语义一致, 逐块 id 持久化留 backlog.

## 六、测试

- message-receipt.test.ts 新文件 20 例: MR-1 归一去重 4(trim 保序/空与 undefined/null 过滤/去重首现序/全空空数组) / MR-2 主 id 回落链 4(primary 存在/回落首归一 id/回落首 part id/全缺位 undefined) / MR-3 线程 id 5(单一 part/receipt 线程/requested 回落/多 → undefined 诚实歧义/全缺位) / MR-4 聚合构造 7(单块形状完整/多块序数/缺位过滤/全缺位 undefined/重复去重 parts 保留/kind 显式/sentAt 显式 + listReceiptPlatformIds 幂等).
- ChannelRouter.test.ts: 回执 describe inc-288 演化 —— 单块全集断言 + providerMessageIds 断言 + 多块全集新例(主 id = 首块 + 全集保序 + result 形态不变).
- 5 通道回执测试断言形态同步: telegram 3(单块/多块全集/回落路径) / slack SI-10 4(单块/多块全集/缺 ts undefined/对账裁决单消息) / discord 3(单块/多块全集/缺 id undefined) / feishu 4(直发/reply/缺 id/撤回回落).
- 存根签名同步 5 文件(stubChannel/makeStubChannel sendImpl 类型 Promise<ChannelSendReceipt | undefined>).
- 定向 11 文件 310 例全绿(另含 5 既有环境门控 skip).

## 七、全量

- 全量: 7169 passed / 0 failed / 36 skipped(7205 例; 523 文件: 521 passed + 2 既有环境门控 skip, 556.00s; 较 inc-287 基线 7148/0/36 位移恰为 +21 例净增 —— message-receipt 20 + ChannelRouter 多块 1, 零回归; 文件数 522 → 523 净增 1 新文件)。
- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 改动文件 0 错 0 警.
