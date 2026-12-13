# inc-316 调研报告 —— Slack 入站置顶事件面融合(pin_added/pin_removed 纯映射 + InboundPinLedger 持久化留痕 + IPC channel:pin-events)

日期: 2026-12-14
迭代: inc-316
主题: Slack 入站 pin 事件面(pin_added/pin_removed 用户事件)融合 —— 映射留痕台账(与反应台账同构持久化) + 通用 IPC 读取探测; 并修正挂账术语误差(pinned_message_info)

## 一 问题与动机

- 挂账项「Slack pinned_message_info 快照消费面」本轮全局 code search 证实为术语误差: 该字段在 openclaw 与 Slack 官方类型面均不存在(仓库内仅命中无关游戏插件), 挂账以真实缺口关闭。
- 真实缺口 = Slack 入站 pin 事件面: 平台推送 pin_added/pin_removed 用户事件(置顶/取消置顶治理事实), 此前接收端不消费 —— 置顶事件在入站面静默流失。
- 与反应事件面(inc-307 首建 / inc-309 Slack 映射 / inc-311 持久化)同一审计语义: 事件留痕、订阅派发、跨重启保留。

## 二 活体取证

- 本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):
  · inc316-openclaw-slack-monitor-events.ts(15066B): openclaw 以 ctx.app.event('pin_added'/'pin_removed', ...) 订阅用户事件; payload 形态 { channel_id, user, item: { type: 'message'|'file', message?: { ts } }, event_ts }; 消费方式为转路由系统事件文本(openclaw 通知语义, 非台账留痕)。
- pinned_message_info 全局检索: 字段不存在(术语误差修正), 挂账关闭。

## 三 行业交叉参照

- 反应面(inc-307/309)与置顶面同源同构: event_ts 秒级浮点 ×1000 取整为毫秒口径; 消息参照一律取 item.message.ts。
- openclaw 通知面 item.type 作 label 不筛型(message/file 等平台回报即事实) —— 我们 itemType 原样留痕同纪律。
- 平台事实核对: pin 入站事件面当前仅 Slack 取证达成; Discord/Telegram/飞书族无对应入站事件(置顶读取面 inc-306/315 已达成, 事件面诚实缺位)。

## 四 设计与实现

1. InboundPinLedger + InboundPinLedgerStore(新文件, 与 InboundReactionLedger/Store 同构): FIFO 有界 200 逐出最旧; 订阅链 dispose 退订、单订阅者抛错非致命; persistedJson 版本化原子快照(schema v1, userData/inbound-pin-ledger-<channelId>.json); 磁盘不可信输入逐条形状校验(action 枚举必备, 非法条目丢弃); 读写失败只 warn 非致命。
2. 契约 ChannelInboundPinEvent(chatRef/messageRef 必备; operatorId/action/itemType/atMs 语义可选, 缺位不编造) + Channel 接口可选 onInboundPinEvent/recentPinEvents。
3. mapSlackPinEvent 纯映射(测试接缝): chatRef=channel_id 必备; messageRef=item.message.ts 必备; action=pin_added→pinned / pin_removed→unpinned; itemType=item.type 原样; operatorId=user 缺位不造键; event_ts 秒×1000 取整且 >0 才进 atMs。
4. SlackSocketReceiver.handleEvent 在反应分支后、消息分支前分发 pin_added/pin_removed(sink 错误非致命, 不阻断入站分发); bootstrap 接线 router.get('im-slack').__pushPinEvent。
5. SlackChannel 接线: pinLedgerBox 通道专属持久化 + onInboundPinEvent/__pushPinEvent/recentPinEvents(镜像反应版)。
6. IPC channel:pin-events 通用探测: channelId trim 必备; 通道缺位或无 recentPinEvents 原语 → supported=false(诚实缺位, 现仅 Slack 有); limit 正整数透传; 视图拷贝透传缺位不造键。registry channelChannels 18→19、总通道金丝雀 301→302、ipc-split-guard channel.ts 23→24 归档更新; preload 桥 + electron-api.d.ts 同步。

## 五 偏离与如实声明

- event_ts 回落不融合: openclaw 系统事件便利语义允许 event_ts 兜底; 我们 messageRef 必备 —— 缺位如实跳过不编造(event_ts 非消息参照)。
- 自置顶不过滤: 与反应面 botUserId 自反应过滤有意差异 —— 置顶是治理事实, 审计语义全量留痕(openclaw 亦不滤)。
- itemType 不筛型: message/file 等平台回报原样留痕, 不做类型白名单。
- 仅 Slack 事件面达成: 飞书/Discord/Telegram/企微/QQ 无对应入站事件或未经取证 —— IPC 探测面诚实 supported=false, 不编造。
- pinned_message_info 术语误差修正: 挂账以真实缺口(入站事件面)关闭, 不存在该字段。

## 六 测试

- 新文件 tests/unit/inbound-pin-ledger.test.ts +7 例(落盘恢复/有界裁剪/损坏自恢复/非法条目丢弃/存储失败非致命/纯内存/通道具名接线)。
- tests/unit/slack-channel.test.ts inc-316 +7 例(pin_added 全字段/pin_removed 方向/messageRef 必备/channel_id 必备/itemType 不筛型+缺位不造键/自置顶不过滤/SlackChannel 订阅面)。
- tests/unit/ipc-message-action.test.ts inc-316 +4 例(拷贝透传+limit/诚实缺位/channelId 拒绝/错误透传)。
- 定向五文件(inbound-pin-ledger / slack-channel / ipc-message-action / ipc-split-guard / ipc-event-channel-guard)110 例全绿; 首轮全量唯一失败为 ipc-channel-registry 计数守卫(18→19), 修复后单文件 156 例全绿。
- 三道门禁: eslint 改动文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7232 passed, 0 failed, 16 skipped, 484 文件, 时长 468.11s

## 七 Backlog 增量

- 置顶/反应事件常驻面板形态(UI); extractMentionTargets 出站 at 渲染; isMentionForwardRequest 转发治理; 提及渲染归一; 退避重试族(身份探测失败恢复); 多账号身份键路由; fetchMessage 作者核对与 chatId 回落; listPinnedMessages limit 契约扩展; 落盘防抖合并写; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投能力声明扩展。
