# IM 发送编排对标 · 飞书/Lark 族引用回复接线: FeishuFamilySend 单实现双域 + chat_type 归一 调研与实现报告(inc-253)

日期:2026-12-13 ｜ 迭代:inc-253 ｜ 主线:IM 维度对标 —— openclaw 的飞书扩展发送编排是单实现双域(sendFeishuMessage + sendReplyOrFallbackDirect: 引用回复 → 撤回回落 → envelope 诚实), 群消息默认引用回复触发消息(bot.ts 1222-1237 纪律); 本项目飞书/Lark 发送长期仅直发(回复不参照原消息, 群聊场景回复与原消息易脱节), 且 send 仅检 HTTP 层(envelope code!==0 谎称成功), 话题群 chat_type topic_group 被误判为单聊。本轮按此证据完成发送编排统一 + 引用回复接线 + chat_type 归一 —— 飞书/Lark 族发送栈闭环(inc-250 发送目标 → inc-251 入站 → inc-252 活性原语 → inc-253 发送编排)。

## 一、现状与问题

FeishuChannel.send 与 LarkChannel.send 为各自重复实现(仅 base/配置源/标签差异): 只直发, 回复不引用原消息 —— openclaw 的 defaultReplyTargetMessageId 纪律下, 群回复经 reply 端点引用触发消息(bot.ts 1222-1237: 普通组回复触发消息本身, "using rootId here would silently push the reply into a topic thread invisible in the main chat view"), 引用回复让群聊回复与原消息保持视觉关联。send 仅检 HTTP 层: HTTP 200 + envelope code!==0 被当成功(谎称 im:channel:send:ok)—— openclaw assertFeishuApiSuccess 如实抛错。chat_type 映射 `chatType === 'group' ? 'group' : 'direct'` 令 topic_group 误判为 direct(群语义全失: 回复目标/ack 门控/mention 检测全错)—— openclaw chat-type.ts normalizeFeishuChatType: group/topic_group → group。双通道均无 uuid 去重纪律(openclaw message-send.ts: Feishu 按 UUID 一小时去重, 含响应丢失场景)。

## 二、取证(活体实取, 存档 .tmp-build-logs/inc253-*)

1. inc253-openclaw-message-send.ts(1542B): sendFeishuMessage —— 有 replyToMessageId → client.im.message.reply({path:{message_id}, data:{content, msg_type, uuid, ...(replyInThread ? {reply_in_thread: true} : {})}}); 无 → message.create({params:{receive_id_type}, data:{receive_id, ...(rootId ? {root_id: rootId} : {})}}); uuid = randomUUID()("Feishu deduplicates create/reply by UUID for one hour, including lost responses" 注释原样)。
2. inc253-openclaw-send.ts(17668B): sendReplyOrFallbackDirect —— WITHDRAWN_REPLY_ERROR_CODES = {230011, 231003}(37 行); 回复目标已撤回/删除 → 直发回落; replyInThread 且 allowTopLevelReplyFallback !== true → 不回落如实抛错; isWithdrawnReplyError catch 分支 + shouldFallbackFromReplyTarget 响应级回落。入站映射 rootId: item.root_id / threadId: item.thread_id(213-214)。
3. inc253-openclaw-bot.ts(62295B): 1222-1237 回复目标纪律注释(话题组回复 root 线程; replyInThread 配置; 普通组回复触发消息本身); resolveFeishuReplyPolicy/requireMention(360-425, 本轮不接线留 backlog); access.mentions {canDetectMention: isGroup, wasMentioned, requireMention} 上下文形态; extra.RootMessageId。
4. inc253-openclaw-chat-type.ts(905B): normalizeFeishuChatType —— group/topic_group → group, p2p → p2p, 其余 undefined; chat_mode topic → group; resolveFeishuChatType 优先 chat_mode(chat.get 用 chat_mode 判会话种类, chat_type 是公开/私有可见性分类)。
5. inc253-openclaw-bot-topic-context.ts(1774B): 原生话题会话以 chat_type group 到达, 话题检测需 im.chat.get chat_mode(注释原样); thread_id 经 message GET 水合 —— 本项目无该检测面, 线程模式留 backlog(如实声明)。
6. 本仓现状: FeishuChannel.send/LarkChannel.send 重复实现且仅直发; FeishuCallbackServer chat_type 映射误判 topic_group; InboundBridge outbound 无回复目标字段; feishu-liveness.test.ts 既有 send 目标测试 mock envelope code: 0(envelope 诚实纪律升级后仍绿)。

## 三、方案与实现(与 openclaw 的偏离如实声明)

1. FeishuFamilySend 共享编排(152 行): 配置/token 门 → 有 replyToMessageId → tryReply(POST {base}/im/v1/messages/{id}/reply, body {msg_type, content, uuid}, 无 receive_id)→ replied 成功 / withdrawn 直发回落 + warn 日志 / 其余错误如实抛错; 无 → sendDirect(receive_id_type 自目标推断 inc-250 纪律保留 + envelope code!==0 如实抛错 assertFeishuApiSuccess 等价 + uuid)。两通道经 deps 闭包注入域(channelLabel/getBaseUrl/getConfig/getAccessToken/logInfo/logWarn/publishSendOk) —— openclaw 单实现双域 + sendReplyOrFallbackDirect 等价。
2. FeishuChannel(158 → 137 行)与 LarkChannel(119 行)send 委托化; liveness/reaction/typing 不变(inc-252 状态机原样)。
3. ChannelMessage + replyToMessageId(出站消息携带, 入站不产出); InboundBridge 同通道回复携带 ev.message.providerMessageId —— 跨通道改道不携带(源平台消息 id 在目标通道无意义); 其它平台暂不消费该字段(如实: 仅飞书/Lark 族接线)。
4. resolveFeishuConversationType(FeishuLiveness 纯函数): group/topic_group → group, p2p/undefined/未知 → direct; FeishuCallbackServer 的 to/conversationType/canDetectMention 全走归一(topic_group 群消息回复落群 + ack 门控恢复群语义)。
5. 偏离(如实声明): ① 无 reply_in_thread/root_id 线程接线 —— 话题检测需 im.chat.get chat_mode(openclaw bot-topic-context.ts 证据), 本项目无该检测面, 随话题迭代; ② 无 SDK 重试包装(openclaw requestFeishuApi retryTransient 在 SDK 层), uuid 去重字段保留为幂等基础; ③ 撤回回落不含「线程模式不回落」分支(无线程模式, 不适用); ④ openclaw 回复目标含 directThreadReply/topic 会话作用域(group_topic/group_topic_sender), 本项目单账号单会话作用域无对应物。

## 四、测试

1. 新增 tests/unit/feishu-family-send.test.ts 12 例: envelope 诚实纪律 3 例(HTTP 200 code!==0 → 如实抛错; 直发 uuid 去重字段; 未启用抛错不发请求); 引用回复 7 例(reply → POST {base}/im/v1/messages/{id}/reply 无 receive_id + uuid; 230011 撤回 → 回落直发(3 fetch); 231003 同; 其余码不回落如实抛错(2 fetch); HTTP 500 → reply HTTP 500 抛错; Lark 回复 URL = Lark 域; apiBaseUrl 覆盖自定义 base 尾斜杠归一); 纯函数 2 例(resolveFeishuConversationType 归一表; 撤回码集合 {230011, 231003} 与类型防御)。
2. feishu-callback-server.test.ts +2 例(inc-253: chat_type 归一): v2 topic_group 事件 → to = oc_1 + conversationType group + canDetectMention true(归一前误判 direct); v2 p2p 回归 → to = 发送者 open_id + direct(既有约定不变)。
3. inbound-bridge.test.ts +2 例(IB-4): 入站带 providerMessageId → outbound replyToMessageId 携带入站消息 id; 入站无 providerMessageId → 诚实缺位。
4. 回归: feishu-liveness.test.ts 27 例全绿(send 目标纪律经委托保留, inc-250 断言原样); channel-typing-wiring/channel-reaction-wiring/bootstrap 相关不受影响(全量套件验证)。

## 五、验证

- 门禁: vue-tsc 0 错误; tsc(node) 0 错误; eslint 10 个改动文件 0 错 0 警。
- 全量: 6601 passed / 0 failed / 36 skipped(502 文件: 500 passed + 2 既有环境门控 skip, 501.50s; 较 inc-252 基线 6585/0/36 位移恰为 +16 例净增 —— feishu-family-send 12 + feishu-callback-server 2 + inbound-bridge 2, 零回归)。
- 攻击面目录表面 7 更新: 防御行追加发送编排声明(FeishuFamilySend 单实现双域 + envelope 诚实 + 撤回回落 + 引用回复不跨通道), 测试证据行追加新测试指针, 缺口行追加 inc-253 关闭项与残余(线程模式, requireMention 门控, 其余平台 reply_to)。
- EOL 纪律: 新增源码/测试/文档维持 CRLF 轮廓; 回调服务器与其测试维持纯 LF 轮廓; 目录文件维持纯 LF。

## 六、backlog(本轮不做, 如实挂账)

线程模式(reply_in_thread + root_id + im.chat.get chat_mode topic 检测 + thread_id 水合, openclaw bot-topic-context.ts/chat-type.ts 证据已取); requireMention 回复门控(openclaw resolveFeishuReplyPolicy bot.ts 360-425 + resolveBotThreadMentionPolicy, access.mentions 上下文形态已取); Lark 多账号(openclaw accounts 层); quotedBot/threadParticipation 证据源; 其余平台 reply_to 接线(Telegram reply_to_message_id 等 —— ChannelMessage.replyToMessageId 字段通用, 待各平台回复语义取证); 其余平台活性原语取证(Rocket.Chat/企微/钉钉/公众号/WhatsApp/QQ); 钉钉 getsendresult(inc-241 挂账); config-driven 失败治理(inc-242 挂账)。 不可逆清单: operator DSL/minScore 拒绝(inc-224); status-reactions.ts 完整控制器(不移植)。
