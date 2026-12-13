# inc-310 调研报告 —— 飞书族入站反应事件面(reaction.created/deleted_v1 融合等价, 反应事件面全 IM 平台达成)

日期: 2026-12-14
迭代: inc-310
主题: 飞书族入站反应事件融合 —— FeishuCallbackServer reaction 事件解析分支 + parseFeishuReactionEvent 纯映射 + FeishuChannel/LarkChannel 订阅/留痕(共享 InboundReactionLedger) + bootstrap 双域接线 + channel:reaction-events IPC 通用生效

## 一 问题与动机

- inc-307~309 后反应事件面为 Telegram/Discord/Slack 三平台, backlog 首位即飞书表情回复事件 —— 反应事件面最后一平台。飞书事件回调端点已在(inc-28/251, FeishuCallbackServer 飞书/Lark 双域实例), 但 v1 只映射 im.message.receive_v1 文本 —— 反应事件 200 应答不注入。本轮补 reaction.created/deleted_v1 解析分支, 全 IM 平台反应事件面达成。

## 二 活体取证

本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):

- inc310-openclaw-feishu-monitor-account.ts(23769B): FeishuReactionCreatedEvent 类型 { message_id, chat_id?, chat_type?, reaction_type: { emoji_type }, operator_type?, user_id: { open_id?, user_id? }, action_time? }; 事件路由表 im.message.reaction.created_v1/deleted_v1 → handleReaction(created/deleted); resolveReactionSyntheticEvent 守卫链 —— operator_type app 跳过 / senderId === botOpenId 跳过 / emoji Typing 跳过(打字伪表情惯例) / reactionNotifications 门控 / fetchMessage 非 bot 消息核对(1.5s 超时竞速)。
- inc310-openclaw-feishu-monitor-reaction.test.ts(18490B): 守卫行为测试族实证(app 自反应 / Typing / 非 bot 消息过滤 / deleted 方向锚点保留)。
- inc310-openclaw-feishu-reactions.ts(3315B): 出站/读取面交叉印证(emoji_type 枚举名口径, inc-299 已融合)。
- GitHub code search: im.message.reaction.created_v1 total 3 / deleted_v1 total 1(均命中 monitor.account.ts, 路由表实证)。

## 三 行业交叉参照

- 飞书 reaction 事件形态: 与 Telegram(快照差分)/Discord(单键派发)/Slack(shortcode 键)四形态各异; emoji_type 为飞书枚举名(THUMBSUP 等), 与我们 inc-299 读取面飞书原生形态同构 —— 跨面一致。
- openclaw 消费语义为通知(reactionNotifications 门控 + fetchMessage 消息作者核对); 我们为审计语义(留痕 + 平台事件如实回报), 门控与作者核对挂账(fetchMessage 为额外 API 成本)。
- Typing 伪表情: 飞书生态以 Typing 反应作打字指示惯例, openclaw 显式跳过 —— 我们同纪律融合(否则审计留痕被打字噪声污染)。
- 方向判定: created/deleted 两事件名, openclaw 路由表分发; schema v1 无 header.event_type 时方向不可判定 —— 我们 ignored 不编造(如实声明, v1 形态取证挂账)。

## 四 设计与实现

1. FeishuCallbackServer: FeishuCallbackServerOptions 增 pushReactionEvent 可选注入点; parseFeishuEventPayload 无 message 体分支委托新纯函数 parseFeishuReactionEvent —— header.event_type 方向判定(created → added / deleted → removed / 其余含 v1 无 header → ignored) + operator_type app 跳过 + Typing 跳过 + emoji_type 原样键 + operatorId = open_id || user_id(双缺位 ignored) + chat_id/message_id 缺位 ignored + action_time 单位未取证不消费(atMs 缺位不编造)。
2. handleRequest 反应分支: 复用消息路径幂等去重窗口(event_id 10 分钟) —— 重复投递只注入一次; sink 缺位/抛错仅告警并 200 应答(审计留痕不适用消息路径 503/500 重试语义, 如实声明取舍)。
3. FeishuChannel/LarkChannel: 共享 InboundReactionLedger 接入(onInboundReaction/__pushReactionEvent/recentReactionEvents, 四平台同一语义); bootstrap 飞书/Lark 双域回调端点均接线 pushReactionEvent。
4. IPC/UI 零改动: channel:reaction-events 通用 recentReactionEvents 探测, 飞书/Lark 通道自动生效。
5. 注释口径更新: 契约 onInboundReaction(全 IM 平台达成 + 各平台前提清单) + IPC handler + preload 注释。

## 五 偏离与如实声明

- 门控与作者核对不融合: openclaw reactionNotifications + fetchMessage(1.5s 竞速)为通知语义设施; 审计语义下不做额外 API 调用(挂账)。
- app 自反应跳过覆盖面: operator_type app 即跳过, 但无法区分本应用与其他应用(openclaw 以 botOpenId 精确核对, 我们无 bot open_id 来源 —— 与 inc-249 mention 存在性启发同一事实约束)。
- v1 形态(无 header.event_type)方向不可判定 → ignored 不编造; v1 事件形态取证挂账。
- action_time 时间单位未取证(秒/毫秒不明) → 不消费, atMs 缺位; 取证后融合挂账。
- 反应事件 sink 失败 200 应答不重试(审计面非业务投递); 与消息路径 503/500 语义有意差异。
- 企微/QQ 无对应事件面取证, 诚实缺位。

## 六 测试

- feishu-callback-server.test.ts 新 describe +8(created 映射 + 无 atMs 不编造 / deleted 方向 / open_id 回落 user_id / app 与 Typing 跳过 / v1 无方向 ignored / 参照与操作者缺位三态 / event_id 去重 / sink 抛错与无 sink 非致命); feishu-liveness.test.ts 新 describe +2(FeishuChannel 订阅派发 dispose + limit / LarkChannel 委托同口径)。合计新增 10 例。
- 定向 2 文件 115 例全绿; 三道门禁: eslint 改动 9 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7184 passed, 0 failed, 16 skipped, 481 文件, 时长 461.15s。

## 七 Backlog 增量

- 飞书 v1 事件形态取证(方向判定补全); action_time 单位取证融合; 反应事件策略门控(reactionNotifications 通知语义)如需要再评估; fetchMessage 作者核对成本再评估; bot open_id 来源取证(自反应精确核对); 反应事件留痕持久化; Discord pins >50 before 游标翻页; Slack pinned_message_info 快照消费面; 置顶/反应事件常驻面板形态; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投能力声明扩展。
