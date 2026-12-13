# 调研: 飞书线程纪律(om_ 锚点 + reply_in_thread + 入站线程锚点捕获) —— inc-256

日期: 2026-12-13 · 迭代: inc-256 · 主题: IM 出站/入站面 · 飞书线程纪律
取证存档: .tmp-build-logs/inc256-*(openclaw main 活体实取; inc253-* 同族取证已存档)

## 一、现状与问题

- 出站: inc-253 已建 FeishuFamilySend reply 端点, 但三处纪律缺口: ① replyToMessageId 无验证 —— 内部 UUID/run id 不是飞书原生消息 id(om_*), reply 端点以 99992354 拒绝, 浪费一次往返且失败不诚实; ② 线程上下文缺位 —— 入站消息位于话题/线程(事件携带 root_id/thread_id)时, 出站回复不钉住线程, 回复逃逸到群顶层; ③ 撤回回落语义全场景同构 —— 回复目标撤回(230011/231003)回落直发在非线程上下文正确, 但线程上下文回落会逃出线程产生顶层消息。
- 入站: FeishuCallbackServer parse 不捕获 root_id/thread_id —— 线程锚点事实在事件解析层丢失, 出站线程纪律无数据源。

## 二、取证(openclaw main, 活体实取)

- extensions/feishu/src/threading-reply.ts(895B): normalizeFeishuNativeMessageId —— 飞书消息 id 为 om_*; 内部 run/event id(UUID)不是合法回复锚点, reply API 以 99992354 拒绝; trim + startsWith(om_) 否则 undefined(number 形态 String() 化后判定)。resolveFeishuReplyTransport —— replyToId 丢弃合成锚点(不转发 UUID 到 /im/v1/messages/<id>/reply), threadId 原样透传。
- extensions/feishu/src/feishu-threading.ts(1595B): threading 插件面 —— currentMessageId: normalizeFeishuNativeMessageId(context.CurrentMessageId), 源码注释明确 explicit undefined tells the shared threading owner to reject the generic trigger-ID fallback(internal UUIDs are not Feishu messages); currentThreadTs = String(MessageThreadId)。
- extensions/feishu/src/feishu-topic-anchors.ts(1922B): resolveFeishuTopicAutoThreadAnchor —— reply API 只寻址消息 id: 跨目标继承会 send into the source topic while reporting the requested destination(禁止跨目标继承); 合成 trigger id 拒绝作为回复锚点, 但话题根对 message tool 仍有效(keep sends inside the topic)。
- extensions/feishu/src/monitor.message-handler.ts(18157B) 283-284 行: const threadId = event.message.root_id?.trim() || event.message.thread_id?.trim() —— receive_v1 事件携带 root_id/thread_id, root_id 优先。
- extensions/feishu/src/message-send.ts(inc253 存档): reply 分支 ...(replyInThread ? {reply_in_thread: true} : {}) —— reply_in_thread opt-in; create 分支 root_id opt-in(直发线程锚点, v1 不接线, backlog)。
- extensions/feishu/src/send.ts(inc253 存档): params.replyInThread && params.allowTopLevelReplyFallback !== true → 抛 cannot safely fall back to a top-level send(不回落); WITHDRAWN_REPLY_ERROR_CODES {230011, 231003} 与本项目 FEISHU_WITHDRAWN_REPLY_ERROR_CODES 同源。
- extensions/feishu/src/bot-topic-context.ts(inc253 存档): chat_mode 话题检测(im.chat.get) + thread_id hydration(getMessageFeishu) —— 均需新 API 面, backlog。
- 开放平台文档(open.feishu.cn)不可达(网络验证纪律), 以上以 openclaw 源码为准。

## 三、方案与实现

1. electron/channel/FeishuLiveness.ts 新增 isFeishuNativeMessageId(raw: unknown): string | undefined —— trim + om_ 前缀否则 undefined(openclaw normalizeFeishuNativeMessageId 等价; 纯函数无 IO; number 形态不收 —— 契约层一律字符串化, 诚实拒绝)。
2. FeishuFamilySend.send: replyAnchor = isFeishuNativeMessageId(msg.replyToMessageId); 非原生且存在 → logWarn 诚实丢弃 → 直发(99992354 等价防御, 省一次往返); inThread = Boolean(msg.threadId) → tryReply(..., replyInThread) → reply 体 ...(replyInThread ? {reply_in_thread: true} : {}); withdrawn 判定: 非线程 → 直发回落 + warn(inc-253 纪律不变); 线程上下文 → 如实抛错「线程回复目标不可用(已撤回/删除), 线程回复不回落顶层」(openclaw send.ts allowTopLevelReplyFallback 等价 —— 回落会逃出线程)。
3. FeishuCallbackServer.parseFeishuEventPayload: rootIdRaw/threadIdRaw(typeof string ? trim : 空) + threadAnchor = rootIdRaw || threadIdRaw || undefined(root_id 优先, openclaw monitor.message-handler 等价); message 对象 ...(threadAnchor ? {threadId: threadAnchor} : {}) —— 缺位 → undefined(非话题消息诚实缺位)。
4. electron/contracts/types.ts: ChannelMessage.threadId?: string(replyToMessageId 之后)。
5. InboundBridge: 同通道分支嵌套 —— providerMessageId → replyToMessageId(inc-253) + threadId → threadId(inc-256); 跨通道改道两者不携带(源平台消息/线程 id 在目标通道无意义)。

**偏离如实声明**:

- v1 不接 root_id 直发线程锚点(openclaw message-send.ts create 分支 opt-in) —— 直发 + 线程场景留 backlog;
- v1 不接跨目标继承禁止与话题自动锚点(feishu-topic-anchors.ts) —— 依赖 toolContext/session 面, 留 backlog;
- v1 不接 chat_mode 话题检测(im.chat.get)与 thread_id hydration(getMessageFeishu) —— 需新 API 面, 留 backlog;
- replyToMode 配置面(inc-255 backlog)与 quote 文本(inc-255 backlog)本轮不接线。

## 四、测试

- tests/unit/feishu-liveness.test.ts +2 例: isFeishuNativeMessageId om_ 前缀保留/trim 表; 非原生(UUID/om 裸串/空/undefined/非字符串) → undefined。
- tests/unit/feishu-family-send.test.ts +5 例: 非原生锚点 → 诚实丢弃转直发(不调 reply 端点, token+create 两次往返); 原生锚点 + threadId → reply 端点 + reply_in_thread=true; 无 threadId → reply 体无 reply_in_thread 键; 撤回 230011 + 线程上下文 → 如实抛错不回落顶层(仅 token+reply 两次往返); 锚点 trim(前后空白 om_x → reply URL om_x)。
- tests/unit/feishu-callback-server.test.ts +3 例: v2TextEvent 扩展 rootId/threadId overrides; root_id+thread_id 同在 → threadId=root_id(root_id 优先); 仅 thread_id → 该值; 两者皆无 → 缺位。
- tests/unit/inbound-bridge.test.ts +2 例(IB-6): 同通道携带 replyToMessageId+threadId 两者; 跨通道改道两者不携带。
- 定向 4 文件 123 passed; 回归 channel-reaction-wiring + channel-typing-wiring + telegram-poller 3 文件 58 passed。

## 五、验证

- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 9 个改动文件 0 错 0 警。
- 定向: 123 passed(4 文件); 回归 58 passed(3 文件)。
- 全量: 6643 passed / 0 failed / 36 skipped(6679 例; 505 文件: 503 passed + 2 既有环境门控 skip, 503.89s; 较 inc-255 基线 6631/0/36 位移恰为 +12 例净增 —— liveness 2 + family-send 5 + callback-server 3 + inbound-bridge 2, 零回归)。

## 六、Backlog(如实挂账)

- root_id 直发线程锚点(openclaw message-send.ts create 分支证据已取);
- chat_mode 话题检测(im.chat.get) + thread_id hydration(getMessageFeishu)(bot-topic-context.ts 证据已取);
- 跨目标继承禁止 + 话题自动锚点(feishu-topic-anchors.ts 证据已取, 依赖 toolContext/session 面);
- replyToMode off/first/thread 配置面(inc-255 backlog);
- quote 文本接线(inc-255 backlog); Slack 父消息删除回落(inc-255 backlog);
- 每群覆盖 + bot 线程策略 + 门控 UI 开关面(inc-254 backlog);
- 其余平台活性原语取证(Rocket.Chat/企微/钉钉/公众号/WhatsApp/QQ)(inc-254 backlog);
- 钉钉 getsendresult(inc-241 backlog); config-driven 失败治理(inc-242 backlog)。
