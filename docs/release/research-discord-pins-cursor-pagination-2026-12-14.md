# inc-315 调研报告 —— Discord pins 游标翻页融合(before 游标 + has_more 环守卫 + pinned_at 时间消费)

日期: 2026-12-14
迭代: inc-315
主题: DiscordChannel.listPinnedMessages 从单页 limit 50 升级为 openclaw listPinsDiscord 等价 before 游标分页 + discord-api-types 取证的 pinned_at 置顶时刻消费(pinnedAtMs)

## 一 问题与动机

- inc-306 挂账: Discord pins 读取为 v1 单页 limit 50 —— 置顶数超过 50 的频道存量盘点不全。openclaw listPinsDiscord 为 before 游标分页全量, 本轮融合。
- inc-306 结论修正: 当时注释称 Discord pins 响应无置顶者/时间字段 —— 本轮取证表明 pinned_at(置顶时刻)实存, 仅 pinnedBy(置顶者)缺位。诚实修正并消费 pinned_at。

## 二 活体取证

- 本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):
  · inc315-openclaw-discord-send-messages.ts(13901B): listPinsDiscord 分页全链实证 —— while 循环 GET pins(limit min(50, 余量) + before 游标); 页形态 { items, has_more }; 终止 !has_more 或达 limit(超限截断); 游标 = items.at(-1)?.pinned_at; 游标缺位或停滞 → throw pin pagination did not advance(环守卫)。
  · inc315-discord-api-types-rest-v10-channel.ts(32748B, discordjs/discord-api-types 官方类型): RESTGetAPIChannelMessagesPinsQuery { before?: string(置顶时刻游标), limit?: number(1-50, 默认 50) }; RESTGetAPIChannelMessagesPinsResult { items: APIMessagePin[], has_more: boolean }。
  · discord-api-types payloads APIMessagePin 类型原文: { pinned_at: string(The time the message was pinned), message: APIMessage } —— pinned_at 实存, pinnedBy 无字段(inc-306 结论一半修正: 时间实存, 置顶者确缺位)。

## 三 行业交叉参照

- discord.js MessageManager / discord-mcp list_pins 等多源同用 pinned_at 作游标与置顶时刻(code search channelMessagesPins pinned_at total 33) —— 端点行为以官方类型与主流客户端为准。
- 旧端点 RESTGetAPIChannelPinsResult(APIMessage[] 直接数组)已 @deprecated —— 我们 items 形态与官方新端点一致。

## 四 设计与实现

1. DiscordChannel.listPinnedMessages 游标翻页(openclaw listPinsDiscord 等价): has_more === true → 次页 before = 前页原始末条 pinned_at(含无 id 条目, openclaw items.at(-1) 等价); 游标缺位或停滞 → 抛错(环守卫, 不静默死循环)。
2. pinnedAtMs 消费: pinned_at(ISO8601) → Date.parse 有限 → 毫秒进 ChannelPinnedMessage.pinnedAtMs; 非法/缺位 → 不造键。pinnedBy 仍如实缺位。
3. 既有语义保留: items 非数组 → [](诚实空集); 无 id 条目跳过; 未配置/HTTP 非 2xx 抛错透传; 首页 URL 形态 ?limit=50 不变(游标仅次页起附加 &before=)。
4. IPC/UI 零改动: listPinnedMessages 契约不变, 置顶面板自动获益(全量存量 + 置顶时刻)。

## 五 偏离与如实声明

- 无 limit 参数: openclaw listPinsDiscord 收可选 limit(调用方上限截断); 我们 Channel 契约 listPinnedMessages({chatRef}) 无 limit —— 全量翻页至 has_more false, 环守卫防死循环; 契约扩展挂账(如 UI 需上限)。
- 游标语义依赖 pinned_at 单调性: Discord 官方 before = 置顶时刻游标; 同刻多置顶的边界由环守卫兜底(停滞抛错不吞数据, 调用方可见错误)。
- pinnedBy 缺位: APIMessagePin 类型无置顶者字段 —— 不编造(inc-306 纪律保留)。
- 页内无 id 条目仍跳过但参与游标取值(原始末条语义, openclaw 等价)。

## 六 测试

- channel-reaction-wiring.test.ts +3 例: 游标分页两页合并(before=前页末条 pinned_at 实证 + pinnedAtMs 三值) / has_more 而游标缺位抛错(环守卫) / 游标停滞抛错(环守卫)。合计 46 例全绿。
- 既有 inc-306 两用例零改动全绿(单页无 has_more 路径逐字保留)。
- 三道门禁: eslint 改动 2 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7214 passed, 0 failed, 16 skipped, 483 文件, 时长 462.78s

## 七 Backlog 增量

- listPinnedMessages 契约 limit 上限扩展(UI 需求驱动); Slack pinned_message_info 快照消费面; 置顶/反应事件常驻面板形态; extractMentionTargets 出站 at 渲染; isMentionForwardRequest 转发治理; 提及渲染归一; 退避重试族(身份探测); 多账号身份键路由; fetchMessage 作者核对与 chatId 回落; 落盘防抖合并写; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投能力声明扩展。
