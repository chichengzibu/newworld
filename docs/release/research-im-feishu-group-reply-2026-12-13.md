# IM 活性反馈栈 · 飞书群会话回复接线: to = chat_id 回复落群 + receive_id_type 自目标前缀推断 + Lark 族纪律一致 调研与实现报告(inc-250)

日期:2026-12-13 ｜ 迭代:inc-250 ｜ 主线:IM 维度对标 —— inc-249 补齐飞书活性原语后, 回复目标仍为 DM 式(to = 发送者 open_id): 群会话里 @ 机器人提问, 回复以私聊发给提问者, 群会话看不到回复 —— 群问答体验断裂(ack 反应在群里, 回复在私聊, 活性与回复两处分裂)。本轮按 openclaw feishu 扩展 bot.ts/targets.ts/send-target.ts/chat-type.ts/send.ts 取证接线群会话回复: to = 群 chat_id(回复落群), 飞书/Lark 发送侧 receive_id_type 自目标前缀推断(oc_ → chat_id, 其余 → open_id), receive_id 与类型同源成对。

## 一、现状与问题

inc-249 关闭了飞书 reaction/typing/入站事实, 但 FeishuCallbackServer 的回复目标映射是 to = 发送者 open_id(DM 式)。后果: 机器人在群里被 @ 提问并作答, 回复落到提问者的私聊 —— 群里只见问不见答; 群问答链路事实上不通。openclaw extensions/feishu bot.ts 586-592: 群会话 scoped 到群、说话者是发送者(群级 From 会让 agent 把不同用户当同一人), feishuTo = isGroup ? chat:chatId : user:senderOpenId —— 群回复落群; 592 行 feishuReplyTarget: chatId 以 oc_ 开头即按 chat: 前缀回复(合成菜单/卡片事件不恒携带真实 chat ID 的同源防御)。send-target.ts resolveFeishuSendTarget: 自原始目标推断 receiveIdType, 归一失败抛 Invalid Feishu target。这是真实功能缺口而非装饰缺口: inc-249 的目录缺口行已如实挂账「飞书群会话回复接线(chat_id/群话题未接线, 现 DM 式回复)」。

## 二、取证(活体实取, 存档 .tmp-build-logs/inc250-*)

1. extensions/feishu/src/targets.ts(2054B, 存档 inc250-feishu-targets.ts): CHAT_ID_PREFIX = oc_, OPEN_ID_PREFIX = ou_, USER_ID_REGEX = [a-zA-Z0-9_-]+; detectIdType: oc_ → chat_id / ou_ → open_id / 正则命中 → user_id / 否则 null; resolveReceiveIdType: 路由前缀 chat:/group:/channel: → chat_id, open_id: → open_id, user:/dm: → open_id|user_id, 其后原始前缀检测, 默认 user_id; normalizeFeishuTarget 剥离 feishu:/lark: 与路由前缀。
2. extensions/feishu/src/send-target.ts(1085B, 存档 inc250-feishu-send-target.ts): resolveFeishuSendTarget —— 剥离 provider 前缀后自原始目标推断类型; 归一失败抛 Invalid Feishu target(不猜)。
3. extensions/feishu/src/chat-type.ts(905B, 存档 inc250-feishu-chat-type.ts): normalizeFeishuChatType: group/topic_group → group, p2p → p2p; chat_mode topic → group(话题群归入群会话大类)。
4. extensions/feishu/src/send.ts(17668B, 存档 inc250-feishu-send.ts) 385/414: 两条发送路径均经 resolveFeishuSendTarget, receiveId 与 receiveIdType 成对传递。
5. extensions/feishu/src/bot.ts(62295B, 存档 inc250-feishu-bot.ts) 586-592: feishuFrom = feishu:senderOpenId(群内说话者身份); feishuTo = isGroup ? chat:chatId : user:senderOpenId; feishuReplyTarget: ctx.chatId 以 oc_ 开头 → chat: 前缀回复, 否则沿用 feishuTo(注释: 合成菜单与卡片动作事件不恒携带真实 Feishu chat ID)。
6. 官方口径: 飞书/Lark 发送消息 API im/v1/messages 需 receive_id_type ∈ {open_id, union_id, user_id, email, chat_id} 且 receive_id 与类型匹配(open.feishu.cn 本环境不可达, 类型集合以 openclaw 活体代码与官方 SDK 文档形态为准, 如实降级标注)。

## 三、方案与实现(与 openclaw 的偏离如实声明)

1. FeishuLiveness.ts += FeishuReceiveIdType 类型 + resolveFeishuReceiveIdType(target): trim 后 oc_ 前缀 → chat_id, 其余 → open_id(纯函数, 无 IO, 与 inc-249 治理层同文件)。
   - 偏离①: 仅原始前缀检测, 不引入路由前缀机制(chat:/group:/user: 等)—— openclaw 的路由前缀服务其多来源目标语法(配置/CLI/工具参数均可写目标); 本项目 to 恒为回调服务器产出的裸 id(open_id 或 chat_id 两形态), 路由前缀面无生产者, 不建无消费者的面。
   - 偏离②: 未识别 → open_id 回落 —— openclaw detectIdType 默认 user_id; 本项目发送目标的生产者只有入站 to(open_id/chat_id 两形态), user_id/email 形态无生产者, open_id 回落与既有 DM 回复约定一致(from 即 open_id); 非法目标由平台侧如实拒绝, 不猜。
2. FeishuChannel.send: receive_id_type = resolveFeishuReceiveIdType(msg.to), 拼入 im/v1/messages URL 查询参数; body receive_id 不变 —— receive_id 与类型同源出自同一目标, 成对纪律不依赖调用方自觉。
3. LarkChannel.send: 同纪律(Lark = 飞书国际版 open.larksuite.com, 同 API 形态); getAccessToken 走 im-lark appId/appSecret, token 形态同构, 测试 mock 共用。
4. FeishuCallbackServer 事件映射: chat_id 提取(非空字符串) + to: chatType 为 group 且 chatId 存在 → chatId, 否则 → openId。
   - 防御边界: 群但 chat_id 缺失 → 回落 openId(飞书事件恒携带 chat_id, 此为双保险; openclaw bot.ts 591-592 对合成事件无真实 chat ID 有同源防御)。
   - 消费链安全核查(全部通过): 权限层用 from(发送者白名单, 不变); IMInboundGuard 重放键仅在 message.subject 设置时用 to(飞书从不设置, 无影响); 安全过滤基于内容(unsanitized 判定不看 to); messageStore.record 存消息本体(群会话归属以 chat_id 更准确); matchRule 基于内容; InboundBridge.resolveTarget 原样透传 ev.message.to(既有路由规则重定向面语义不变)。
5. 契约零演进: ChannelMessage.to 语义不变(回复目标); 零新增 IPC/事件面; 零新增配置面。
## 四、测试

1. feishu-liveness.test.ts +4 例(describe inc-250: 飞书/Lark 发送目标纪律): resolveFeishuReceiveIdType 前缀映射(oc_chat_1 → chat_id / ou_user_1 → open_id / 带空格 chat-777 trim 后未识别 → open_id / 空串 → open_id) + FeishuChannel.send 群目标 → URL 含 /im/v1/messages?receive_id_type=chat_id 且 body receive_id=oc_group_1(token+send 共 2 次 fetch) + 单聊目标 → receive_id_type=open_id(既有约定不变) + LarkChannel.send oc_ 目标 → larksuite URL receive_id_type=chat_id(族纪律一致)。
2. feishu-callback-server.test.ts +3 例(describe inc-250: 飞书群会话回复目标): v2 群事件 → to=oc_1 且 conversationType group(回复落群) / p2p 事件 → to=ou_sender_1(单聊语义不变) / 群事件 chat_id 缺失 → 防御回落 to=ou_sender_1。fixture v2TextEvent 增 chatId?: string|null 覆盖(null = 消息体不含 chat_id 键)。
3. 回归信号: 既有 inc-249 群测试用 toMatchObject(无 to 断言), 不受影响; 既有严格 toEqual 测试均为 p2p/v1 形态, to 不变 —— DM/v1 目标语义不变由既有测试钉住。

## 五、验证

- 门禁: vue-tsc 0 错误; tsc node 0 错误; eslint 6 个改动源码/测试文件 0 错 0 警。
- 全量: 6562 passed / 0 failed / 36 skipped(499 文件: 497 passed + 2 既有环境门控 skip, 496.07s; 较 inc-249 基线 6555/0/36 位移恰为 +7 例净增 —— feishu-liveness 4 + feishu-callback-server 3, 零回归, 首跑即全绿)。
- 攻击面目录表面 7 更新: 防御行追加回复目标路由声明(数据层路由语义, 零新增 IPC/事件面); 测试证据行追加新测试指针; 缺口行追加 inc-250 关闭项与残余(requireMention 回复门控、话题群群内回复、Lark 入站)。
- EOL 纪律: 源码/测试/文档维持 CRLF 轮廓, 回调服务器与其测试维持纯 LF 轮廓, 目录文件维持纯 LF。

## 六、backlog(本轮不做, 如实挂账)

requireMention 回复门控(openclaw resolveFeishuReplyPolicy bot.ts 360-435: 群 requireMention 配置 + resolveBotThreadMentionPolicy/requireMentionInBotThreads)—— 回复路径当前无门控, 因飞书默认 scope 仅推送 @ 机器人的群消息而事实正确; 应用开启「接收群内所有消息」权限后, 提及他人的消息也会触发回复, 届时需回复门控(如实挂账); 话题群群内回复(replyInThread/root_id, openclaw chat-type.ts topic_group 与 chat_mode topic 证据已存档); Lark 入站(LarkChannel 现为只出不进, 无回调接线); 飞书引用回复线程化(parent_id); 承继挂账: 飞书 mention 身份校验(bot open_id 来源)、typing 孤儿反应边界、其余平台活性原语取证(Rocket.Chat/企微/钉钉/公众号/WhatsApp/QQ)、钉钉 getsendresult(inc-241)、config-driven 失败治理(inc-242)。
