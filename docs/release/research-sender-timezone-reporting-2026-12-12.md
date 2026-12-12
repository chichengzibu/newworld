# 发送者时区上报与 QQ 事件页取证收尾 调研与实现报告（inc-238）

日期：2026-12-12 ｜ 迭代：inc-238 ｜ 主线：IM 时间纪律收尾（inc-229 时间锚点 → inc-230 入站信封 → inc-231 provider 原生时间六通道 → inc-233 QQ/Discord 收尾 → inc-237 企微/公众号/WhatsApp → inc-238 发送者时区上报）

## 一、现状与问题

inc-231/233/237 后全部 IM 通道的入站 receivedAt 均有 provider 原生时间或到达盖印，但信封渲染的墙钟与偏移标签一律是宿主时区 —— 发送者说「明天」时模型不知道发送者的「明天」是哪一天。台账残余两项：① 发送者时区上报（openclaw readSenderArrival 等价）未做；② QQ GROUP_MESSAGE_CREATE 事件页时间戳面取证未闭环。

## 二、竞品口径（openclaw 活体实取，存档 .tmp-build-logs/inc238-research-raw1..4.json）

1. readSenderArrival —— src/agents/date-time.ts（8430B 实取）：`message.__openclaw.transport.senderTimeZone` 经 resolveReportedTimeZone 校验后返回 { timezone, timestamp }；设计注记「The sender's clock is fixed to the admitted message, including when replayed later」—— 发送者时钟钉在准入消息上，重放也不改。
2. resolveReportedTimeZone —— src/infra/format-time/format-datetime.ts（4820B 实取）：只收 IANA 具名时区，`/^[+-]/` 数字偏移一律拒收，注释明言「A device's named zone can follow daylight saving; a numeric offset cannot」—— 拒数字偏移是为相对日期解读的 DST 正确性。resolveTimezone 以 Intl.DateTimeFormat 构造校验 IANA 名。
3. 赋值来源 —— chat-send-admission.ts（29396B 实取）：senderTimeZone 在 admission 盖印，来源 `request.clientInfo?.timeZone`（客户端上报），且受会话写权限门控（hasInvitedSessionWriter 才采信）；user-turn-input.types.ts（4677B 实取）：transport.senderTimeZone 类型 string | null（solo 轮缺位 / 显式共享轮无具名时区为 null），注释「Reported client sources retained through collection; never sender authority」—— 时区是元数据不是权限。
4. 消费点 —— buildTemporalContextText（date-time.ts）：有发送者时区时日期按其渲染 + 追加「This is the sender's date at message arrival. Interpret relative dates from this day.」；inbound-meta.ts（26748B 实取）：ctx.SenderTimeZone 校验合法时信封时间戳按其渲染（senderTimeZone ? { ...envelope, timezone: senderTimeZone } : envelope）。

## 三、QQ GROUP_MESSAGE_CREATE 事件页取证（inc-237 残余关闭）

tencent-connect/bot-docs main 分支 docs/develop/api-v2/server-inter/message/send-receive/event.md 活体实取（6025B，raw2）：群聊全量消息（GROUP_MESSAGE_CREATE）在官方页被注释掉并标注「🚫 暂不开放」—— 官方无公开 schema，属私域/受限能力。同页其余消息事件（C2C_MESSAGE_CREATE / GROUP_AT_MESSAGE_CREATE / DIRECT_MESSAGE_CREATE / AT_MESSAGE_CREATE / MESSAGE_CREATE）全部带 timestamp「消息生产时间（RFC3339）」，官方示例 2023-11-06T13:37:18+08:00。本项目 QQGatewayReceiver 对三个消息事件（含 GROUP_MESSAGE_CREATE）统一走 d.timestamp 接线（inc-233），与同族已公开事件口径一致 —— GROUP_MESSAGE_CREATE 证据级别如实标注为「官方未公开事件 + 同族事件口径」，不编造 schema。残余就此关闭：不是代码缺口，是平台能力未开放，诚实语义即终态。

## 四、方案与实现

1. 偏离定调（核心决策）：openclaw 拒收数字偏移是为「相对日期解读」的 DST 正确性；本项目的用途更窄 —— 仅信封单时刻墙钟渲染。QQ RFC3339 尾部偏移是消息生产时刻发送者客户端的 UTC 偏移，对单一时刻的墙钟换算恰好无歧义（该时刻的偏移就是偏移本身，DST 不改变已发生事实）。因此：数字偏移只用于信封渲染，不用于相对日期解读（TemporalAnchor 时间上下文块仍宿主 IANA，不变）。这是与 openclaw 的有意偏离，依据即用途差，如实记录。
2. IM 现实约束：全部 11 通道中无 provider 上报发送者 IANA 时区（openclaw 的 senderTimeZone 来自 webchat 客户端 clientInfo，IM 通道无此面）；唯一 provider 原生的发送者时间信号是 QQ RFC3339 尾部偏移。本项目不编造不存在的时区面。
3. 实现：
   - TemporalAnchor.ts 新增两个纯函数：formatUtcOffsetLabel（偏移标签单一真源，宿主锚点重构复用）与 resolveAnchorFieldsAtOffset（同一时刻按固定偏移换算 日期/时间/星期/标签；偏移后超 Date 可表示范围 → null，调用方回落宿主渲染）。
   - InboundEnvelope.ts 新增 extractProviderUtcOffsetMinutes（尾部 Z/z → 0；±HH:MM / ±HHMM → 有符号分钟；|偏移| ≤ 840（±14h 现实极值界）外 → undefined；非字符串 → undefined）；formatInboundEnvelope 增可选 senderUtcOffsetMinutes —— 合法时按发送者墙钟渲染并追加「·发送者时区」声明（openclaw 的等价声明在 temporal context 文本，本项目信封是每消息唯一时间面，声明内联 —— 超越项），缺位/非法回落宿主渲染（既有形态逐字节不变）。
   - contracts/types.ts ChannelMessage 增 senderUtcOffsetMinutes?: number（入站元数据，出站不携带）。
   - QQGatewayReceiver 消息事件接线：senderUtcOffsetMinutes = extractProviderUtcOffsetMinutes(d?.timestamp)。
   - InboundBridge 透传至信封。
4. 信任纪律同构 openclaw：偏移是元数据非权限（never sender authority 精神）；提取纯函数无 IO；渲染声明是常量不可被发送者伪造（信封定界/净化纪律不变）。

## 五、测试

1. inbound-envelope.test.ts 新增辛组 5 例：RFC3339 尾部偏移全形态（+08:00/Z/z/-05:30/+0530/+14:00）；越界与垃圾族 → undefined；信封发送者时区渲染三例确定性断言（同一时刻 +08:00/-05:00/Z 三偏移的墙钟与星期，宿主无关）；缺位/非法/越界回落宿主形态不变；InboundBridge 接线端到端（message 携带偏移 → 信封含声明）。
2. qq-gateway-receiver.test.ts 新增 ⑦：官方示例 +08:00 → 480；Z → 0；缺位 → undefined。
3. 集群（inbound-envelope + qq-gateway-receiver + temporal-anchor + inbound-bridge + llm-reply-generator）5 文件 63 passed / 0 failed 绿。

## 六、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 7 个改动文件 0 告警。
- 全量：6357 passed / 0 failed / 36 skipped（489 文件：487 passed + 2 既有环境门控 skip，493.23s；较 inc-237 基线 6351/0/489 位移恰为 +6 例净增，零回归）。
- 攻击面目录表面 7 更新：发送者时区上报接线声明 + QQ GROUP_MESSAGE_CREATE 证据关闭。
- EOL 纪律：源码文件维持各自工作区轮廓（CRLF 文件保持 CRLF），inbound-envelope.test.ts 按其 HEAD 纯 LF 轮廓追加（.gitattributes eol:lf，仓库存储 LF）。
