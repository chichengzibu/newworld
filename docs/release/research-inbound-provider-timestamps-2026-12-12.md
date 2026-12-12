# 入站 provider 时间戳面接线 —— 企微 / 公众号 / WhatsApp 取证与实现（inc-237）

日期：2026-12-12 ｜ 迭代：inc-237 ｜ 主线：时间纪律对标融合（inc-230 入站时间信封 → inc-231 provider 原生时间戳六通道采集 → inc-237 收尾三通道）
主题：inc-231 给 Telegram / Slack / Discord / Rocket.Chat / 钉钉 / 飞书六通道接了 provider 原生时间前置采集，企微 / 公众号 / WhatsApp 三通道因「载荷暂无时间戳面取证」留为诚实残余（到达盖印兜底）。本轮逐通道取证后完成接线，残余清零。

## 一、逐通道取证（2026-12-12 活体，存档 .tmp-build-logs/inc237-research-raw1..9.json）

1. 企业微信 —— 官方一手。developer.work.weixin.qq.com/document/path/90239《消息格式》SSR 活体实取（1.73MB）：text 消息示例含 `<CreateTime>1348831860</CreateTime>`，参数说明「CreateTime 消息创建时间（整型）」。90238（被动响应）仅在重试去重指引中提及 CreateTime，90239 为其下一篇。证据级别：官方文档一手。
2. 公众号 —— 官方 wiki 404（mp.weixin.qq.com wiki 不可达，历次迭代已确认）。证据链三层：① 本仓 KAT fixture 同构 —— wechat-mp 测试 KAT_MSG 含 `<CreateTime>1409659813</CreateTime>`，其血缘出自官方加密文档族（90968 系）；② 企微 90239 同族佐证 —— 两者同为微信系回调 XML，消息格式同族；③ 社区多源 —— itchat4j BaseMsg.java 等开源实现均解析 CreateTime 字段。证据级别：社区多源 + 同族佐证（如实标注，非官方一手）。
3. WhatsApp Cloud API webhook —— Meta 官方文档 ECONNRESET（developers.facebook.com 不可达，历次迭代已确认）。证据链：① 生产仓库 GumiGumi256/calacot lib/whatsapp/webhook.ts 全文实取 —— zod schema 覆盖 Meta 原始信封，入站消息 `{ id, timestamp: z.string().regex(/^\d{1,12}$/), from, type, text:{body} }`，秒级字符串 ×1000 转毫秒 + 未来守卫（≤ now+60s）；② 模拟器 TechNextSG/technext-edge whatsapp-sim.mjs —— `timestamp: Math.floor(Date.now()/1000).toString()`；③ reiarseni/mockpost whatsapp.py 同构；④ openclaw 同构佐证 —— extensions/whatsapp/src/inbound/types.ts `event.timestamp?: number` + message-normalization.ts `parseTimestampSeconds(msg.messageTimestamp)` ×1000，缺位 → undefined。证据级别：生产样本 + 模拟器 + 开源同构（如实标注）。
4. 本仓既有佐证：三通道 KAT fixture 本就含时间戳 —— 公众号/企微 KAT `<CreateTime>1409659813</CreateTime>`（work 测试用 1700000000）、WhatsApp KAT_BODY `"timestamp":"1700000000"`。接线不改变任何既有 fixture。

## 二、方案与实现

1. normalizeProviderTimestamp（electron/channel/InboundEnvelope.ts，inc-231 已建）口径复核：数字字符串 <13 位或含小数点 → 视为秒 ×1000；13 位及以上 → 毫秒；非法 → undefined。企微/公众号 CreateTime（10 位秒）与 WhatsApp timestamp（10 位秒字符串）恰好落入秒启发区间，无需逐通道单位配置 —— 与 inc-231 飞书双 schema 的收口设计一致。
2. WechatWorkCallbackServer.parseWechatWorkMessage：返回增 `receivedAt: normalizeProviderTimestamp(xmlTextField(xml, 'CreateTime'))`；文件头补 inc-237 取证注记（官方 90239 一手）。
3. WechatMpCallbackServer.parseWechatMpMessage：同构接线；文件头注记如实标注证据级别（社区多源 + 同族）。
4. WhatsAppCallbackServer：messages.push 增 `receivedAt: normalizeProviderTimestamp(msg.timestamp)`；文件头注记（生产样本证据链）。
5. 兜底纪律不变（inc-230/231）：receivedAt undefined → ChannelRouter 收口点盖印到达时刻（L69-70 仅当 receivedAt 缺位/非法时盖印，provider 合法值天然保全）。未编造任何 provider 不存在的字段；三通道字段均有一手或生产级证据。

## 三、测试

1. wechat-work-callback-server.test.ts：KAT 断言增 `receivedAt: 1409659813000`；中文消息断言增 `receivedAt: 1700000000000`；新增「CreateTime 缺位 → receivedAt undefined（路由到达盖印兜底）」1 例。
2. wechat-mp-callback-server.test.ts：KAT 断言增 `receivedAt: 1409659813000`；中文消息断言增 `receivedAt: 1700000000000`；新增 CreateTime 缺位 1 例。
3. whatsapp-callback-server.test.ts：KAT / 中文 / 批量三处断言增 receivedAt（批量两条分别 1700000000000 / 1700000001000，验证逐条独立归一）；新增 timestamp 缺位 1 例 + timestamp 非法（'not-a-time'）1 例。
4. 合计新增 4 例、强化 7 处断言；集群（3 回调服务器 + inbound-envelope + inbound-bridge + im-inbound-receivers）135/0 通过。

## 四、偏离与残余（如实）

1. calacot 生产样本带未来守卫（timestamp ≤ now+60s 才采信）；本项目 normalizeProviderTimestamp 无未来守卫 —— 该守卫是 calacot 对不可信 webhook 面的加固，本项目回调面有签名/验签前置（WhatsApp HMAC、企微/公众号 msg_signature），未来时间戳在信封层仍有到达盖印可比对，未引入该守卫，避免过度设计。留观察。
2. 公众号证据级别非官方一手（wiki 404），以 fixture 血缘 + 同族 + 社区三源佐证；若未来官方文档恢复可一手化，届时升级注记。
3. 残余（backlog，非本轮范围）：QQ GROUP_MESSAGE_CREATE 事件页时间戳面、发送者时区上报（readSenderArrival 等价）仍为诚实语义。

## 五、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 6 个改动文件 0 告警。
- 全量：6351 passed / 0 failed / 36 skipped（489 文件：487 passed + 2 既有环境门控 skip，501.16 秒；较 inc-236 基线 6347/0/489 位移恰为 +4 例净增，零回归）。
- 攻击面目录表面 7 更新：时间戳残余关闭条目已改写为 inc-237 接线声明。
