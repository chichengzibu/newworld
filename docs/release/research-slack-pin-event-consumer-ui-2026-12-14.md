# inc-317 调研报告 —— 入站置顶事件常驻消费面(UI) + pinned_info.pinned_ts 官方类型取证融合

日期: 2026-12-14
迭代: inc-317
主题: inc-316 置顶事件留痕面接上真实渲染端消费者(ImManagement 置顶事件面板); 并以 Slack 官方 SDK 类型取证强化置顶时刻取数(pinned_info.pinned_ts 优先)

## 一 问题与动机

- inc-316 落地的 channel:pin-events 只有 preload 桥与 d.ts 声明, 无渲染端消费者 —— 留痕数据用户不可见, IPC 面诚实缺位声明与实际消费不符。
- 反应事件面(inc-307)已有消息动作面板内的显式触发读取形态; 置顶事件面镜像同一形态, 用户选中消息即可读取该会话置顶事件留痕。
- 挂账 backlog「置顶/反应事件常驻面板形态」的反应/置顶事件两半本轮达成(置顶存量盘点 inc-306/315 早已达成)。

## 二 活体取证

- 本轮新增取证(api.github.com 活体实取 + raw.githubusercontent.com 原文归档, code search pin_added language:typescript 命中 10 源):
  · inc317-slack-sdk-pin-types.ts(1311B, slackapi/node-slack-sdk 官方类型 packages/types/src/events/pin.ts): PinAddedEvent/PinRemovedEvent 一等字段 pinned_info: { channel, pinned_by, pinned_ts(秒级数值) }; 另含 item_user/pin_count/has_pins; PinnedItem { type, channel, created_by, created, message?, file? }。
  · inc317-openclaw-zero-token-pins.ts(2533B, linuxhsj/openclaw-zero-token slack/src/monitor/events/pins.ts): openclaw 系 pin 事件消费的第二实证 —— authorizeAndResolveSlackSystemEventContext 授权门(路由面) + enqueueSystemEvent 转系统事件文本 + contextKey slack:pin:<added|removed>:<channelId>:<messageId> 去重键; item.type 缺位回落 'item' 字面量。

## 三 行业交叉参照

- 官方 SDK 类型证实 pinned_ts 为置顶事实时刻一等字段 —— 我们 inc-316 仅用 event_ts(事件发出时刻), 本轮融合 pinned_ts 优先。
- openclaw 系(主仓 + zero-token 衍生)一致采用授权门 + 系统事件路由形态: 其门控语义服务路由安全; 我们为本地审计留痕语义, 不做授权门(如实声明偏离, 见五)。
- openclaw contextKey 去重键形态: 我们台账为到达序审计留痕不做去重(平台事件天然可重复投递时如实保留多次到达)。

## 四 设计与实现

1. UI 消费面(ImManagement.vue): 消息动作面板内新增「读取置顶事件」显式触发块(与置顶清单/反应事件同排同纪律, 低频不自动打平台); 会话对齐过滤(与反应/审计同源纪律, 会话参照缺位不过滤诚实呈现全量); supported=false → 诚实缺位提示; 空集 → 诚实空集提示; 选中切换/清除同清(clearReactionAudit 链接入 clearPinEventList, 防残留读数错位)。
2. 标签映射: pinEventLabel = shortReceiptId(messageRef) + '+置顶'/'-取消置顶'; pinEventTitle 含方向/操作者/类型/时刻明细。
3. mapSlackPinEvent 置顶时刻取数强化: pinned_info.pinned_ts(官方一等字段, 秒级)优先; 缺位/非法回落 event_ts; 两者皆缺位 → atMs 缺位不编造(inc-316 纪律保留)。
4. IPC/preload 面零改动(inc-316 已就绪, 本轮为纯消费端)。

## 五 偏离与如实声明

- 授权门不融合: openclaw 系 pin 事件入路由前有 authorizeAndResolveSlackSystemEventContext 授权门; 我们为本地审计留痕语义(数据不出本机), 不做授权门 —— 语义差异如实声明。
- 去重键不融合: openclaw contextKey 去重服务会话上下文注入; 我们到达序留痕不去重。
- item.type 缺位回落差异: openclaw-zero-token 回落 'item' 字面量; 我们缺位不造键(itemType 可选如实缺位)。
- 面板挂载位置: 置顶事件块在消息动作面板内(canMessageAction 门控), 与反应事件同址 —— 无平台消息 id 的行不展示事件读取(与 inc-307 同址决策)。

## 六 测试

- tests/unit/views/ImManagement.test.ts inc-317 +5 例(会话对齐过滤+标签映射 / 诚实缺位 / 诚实空集+取消置顶标签 / 参照缺位不过滤 / 选中清除同清), 该文件 111 例全绿。
- tests/unit/slack-channel.test.ts +1 例(pinned_ts 优先 / 非法回落 event_ts / 双缺位不造键), 该文件 51 例全绿。
- 三道门禁: eslint 改动 4 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7238 passed, 0 failed, 16 skipped, 484 文件, 时长 467.15s

## 七 Backlog 增量

- extractMentionTargets 出站 at 渲染; isMentionForwardRequest 转发治理; 提及渲染归一; 退避重试族(身份探测失败恢复); 多账号身份键路由; fetchMessage 作者核对与 chatId 回落; listPinnedMessages limit 契约扩展; 落盘防抖合并写; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投能力声明扩展; 置顶事件面板自动刷新(选中即读, 取代显式按钮 —— 需评估打平台频率); PinnedItem.created_by/created 字段消费(pinned_info 之外的第二时刻源)。
