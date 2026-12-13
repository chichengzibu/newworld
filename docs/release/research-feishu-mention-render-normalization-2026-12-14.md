# inc-318 调研报告 —— 飞书入站提及渲染归一(normalizeFeishuMentionSource 融合) + 广播判定共享模块

日期: 2026-12-14
迭代: inc-318
主题: 飞书/Lark 入站文本提及占位键(@_user_N)归一为可读 at 渲染 —— openclaw extensions/feishu/src/mention.ts 融合等价; isFeishuBroadcastMention 收口共享模块

## 一 问题与动机

- 飞书群消息文本中的 @提及以平台占位键形态到达(@_user_1 等), 此前入站链路原样透传 —— 模型侧看到的是不可读占位符, 提及指向信息流失。
- openclaw mention.ts normalizeFeishuMentionSource 将占位键归一为 <at user_id="open_id">name</at>(id 缺位回落 @name), 本轮融合。
- inc-314 已在 FeishuCallbackServer 本地实现 isFeishuBroadcastMention; 本轮与新共享模块 FeishuMention 收口单一来源(去重)。

## 二 活体取证

- 本轮新增取证(api.github.com contents 活体实取, code search extractMentionTargets 命中 520 源 / 10 样本, 归档 .tmp-build-logs):
  · inc318-openclaw-feishu-mention.ts(3835B, openclaw/openclaw extensions/feishu/src/mention.ts 全文): normalizeFeishuMentionSource(key → at 渲染 / id 字符串与对象双形态 / escapeName < > 转义 / 键最长优先 toSorted + escapeRegExp / CommandSource range 保护); isFeishuBroadcastMention(@all/@_all/id 三元 all); extractMentionTargets(排除广播与本 bot); isMentionForwardRequest(转发治理判定); buildMentionedCardContent(出站卡片 at 前缀)。
  · 衍生实现交叉印证: m1heng/clawdbot-feishu、longbkit/clisbot、CharlesHoskinson/dancesWithClaws 等多源同形态 mention.ts(code search 样本) —— 该形态为飞书系生态事实标准。

## 三 行业交叉参照

- 飞书开放平台文本消息 @人语法即 <at user_id="ou_xxx">name</at>(收件侧渲染), openclaw 归一目标形态与平台渲染语法一致。
- 键最长优先排序为 openclaw 显式纪律(@_user_1 前缀是 @_user_11 的子串, 短键先替换会产生撕裂文本) —— 原样融合。

## 四 设计与实现

1. 新模块 electron/channel/FeishuMention.ts(纯函数无 IO): normalizeFeishuMentionText(占位键 → at 渲染; id 双形态 v2 对象/v1 字符串; id 缺位 @name 回落; name < > 转义仅 at 标签内 —— openclaw escapeName 等价; 键最长优先 + 正则转义; mentions 缺位/空/全非法 → 原样) + isFeishuBroadcastMention(自 FeishuCallbackServer 收口, 签名泛化为 unknown 不可信输入校验)。
2. FeishuCallbackServer.parseFeishuEventPayload: text 归一后入 ChannelMessage(Lark 族共用同服务器, inc-251 同源自动获益); 本地 broadcast 助手删除改 import(单一来源)。
3. 下游零改动: 归一后的文本沿既有 cleanContent/历史窗口/门控链路流动; wasMentioned 判定(inc-314)不变(判定基于 mentions 数组原文, 与文本归一独立)。

## 五 偏离与如实声明

- CommandSource range 保护不移植: openclaw 命令区间内不替换; 本项目入站路径无命令区间概念, 键 token 全局替换(占位键为平台生成, 撞名概率低) —— 如实声明。
- extractMentionTargets / isMentionForwardRequest / buildMentionedCardContent 本轮不移植: 出站 at 渲染与转发治理需真实消费面(出站卡片管线/路由行为变更), 挂账 backlog; 本轮只做有真实消费面的入站归一。
- mentions 条目非法(非对象/无 key)跳过不编造(openclaw 依赖平台 schema, 我们按不可信输入纪律加严)。
- 广播提及键(@_all)也参与归一替换(与 openclaw 同: 归一面不筛广播型, 广播判定在 ack/wasMentioned 面独立)。

## 六 测试

- 新文件 tests/unit/feishu-mention-normalization.test.ts +7 例(at 渲染双 id 形态 / name 转义 / 键最长优先 / 缺位不编造 / 无键命中原样 / 广播判定全集)。
- tests/unit/feishu-callback-server.test.ts inc-318 +3 例(占位键归一入站 / 无键不改写 / 无 mentions 不猜), 该文件全量全绿; 两文件定向 86 例全绿。
- 三道门禁: eslint 改动 4 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7248 passed, 0 failed, 16 skipped, 485 文件, 时长 468.06s

## 七 Backlog 增量

- extractMentionTargets 出站 at 渲染(需出站卡片/提及消费面); isMentionForwardRequest 转发治理(需路由行为决策面); 提及渲染归一 Telegram/Discord 侧对称盘点; 退避重试族(身份探测失败恢复); 多账号身份键路由; fetchMessage 作者核对与 chatId 回落; listPinnedMessages limit 契约扩展; 落盘防抖合并写; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投能力声明扩展; 置顶事件面板自动刷新; PinnedItem created_by/created 第二时刻源。
