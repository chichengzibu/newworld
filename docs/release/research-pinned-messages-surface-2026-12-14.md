# inc-306 调研报告 —— 置顶存量盘点面(Channel.listPinnedMessages 可选能力 + ChannelPinnedMessage + 三平台实现)

日期: 2026-12-14
迭代: inc-306
主题: 置顶读面融合 —— ChannelPinnedMessage 契约 + listPinnedMessages 可选能力 + Discord/Slack/飞书三平台实现 + channel:pinned-messages IPC(supported=false 诚实缺位) + 面板读取置顶清单

## 一 问题与动机

- inc-303/304 后 setPinned/unpin 写入面已覆盖 Discord/Telegram/Slack/飞书族, 但置顶后谁被置顶、何时置顶是读面空白 —— 用户只能在平台客户端里自行翻查。竞品口径(codex/openclaw)均具备 pins 清单读取能力。本轮把读面作为可选能力融合: 有原语的通道如实返回清单, 无原语的通道 supported=false 诚实缺位。
- Telegram Bot API 无置顶消息枚举端点(平台事实), 不实现并在偏离声明如实挂账, 不编造。

## 二 活体取证

本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):

- inc306-openclaw-discord-send-messages.ts(13901B): listPinsDiscord —— GET /channels/{channel.id}/pins, limit 50, 携带 before 游标翻页形态; 消费面把 pins[].message.id 聚合为置顶清单。
- 复用 inc303-openclaw-feishu-pins.ts: im.pin.list —— GET /open-apis/im/v1/pins?chat_id&page_size, page_token 循环翻页(重复 token 即终止的环守卫形态)。
- 复用 inc304-openclaw-slack-actions.ts: listSlackPins —— pins.list, 返回 item 形态(channel 包装 message, 含 pinned_by/pinned_ts)。
- Telegram Bot API 官方方法面: 无 getPins/置顶枚举方法(仅有 setCustomEmojiStickerSet 等无关面), 置顶消息不可枚举 —— 平台事实, 不实现。

## 三 行业交叉参照

- Discord: REST pins 列表 limit 上限 50, before/after 游标翻页; 响应 items 为 message 对象数组, 不携带置顶操作者与时间字段 —— 契约字段如实缺位。
- Slack: pins.list 返回 type=item 的 pins 数组(channel 包装), pinned_by 为操作者 user id, pinned_ts 为秒级时间戳; 另有 pinned_message_info 可携带 pin 时消息快照(本轮不消费, backlog)。
- 飞书: im/v1/pins GET, page_size/page_token 分页, 返回 operator_id/message_id/create_time(毫秒)。
- 统一契约设计: ChannelPinnedMessage { messageRef, pinnedBy?, pinnedAtMs? } —— 平台未回报的字段缺位不造键, 与 reactions 面同纪律。

## 四 设计与实现

1. 契约(electron/contracts/types.ts): ChannelPinnedMessage 接口 + Channel.listPinnedMessages?(params: { chatRef }) 可选能力 —— 可选方法形态, 未实现通道天然缺位, 无需运行时探测分支。
2. DiscordChannel.listPinnedMessages: GET /channels/{ch}/pins?limit=50 → 响应非数组返回 []; items[].message.id 映射 messageRef, 无 id 条目跳过; pinnedBy/pinnedAtMs 平台未回报如实缺位。
3. SlackChannel: slackApiCall 重构为返回 Record<string, unknown> payload(inc-304 内聚调用面, 本轮盘点面复用); pins.list → item.message ts 回落 thread_ts 作 messageRef, pinned_by → pinnedBy, pinned_ts 秒 x1000 → pinnedAtMs。
4. FeishuFamilyLiveness.listPinnedMessages(chatRef): GET /open-apis/im/v1/pins?chat_id&page_size=100 分页循环 + 环守卫(重复 page_token 抛/缺 token 抛, 与 reactions 同构); 映射 message_id → messageRef, operator_id → pinnedBy, create_time x1000 → pinnedAtMs; FeishuChannel/LarkChannel 双域委托(inc-252 deps 注入纪律)。
5. IPC: channelRegistry pinnedMessages 通道(channel:pinned-messages, 计数 16 → 17 守卫更新) + PinnedMessagesRequest/PinnedMessageView/PinnedMessagesView 类型 + schema + handler(chatId/channelId/chatRef trim 归一; 通道缺位与原语缺位一律 supported=false 诚实缺位; 条目拷贝缺位字段不造键; 原语抛错透传)。preload CHANNEL_PINNED_MESSAGES + agentRuntime.pinnedMessages + d.ts。
6. UI(ImManagement.vue): 消息动作面板新增读取置顶清单按钮 + 结果行渲染(条目 messageRef + pinnedBy/pinnedAtMs 缺位如实不显示); clearReactionAudit 同步清置顶态。
7. 守卫三处更新: channelRegistry expectedCount 16 → 17; ipc-split-guard channel.ts 21 → 22 + 标题 channel17+5 + 归档注释; ipc-event-channel-guard 金丝雀 299 → 300。

## 五 偏离与如实声明

- Discord v1 单页(limit 50)不分页: openclaw 有 before 游标翻页, 本轮单页落地, 翻页挂账 backlog(置顶超 50 的平台侧如实截断, 不编造完整性)。
- Telegram 不实现: Bot API 无置顶枚举原语, 平台事实, supported=false 诚实缺位而非错误。
- pinnedBy/pinnedAtMs 平台回报不齐(Discord 全缺位, Slack/飞书部分), 缺位字段不造键, UI 缺位不渲染 —— 诚实纪律优先于展示完整性。
- 飞书分页环守卫选择抛错而非静默截断(重复 token 属平台异常, 与 reactions 面同构), 偏离 openclaw 的静默终止口径, 如实声明。
- Slack pinned_message_info(pin 时消息快照)未消费(v1 只盘点引用, 快照挂账 backlog)。

## 六 测试

- channel-reaction-wiring +2(Discord pins 映射 / 非数组 + 未配置诚实缺位); slack-channel +2(pins.list 映射含 ts 回落 thread_ts 与秒级时间戳 / 非数组 + envelope 错误透传); feishu-liveness +3(单页映射 / 分页环守卫 / 未配置零请求); ipc-message-action +6(A pinned 拷贝透传缺位不造键 / B 空集诚实 / C 原语与通道缺位 supported=false / D 参照缺位拒绝 / E 错误透传 / F trim 归一)。合计新增 13 例。
- 定向 7 文件 327 例全绿; 三道门禁: eslint 改动 19 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7149 passed, 0 failed, 16 skipped, 481 文件, 时长 462.06s(基线 7136 + 新增 13, 零回归)。

## 七 Backlog 增量

- Discord pins >50 before 游标翻页(本轮单页偏离); Slack pinned_message_info 快照消费面; 置顶清单 UI 常驻面板形态(当前为动作面板内按钮触发); Telegram 置顶原语可行性长期跟踪(平台若开放枚举即融合); 反应审计留痕持久化; 反应计数面再取证; Discord embeds/组件编辑面; Slack blocks 编辑面; 飞书 post 富文本编辑形态; 企微 QQ 反应原语取证; 永久模式表通道口径扩展; 断点续投能力声明扩展。
