# IM 活性反馈层：输入状态指示器生命周期 调研与实现报告（inc-243）

日期：2026-12-12 ｜ 迭代：inc-243 ｜ 主线：IM 维度对标（台账最大差距项 4.2 vs 9.5）—— 出站失败治理五连（inc-236/239/240/241/242）之后的活性反馈第一层

## 一、现状与问题

IM 回复链路是单轮的：入站消息 → LlmReplyGenerator（硬超时 90s）→ 最终消息。生成窗口内用户面对的是完全静默 —— 没有「正在输入」信号，不知道助手是否在工作，长回复等待体验与断线无异。openclaw 有完整的活性反馈簇：typing-lifecycle（输入状态指示器生命周期）、ack-reactions（确认反应）、status-reactions（状态反应）、draft-stream（进度草稿流）。本轮落地第一层：typing 指示器生命周期（Telegram/Discord 原生原语）。

## 二、取证（活体实取，存档 .tmp-build-logs/inc243-research-raw1.json）

1. openclaw src/channels/typing.ts（4459B 实取）：createTypingCallbacks —— keepalive 刷新（默认 3s，平台指示器自然过期需续期）+ 连续失败跳闸（DEFAULT_MAX_CONSECUTIVE_TYPING_FAILURES = 2）+ 安全 TTL（默认 60s，指示器不得活过回复窗口）+ 单 in-flight 门（显式刷新与 keepalive tick 共享一个 in-flight promise，停摆的平台请求不扇出无界并发）+ stop 等待 in-flight start 完成（晚到的已接受平台请求不得在清理后留下可见指示器）+ closed/tripped 状态机（新周期复位）。
2. openclaw src/channels/typing-lifecycle.ts（1488B 实取）：keepalive 循环带 tick 抑制 —— 单 tick 超过间隔不叠加；tick 失败只 warn 循环继续（无人 await 定时器，拒绝会成为 unhandled rejection）。
3. openclaw extensions/telegram/src/chat-action-timing.ts（193B 实取）：TELEGRAM_CHAT_ACTION_INTERVAL_MS = 4000，注记「Telegram typing expires after five seconds」—— 平台指示器约 5s 过期，刷新须短于 5s 且避开账户级 sendChatAction 合并窗口。
4. openclaw extensions/telegram/src/send-actions.ts（7606B 实取）：sendTypingTelegram —— sendChatAction(chatId, typing)；channel DM 主题不支持 typing（如实抛错）。
5. openclaw extensions/discord/src/send.typing.ts（370B 实取）：sendTypingDiscord —— Routes.channelTyping(channelId)，即 POST /channels/{id}/typing。

## 三、方案与实现（与 openclaw 的偏离如实声明）

1. TypingIndicator.ts（新，无 IO 纯生命周期）：createTypingController —— 常量 keepalive 3s / 失败跳闸 2 次 / TTL 90s；onReplyStart 总开新周期（复位 closed/tripped/失败计数）；fireStart 单 in-flight 门；tick 抑制；TTL 到期自动停；fireStop 幂等且等待 in-flight start 后再触发 stop；全部失败路径经回调上报永不外抛。
   - 偏离 ①：TTL 默认 90s（openclaw 60s）—— 本项目 IM 回复生成窗口以 LlmReplyGenerator.REPLY_TIMEOUT_MS = 90s 为界，指示器不得活过回复窗口，对齐本项目生成超时才是诚实对标。
   - 偏离 ②：keepalive 用 openclaw typing.ts 默认 3s（openclaw Telegram 自身常量 4s 是为避开其账户级合并窗口；本项目单用户 bot 无该合并，3s 在 Telegram ~5s 过期窗口内，参数可注入）。
2. Channel 契约增 typing?(action, ref) 可选能力（contracts/types.ts）—— 无原生原语的平台不实现，不编造。
3. TelegramChannel.typing：start → sendChatAction(chat_id, typing)（复用 callTelegramApi 共享管线：超时 + envelope ok 校验，HTTP 200 但 ok:false 判失败）；stop 为 no-op（Telegram 无停止原语，指示器自然过期）。
4. DiscordChannel.typing：start → POST /channels/{ref}/typing（Bot 鉴权，非 2xx 抛错）；stop 为 no-op。
5. InboundBridge 接线：生成前 onReplyStart（仅实现了 typing 原语且会话参照非空的通道）；生成完毕（成功/失败均计）onCleanup 停刷新；stop 原语透传（有实现的平台如实被调用）；typing 失败非致命 —— 指示器是活性信号，永不影响回复路径；被拒绝/空内容消息不触发；路由改道回复目标不改变 typing 发生的入站通道（用户在等待这个会话）。
6. 诚实边界：其余平台（Slack/Rocket.Chat/企微/飞书/钉钉/公众号/WhatsApp/QQ）本轮无已验证的 typing 原语证据，一律不启用 —— 不猜限制纪律，取证留 backlog。

## 四、测试

1. typing-indicator.test.ts（新，9 例，fake timers）：常量纪律；keepalive 按间隔续期；单 in-flight 门 + tick 抑制（停摆 start 不扇出并发、恢复后续期）；连续失败跳闸（默认 2 次停循环不再猛敲）与新周期复位；TTL 到期自动停且 stop 后不再刷新；onIdle 幂等 + stop 等待 in-flight start 完成（顺序钉住 start-fired → stop-fired）；stop 失败经回调上报永不外抛；keepaliveIntervalMs <= 0 无循环 + maxDurationMs <= 0 无 TTL；onCleanup 与 onIdle 同语义。
2. channel-typing-wiring.test.ts（新，9 例）：Telegram start → sendChatAction 请求形状（chat_id + action typing + bot 路径段）/ stop no-op / 未配置抛错不发请求 / envelope ok:false 抛错不谎称成功；Discord start → POST typing 端点 + Bot 鉴权头 / stop no-op / 非 2xx 抛错 + 未配置抛错；InboundBridge 有原语 → 生成前 start + 生成完毕 stop + 回复照常 / typing 失败非致命回复照常 / 无原语通道不启用 / 被拒绝消息不触发。
3. 集群 6 文件（typing-indicator + channel-typing-wiring + inbound-bridge + telegram-channel + DiscordChannel + ipc-contract-guard）59 passed / 0 failed / 5 skipped（既有环境门控）绿（新增 18 例，零回归）。

## 五、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 7 个改动文件 0 错 0 警。
- 全量：6431 passed / 0 failed / 36 skipped(495 文件: 493 passed + 2 既有环境门控 skip, 497.78s; 较 inc-242 基线 6413/0/493 位移恰为 +18 例净增, 零回归, 首跑即全绿)。
- 攻击面目录表面 7 更新：防御行追加活性反馈层声明（新出站请求面有界纪律：跳闸 + TTL + in-flight 门，零新增 IPC/事件面）；测试证据行追加新测试指针；缺口行追加活性反馈残余（ack-reactions/status-reactions 留 backlog）。
- EOL 纪律：源码/测试/文档维持 CRLF 轮廓，目录文件按其纯 LF 轮廓修改。

## 六、backlog（本轮不做，如实挂账）

ack-reactions / status-reactions 活性反应（需 ChannelMessage 增 providerMessageId 接线 + 各平台 reaction API 逐个取证 + mention gating 策略，openclaw ack-reactions.ts 4165B 已实取备用）；其余平台 typing 原语取证（Slack RTM typing 机制 / Rocket.Chat / 国内平台）；typing 参数 config-driven（待 IMConfigStore 扩展字段）；钉钉 getsendresult 投递结果回查面（inc-241 挂账）；config-driven 失败治理参数（inc-242 挂账）。
