# 调研: 飞书话题根锚点(直发 root_id 钉住 + 线程回复话题锚定回落) —— inc-257

日期: 2026-12-13 · 迭代: inc-257 · 主题: IM 出站/入站面 · 飞书话题根锚点
取证存档: .tmp-build-logs/inc253-*, inc256-*, inc257-research-raw.json(openclaw main 活体实取)

## 一、现状与问题

inc-256 已建线程纪律(reply_in_thread 钉住 + 线程回复撤回不回落顶层), 但 root_id 的故事尚有两处不完整:
- ① 直发无话题钉住: 有线程上下文但无有效回复锚点(消息 id 缺位 / 非原生锚点被丢弃)时, 直发落群顶层, 话题上下文丢失;
- ② 线程回复回落过于保守: inc-256 线程上下文撤回一律如实抛错不回落 —— 但 openclaw 存在安全回落路径: 话题根(root_id)存在且不同于回复锚点时, 回落直发经 root_id 钉住话题(仍在线题内, 非逃逸顶层)。

## 二、取证(openclaw main, 活体实取)

- extensions/feishu/src/message-send.ts(inc253 存档): create 分支 `...(params.rootId ? { root_id: params.rootId } : {})` —— 源码注释 "Feishu accepts root_id although the SDK omits it from create's type": create 端点接受 root_id 话题钉住。
- extensions/feishu/src/reply-dispatcher.ts(inc253 存档, 159-166 行): threadReplyMode = threadReply === true(入站已在线程/话题上下文); effectiveReplyInThread = threadReplyMode ? true : replyInThread; allowTopLevelReplyFallback = threadReplyMode && rootId !== undefined && sendReplyToMessageId !== undefined && sendReplyToMessageId !== rootId —— 仅话题根存在且不同于回复锚点时允许回落。
- extensions/feishu/src/send.ts(inc253 存档): 回落错误仅当 replyInThread && allowTopLevelReplyFallback !== true 抛出; sendDirect 复用同一 params —— 回落 create 携带 root_id, 消息仍落话题内。
- extensions/feishu/src/send.ts parseFeishuMessageItem(213 行): `...(item.root_id ? { rootId: item.root_id } : {})` + threadId: item.thread_id || undefined —— rootId 与 threadId 两字段分立(rootId 恒为 om_*), hydration 路径(getMessageFeishu)backlog。
- inc-257 活体实取(inc257-research-raw.json): send-context.ts(2865B) —— withFeishuMessageDispatch 为发送权限生命周期面(AsyncLocalStorage + abort + dispatch accounting), 与线程锚点无关, 归失败治理 backlog 语境; targets.ts(2054B) —— normalizeFeishuTarget/detectIdType 前缀纪律族(oc_/ou_/om_); GitHub 代码搜索 reply_in_thread feishu 15 命中(MoviePilot/rei/opensquilla/simple-super-agent 等) —— 飞书线程回复为多平台共性需求, 未见超出 openclaw 纪律的实现。

## 三、方案与实现

1. ChannelMessage.rootMessageId?: string(contracts/types.ts) —— 话题根锚点, 独立于 threadId(thread_id 兜底)。
2. FeishuCallbackServer: root_id 独立捕获 rootMessageId(与 threadId = root_id || thread_id 并存)。
3. InboundBridge: 同通道嵌套携带 providerMessageId/threadId/rootMessageId; 跨通道改道三者不携带。
4. FeishuFamilySend: topicRoot = isFeishuNativeMessageId(rootMessageId) —— 仅原生 om_ 根被收(omt_ 线程 id/合成 id 诚实缺位); create 分支 root_id 钉住(message-send.ts 等价); 线程回复撤回 → openclaw reply-dispatcher.ts allowTopLevelReplyFallback 等价: 话题根存在且不同于回复锚点 → 回落话题根锚定直发(create 携带 root_id, 仍在线题内) + warn; 否则如实抛错(inc-256 纪律保留)。
5. 零新增 IPC/事件面。

**偏离如实声明**:

- v1 不接 chat_mode 话题检测(im.chat.get)与 thread_id hydration(getMessageFeishu) —— bot-topic-context.ts 证据已取, 需新 API 面, backlog;
- v1 不接跨目标继承禁止与话题自动锚点(feishu-topic-anchors.ts) —— 依赖 toolContext/session 面, backlog;
- openclaw allowTopLevelReplyFallback 另要求 sendReplyToMessageId !== undefined(skipReplyToInMessages 场景) —— 本项目 reply 分支恒有锚点, 同构简化;
- send-context.ts dispatch accounting(PlatformMessageNotDispatchedError/recipientVisible)属失败治理面(inc-242 backlog 语境, 证据已存档)。

## 四、测试

- tests/unit/feishu-family-send.test.ts +5 例: 直发 root_id 钉住 / 非原生 root 诚实缺位 / 线程回复撤回 + 话题根≠锚点 → 话题锚定回落(token+reply+create 三次往返 + root_id 断言) / 话题根 === 锚点 → 如实抛错 / 非线程撤回 + rootMessageId → 回落 create 携带 root_id。
- tests/unit/feishu-callback-server.test.ts +3 例: root_id 在 → rootMessageId(与 threadId 并存) / 仅 thread_id → rootMessageId 缺位 / 两者皆无 → 缺位。
- tests/unit/inbound-bridge.test.ts +2 例(IB-7): 同通道三者携带 / 跨通道三者不携带。
- 定向 4 文件 133 passed; 回归 channel-reaction-wiring + channel-typing-wiring + telegram-poller 3 文件 58 passed。

## 五、验证

- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 7 个改动文件 0 错 0 警。
- 定向: 133 passed(4 文件); 回归 58 passed(3 文件)。
- 全量: 6653 passed / 0 failed / 36 skipped(6689 例; 505 文件: 503 passed + 2 既有环境门控 skip, 502.02s; 较 inc-256 基线 6643/0/36 位移恰为 +10 例净增 —— family-send 5 + callback-server 3 + inbound-bridge 2, 零回归)。

## 六、Backlog(如实挂账)

- chat_mode 话题检测(im.chat.get) + thread_id hydration(getMessageFeishu)(bot-topic-context.ts 证据已取);
- 跨目标继承禁止 + 话题自动锚点(feishu-topic-anchors.ts 证据已取, 依赖 toolContext/session 面);
- replyToMode off/first/thread 配置面(inc-255 backlog);
- quote 文本接线(inc-255 backlog); Slack 父消息删除回落(inc-255 backlog);
- 每群覆盖 + bot 线程策略 + 门控 UI 开关面(inc-254 backlog);
- 其余平台活性原语取证(Rocket.Chat/企微/钉钉/公众号/WhatsApp/QQ)(inc-254 backlog);
- 钉钉 getsendresult(inc-241 backlog); config-driven 失败治理 + dispatch accounting 语境(inc-242 backlog, inc-257 send-context.ts 证据已存档)。
