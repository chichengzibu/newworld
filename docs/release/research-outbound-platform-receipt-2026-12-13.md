# 调研: 出站消息平台回执面融合(inc-285)

日期: 2026-12-13. 主题: 出站消息平台回执面融合 —— openclaw MessageReceipt.primaryPlatformMessageId 回执纪律融合等价, Channel.send 契约回报主平台消息 id(首块), ChannelRouter 回填出站台账记录与 IPC 响应, 消息查看器快速回复参照出站消息天然接通(UI 零改动).

## 一、问题与动机

- 全部 11 个通道 send() 返回 Promise<void>, 出站投递事实不回报平台消息 id: IMMessageStore 出站记录无 providerMessageId, 消息查看器快速回复无法参照出站消息(inc-284 显式声明的限制: 出站消息 send 不回报平台消息 id).
- openclaw 纪律: 各通道发送结果携带 MessageReceipt(primaryPlatformMessageId + platformMessageIds[] + parts[]), primary = platformMessageIds[0]; hasProviderIdentity 纪律 —— 无身份不回执, 不编造(feishu reply-delivery-result.ts 活体取证).
- 跨尝试对账面(inc-282/283)有投递身份而无投递回执: 重投成功后台账条目终结, 平台侧消息 id 不留存, 后续参照面(引用/反应/编辑)失去锚点.
- 目标: 契约面 Channel.send 回报主平台消息 id(首块), 可回报通道以平台响应证据回报, 不可回报通道如实 undefined, 路由回填台账与 IPC 响应, 使回执面与上游 receipt 模型对齐.

## 二、活体取证(本轮 api.github.com / raw main 实取, 归档 .tmp-build-logs/inc285-*)

1. src/channels/message-receipt.ts(6532B, 归档 inc285-openclaw-src-channels-message-receipt.ts): MessageReceipt = primaryPlatformMessageId + platformMessageIds[] + parts[]({platformMessageId, kind, index, threadId?, replyToId?, nativeReplyAbsent?}) + sentAt + raw + sourceResults; primary = platformMessageIds[0]; createMessageReceiptFromOutboundResults 逐块结果聚合; outcome not_sent → 无 id.
2. extensions/slack/src/send-results.ts(4163B): SlackSendResult = {messageId, channelId, receipt, threadTs?}; createSlackSendReceiptFromResults 聚合块结果 + threadId.
3. extensions/feishu/src/reply-delivery-result.ts(3452B): hasProviderIdentity = messageId?.trim() || primaryPlatformMessageId || platformMessageIds.length —— provider 身份纪律直接证据(无身份 → 无回执).
4. extensions/discord/src/send.receipt.ts(3122B): createDiscordSendResult —— messageId = result.id ?? 空串(Discord 成功响应即消息 JSON, id 即回执来源); platformMessageIds 优先响应上报回落 [messageId].
5. 本项目响应面证据: Slack chat.postMessage 成功响应携 ts(Slack 消息 id 即 ts 本身, 既有测试活体响应 {ok, ts}); Telegram sendMessage 返回 Message 对象 message_id(既有测试 responder 活体); Discord 成功响应体即消息 JSON(既有测试活体 {id, channel_id}); 飞书 reply/create 响应 data.message_id(envelope code=0 + data 面). 钉钉 asyncsend_v2 errcode 0 = 异步任务受理, task_id 是任务 id 非消息 id(getsendresult 回查面 backlog, inc-241 诚实注记同构).

## 三、行业交叉参照

- 平台回执面是 agent 平台共同纪律: 投递回执(平台消息 id)是后续参照操作(引用/反应/编辑/删除)与投递证明(对账)的锚点. openclaw receipt 模型(primary + parts 数组)为最完整实现.
- 飞书/钉钉/微信族官方响应面均含消息 id 面(飞书 data.message_id / 钉钉 task_id / 微信 msgid 面), 但本项目证据链仅飞书信封 code 面确证, 钉钉为异步任务受理, 微信族响应形态未取证 —— 诚实范围: v1 为 5 个证据确证通道(Slack/Telegram/Discord/飞书/Lark), 6 通道如实 undefined.
- hasProviderIdentity 纪律(无身份不回执)与本项目既有诚实纪律族同构(不编造 messageId / 如实 undefined / 无法确认的投递不得谎称成功) —— 回执面是既有纪律的新消费面, 非新纪律.

## 四、设计与实现

- 契约面: Channel.send 返回 Promise<string | undefined> —— 主平台消息 id(首块 id, 多块发送仅回报首块, openclaw platformMessageIds[0] 等价); 无法回报的平台如实 undefined. ChannelMessage.providerMessageId 注释演化(出站台账记录可回填).
- SlackChannel: 捕获首块 ts(chat.postMessage 成功响应 ts 字段, trim); 对账证明路径返回对账裁决 messageId(平台事实为准); 响应缺 ts → undefined.
- TelegramChannel: 捕获首块 message_id(数值 → 字符串); 原生引用回落路径同样回报(回执面与回复路径独立, withTelegramNativeQuoteFallback 泛型化取 outcome.result).
- DiscordChannel: 读取首块成功响应体 JSON id(openclaw createDiscordSendResult result.id 等价); 解析失败非致命(回执面不重于投递事实).
- FeishuFamilySend: tryReply 返回 {status, messageId?} + sendDirect 返回 messageId; reply 与直发均解析 data.message_id; 撤回回落直发回执跟随实际投递面. FeishuChannel/LarkChannel 签名自动传播(return this.familySend.send, 零逻辑改动).
- 六通道(钉钉/QQ/Rocket/WhatsApp/微信/企业微信): 签名同步 + 诚实注释 + return undefined(证据链未取证, 不编造, backlog).
- ChannelRouter.send: 捕获 channel.send 返回值 → 出站台账记录回填 providerMessageId(回报 id 非空时新对象 spread, 原消息不变) → result 返回 platformMessageId; resendFailed 回放走同一 send 面, 回执自动流转.
- IPC channel:send 响应: data.messageId(缺位省略不编造); channelRegistry schema response + messageId?: string + 注释更新.
- ImManagement.vue 零改动: sendQuickReply 已读 m.message.providerMessageId(inc-284 接线), 出站台账记录携带平台 id → 快速回复参照出站消息天然接通.

## 五、偏离与如实声明

- v1 仅回报主 id(首块): openclaw 完整回执面(platformMessageIds[] + parts[] kind/index/threadId/replyToId/nativeReplyAbsent)在本项目无消费方面, 完整数组面挂 backlog(回执消费面 —— 出站锚定的引用/反应/编辑 —— 为后续迭代候选).
- 六通道 undefined: 钉钉异步任务受理面(task_id 非消息 id, getsendresult 回查面官方页不可达 backlog inc-241); QQ/WhatsApp/微信/企业微信响应形态未在证据链取证(官方文档不可达, 不编造); Rocket 自建 server 受理面响应 {success} 不回报 id(server 侧提供 id 面后可接线).
- 多块发送仅回报首块 id: 与 openclaw primaryPlatformMessageId = platformMessageIds[0] 纪律同构; 后续块 id 不留存(完整数组面 backlog).
- 回执面失败非致命: Discord 响应解析失败不改变投递事实; 台账回填为成功事件后置, 无新失败路径.
- 出站记录参照语义: providerMessageId 回填为台账记录面(IMMessageStore), 不修改原 ChannelMessage 对象(record 收新对象 spread, 原消息不变).
- IPC 类型面无变更: electron-api.d.ts channel 域有 [key: string]: unknown 兜底, 渲染层走 (window as any).electronAPI.channel.send, d.ts 无需变更(如实记录).
- 测试桩类型卫生: 5 处显式 Promise<void> 桩签名同步为 Promise<string | undefined>(运行时向后兼容: undefined 回执 = 既有行为); 内联 vi.fn 桩缺省 undefined 天然兼容.

## 六、测试

- slack-channel.test.ts SI-10 新增 4 例(首块 ts 回报 / 多块仅首块 / 缺 ts undefined / 对账裁决 messageId), 23 -> 27.
- telegram-channel.test.ts 新增 3 例(message_id 回报 / 多块仅首块 / 引用回落路径回报); DiscordChannel.test.ts 新增 3 例(响应体 id / 多块仅首块 / 缺 id undefined); feishu-family-send.test.ts 新增 4 例(直发 id / reply id / 缺 id undefined / 撤回回落直发 id).
- ChannelRouter.test.ts 新增 2 例(台账 providerMessageId 回填 + result platformMessageId / 无法回报原样不编造), 23 -> 25; ipc-channel-send-governance.test.ts 新增 2 例(响应 messageId 诚实回填 / 缺位不编造), 9 -> 11.
- 定向 15 文件 420 例(415 passed + 5 既有环境门控 skip)全绿; 门禁: eslint 27 文件 0 错, vue-tsc 0 错, tsc node 0 错.

## 七、全量

- 全量: 7107 passed / 0 failed / 36 skipped(7143 例; 520 文件: 518 passed + 2 既有环境门控 skip, 553.68s; 较 inc-284 基线 7089/0/36 位移恰为 +18 例净增 —— slack 4 + telegram 3 + discord 3 + 飞书族 4 + router 2 + IPC 治理 2, 零回归; 文件数 520 不变)。
