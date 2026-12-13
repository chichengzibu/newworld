# inc-312 调研报告 —— 飞书 v1 事件形态取证与方向判定补全(event_callback 双形态 + action_time 毫秒取证达成)

日期: 2026-12-14
迭代: inc-312
主题: parseFeishuReactionEvent 方向判定补全(2.0 header.event_type / 1.0 顶层 type event_callback + event.type 双形态) + action_time 单位取证达成(官方 schema 毫秒字符串 → atMs 消费)

## 一 问题与动机

- inc-310 挂账两项: ① 飞书 v1 事件形态取证 —— schema v1 无 header.event_type 时反应事件方向不可判定 ignored 不编造; ② action_time 单位未取证(秒/毫秒不明)不消费。本轮取证并融合两项。

## 二 活体取证

- 本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):
  · inc312-corsair-lark-webhooks-index.ts(27489B): eventTypeOf 双形态判定实证 —— 2.0 形态 schema === 2.0 时取 header.event_type; 1.0 形态顶层 type === event_callback 时取 event.type; 文件头注释明示跟随 larksuite/node-sdk dispatcher/request-handle.ts 语义。同文件 appIdOf 双形态(header.app_id / event.app_id)、verification token 双形态(header.token / 顶层 token)交叉印证。
  · inc312-corsair-lark-webhooks-events.ts(174988B): im.message.reaction.created_v1 / deleted_v1 官方文档同源 zod schema 实证 —— 事件体字段 message_id / reaction_type.emoji_type / operator_type / user_id{union_id,user_id,open_id} / app_id / action_time; action_time describe 原文 Timestamp that indicates when the reaction was added, in ms(毫秒字符串, created/deleted 同); schema 不含 chat_id / chat_type。
  · inc312-larksuite-reaction-handler.ts(11456B, larksuite/openclaw-lark): 显式注释 im.message.reaction.created_v1 does NOT include chat_id or chat_type —— chat 类型经 im.chat.get / 消息拉取回落解析; 守卫链(operator app / botOpenId / Typing)与 openclaw 同构。
  · inc312-cohub-feishu-bot.ts(19196B): uuid 幂等键语义交叉印证(同一 uuid 一小时内只发一次 —— 出站幂等, 与入站去重窗口同键语义)。
  · GitHub code search: reaction.created_v1 TypeScript 实现 total 370; uuid+reaction 组合 total 727(openclaw / corsair / larksuite / cohud / hermes 插件族等多源命中)。
- openclaw 侧印证(复用 inc-310 取证件): monitor.account.ts eventDispatcher.register 按事件名路由(1.0/2.0 归一在上游 dispatcher); resolveReactionSyntheticEvent 中 syntheticChatIdRaw = event.chat_id?.trim() || reactedMsg.chatId?.trim() —— chat_id 可选, 拉消息回落。
- 飞书官方文档页(open.feishu.cn)为 SPA 壳, 原始 HTML 无字段信息 —— 以 corsair zod schema(官方文档同源) + larksuite 注释 + openclaw 类型三源一致为取证基线。

## 三 行业交叉参照

- 事件体双形态是飞书事件订阅的长期事实: 2.0(schema/header/event) 为现行主推, 1.0 event_callback(顶层 type/uuid/ts/token + event.type) 仍存活于存量应用 —— corsair 以 larksuite/node-sdk 语义双形态兼容, 我们同纪律融合(eventType 双形态回落)。
- action_time 毫秒字符串: corsair zod describe in ms 实证; 我们按纯数字串消费(正则 ^\d+$), 非法(小数/负号/非数字/空)缺位不编造 —— 与 inc-231 create_time 毫秒字符串同口径。
- chat_id 缺位是官方 schema 事实: openclaw 以 getMessageFeishu(1.5s 竞速)回落 chatId, larksuite 以 chat-info-cache + im.chat.get 回落; 我们审计语义不做额外 API 调用(既有挂账纪律), 事件携带 chat_id 时照常消费, 缺位 ignored 如实。

## 四 设计与实现

1. parseFeishuReactionEvent 方向判定双形态: headerType(header.event_type) 优先, 回落 callbackType(顶层 type === event_callback 且 event.type 为字符串); 双缺位 → ignored 不编造(既有纪律不变)。
2. action_time 消费: 纯数字串 → Number → atMs(Number.isFinite 守卫); 其余缺位。created/deleted 同口径(deleted 事件 describe 原文亦为 when the reaction was added —— 官方文档措辞, 语义为该事件动作时刻, 如实消费)。
3. 测试 +4: 1.0 event_callback created(added 方向) / deleted(removed 方向) / 顶层 type 非 event_callback 形态守卫 ignored / action_time 毫秒消费与三态非法缺位(唯一 eventId 规避去重窗口)。旧用例标题修正为无任何方向信息 ignored(语义不变仍绿)。

## 五 偏离与如实声明

- 2.0 形态未强制 schema === 2.0 守卫(corsair 有): 我们 header.event_type 存在即消费 —— extractEventId/extractToken 既有同口径宽松读, 行为兼容不回归; 差异如实记录。
- chat_id 缺位 ignored 不回落拉取: openclaw/larksuite 以额外 API 调用回落 chatId; 我们审计语义不做额外 API 调用(fetchMessage 成本挂账), 官方 schema 不含 chat_id 意味着生产事件可能缺位 —— 该事实如实入档, 反应事件面在飞书族的实际触达取决于事件是否携带 chat_id。
- 1.0 形态 uuid/ts: uuid 已既有 extractEventId 消费(去重), ts 已既有 receivedAt 消费(消息路径); 反应事件路径不消费 ts(事件时刻以 action_time 为准, 缺位不编造)。
- 企微/QQ/Lark 域: Lark 域与飞书同构自动生效(双实例共享解析); 企微 QQ 无对应取证, 诚实缺位。

## 六 测试

- feishu-callback-server.test.ts: +4 例(1.0 created / 1.0 deleted / 形态守卫 / action_time 四态), 71 例全绿。
- 定向回归 5 文件(feishu-liveness / lark-liveness / bootstrap-lark-inbound / feishu-callback-crypto / feishu-family-send)115 例全绿。
- 三道门禁: eslint 改动 2 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7195 passed, 0 failed, 16 skipped, 482 文件, 时长 465.81s

## 七 Backlog 增量

- fetchMessage 作者核对与 chatId 回落成本再评估(反应事件 chat_id 缺位触达面); bot open_id 来源取证(自反应精确核对); 反应事件策略门控(reactionNotifications 通知语义)如需要再评估; 反应事件留痕持久化(inc-311 已达成, 余项核对); 落盘防抖合并写(高频化再评估); Discord pins >50 before 游标翻页; Slack pinned_message_info 快照消费面; 置顶/反应事件常驻面板形态; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投能力声明扩展。
