# 调研报告: IM 时间戳面收尾 —— Discord snowflake 推导兜底 + QQ timestamp 接线(inc-233)

日期: 2026-12-12 · 调研时间: 2026-12-12 07:0x 本地 (GitHub 源码/官方文档仓活体实取, 存档 .tmp-build-logs/inc233-research-raw1.json)

## 一、现状与问题

inc-230/231 给六通道(Telegram/Slack/Discord/Rocket.Chat/钉钉/飞书)接了 provider 原生时间戳, 但 IM 入站面还有两块未收口:
- Discord: 只接了可选字段 timestamp(ISO 8601) —— 缺位/非法时直接落路由到达盖印, 而 Discord 的消息 id 本身就是 snowflake, 高位内嵌创建时刻, 是比可选字段更可靠的必带字段(可推导);
- QQ: 完全未接 —— inc-231 调研记录「QQ/企微/公众号/WhatsApp 通道 provider 载荷暂无稳定时间戳面」, 该判断对 QQ 未经官方取证。

本批做两件事: ① Discord snowflake 推导兜底; ② QQ 时间戳面官方取证 + 接线。

## 二、竞品与官方口径(源码/文档活体实取)

### openclaw —— snowflake 推导等价实现 + ingress 必带纪律
- extensions/team-reports/src/sources/discord/index.ts (10981B, 2026-12-12 实取): epochMs = 1420070400000n; 正向推导 const atMs = Number((id >> 22n) + epochMs); 反向游标 ((sinceMs - epochMs) << 22n).toString(); id 经 zod snowflake = z.string().regex(/^\d{1,20}$/) 校验 —— 字符串纪律 + 词法上界。
- extensions/discord/src/monitor/ingress.ts (8240B, 2026-12-12 实取): MESSAGE_CREATE 缺 snowflake id 直接抛 DiscordIngressPayloadError(「payload is missing its snowflake」) —— id 是必带字段; timestamp 用于 @ 提及优先级判定(Date.parse >= now - 15min 新鲜度窗)。

### Discord 官方规范(discord-api-docs 官方文档仓实取)
- snippets/snowflake.jsx + developers/reference.mdx: snowflake = 高 41 位(距 Discord Epoch 的毫秒数) + 5 位 worker + 5 位 process + 12 位 increment; Epoch = 1420070400000(2015 年头几秒); 官方示例 175928847299117063 → >>22 = 41944705796 → +Epoch = 1462015105796 → 2016-04-30 11:18:25.796 UTC(本文档示例值已用 node 位运算复核一致)。

### QQ 官方文档(tencent-connect/bot-docs 官方文档仓实取) —— 修正 inc-231 判断
- docs/develop/api-v2/server-inter/message/send-receive/event.md: C2C_MESSAGE_CREATE / GROUP_AT_MESSAGE_CREATE 等消息事件字段表均含 timestamp(string,「消息生产时间(RFC3339)」), 官方示例 "2023-11-06T13:37:18+08:00"。
- 交叉印证: AniaBot Go 适配器(groupMessageEvent/c2cMessageEvent 结构体 Timestamp string json:"timestamp" // RFC3339)、LangBot Python 适配器(_timestamp_value 按 %Y-%m-%dT%H:%M:%S%z 解析, 失败回落 time.time() 到达时刻 —— 与本项目路由盖印同构的诚实兜底)。
- 取证边界: bot.q.qq.com 文档站为 SPA 壳无法直取正文, 官方 GitHub 文档仓为权威来源; GROUP_MESSAGE_CREATE(群全量)未在该文档页单列, 但为 GROUP_AT 同族事件且第三方适配器同带 timestamp, 接线用格式容错的 normalizeProviderTimestamp 收口(非法 → undefined → 路由盖印), 不依赖取证完备性。
- 结论: inc-231「QQ 暂无稳定时间戳面」判断对 QQ 不成立, 本批修正; 企微/公众号/WhatsApp 未取证, 维持诚实残余声明。

## 三、方案与实现

1. InboundEnvelope.ts 增 deriveSnowflakeTimestamp(raw) 纯函数(与 normalizeProviderTimestamp 同族):
   - 仅收纯数字串(trim 后 /^\d+$/) —— Discord id 在 payload 里是字符串; 数字类型有 > 2^53 精度丢失风险, 不收(openclaw zod 字符串纪律等价; 词法上界从 openclaw 的 20 位改为推导值域守卫, 语义更强且不误拒未来更大的 id);
   - 推导式 ms = Number((BigInt(id) >> 22n) + 1420070400000n);
   - 非安全整数或越界(±8.64e15, 与 normalizeProviderTimestamp 同界)→ undefined;
   - undefined → ChannelRouter 收口盖印到达时刻(inc-230 纪律不变)。
2. DiscordGatewayReceiver: receivedAt = normalizeProviderTimestamp(d?.timestamp) ?? deriveSnowflakeTimestamp(d?.id) —— timestamp 优先, snowflake 兜底(id 必带字段, 可靠度高于可选字段 —— openclaw ingress 纪律等价)。
3. QQGatewayReceiver: receivedAt = normalizeProviderTimestamp(d?.timestamp) —— 官方文档 timestamp = 消息生产时间(RFC3339), normalizeProviderTimestamp 的 Date.parse 形态天然收口(带时区偏移); 缺位/非法 → undefined → 路由盖印。

## 四、适配偏离与超越项

- openclaw 推导在 team-reports 读取侧(游标过滤), 本项目推导在入站信封侧(receivedAt 兜底) —— 用途不同同构等价。
- 校验收口: openclaw 用 zod \d{1,20} 词法上界; 本项目用推导值域守卫(安全整数 + ±8.64e15) —— 语义守卫, 不误拒未来更大 id, 也不放过推导结果不可能的形态。
- 超越 openclaw: Discord 侧 timestamp 优先 + snowflake 兜底的双层结构(openclaw ingress 只要求 id 必带, 未做 timestamp 缺位推导); QQ 侧官方文档取证 + 格式容接收口(LangBot 适配器解析失败才回落, 本项目入参级即容错)。
- 诚实边界: QQ GROUP_MESSAGE_CREATE 事件页未单列取证(同族推断 + 格式容错兜底); 企微/公众号/WhatsApp 时间戳面未取证, 到达盖印为诚实语义。

## 五、验证

- 类型门禁: vue-tsc --noEmit 0 错; tsc -p tsconfig.node.json --noEmit 0 错; eslint 变更文件 0 错(MODULE_TYPELESS_PACKAGE_JSON 警告为既有; no-loss-of-precision 一处已改 Number('...') 调用形态)。
- 定向簇: 6 文件 67/67 绿(inbound-envelope / im-inbound-receivers / qq-gateway-receiver / qq-channel / telegram-poller / inbound-bridge)。
- 新增 7 例: inbound-envelope 庚组 5 例(官方示例值 / 位结构自洽 / 构造一致性 / 非纯数字非字符串族 / 越界界) + im-inbound-receivers Discord 兜底 1 例(官方示例 id → 1462015105796) + qq-gateway-receiver ⑥ 1 例(官方示例 RFC3339 → receivedAt; 缺位 → undefined)。
- 全量 Vitest: 6296 passed, 0 failed, 36 skipped, 486 文件(484 passed + 2 既有环境门控 skip), 时长 489.1s(较 inc-232 基线 6289/0 位移 +7 = 本批新增 7, 零回归)
- 攻击面目录表面 7: 防御行修正 QQ 判断(移出「暂无稳定时间戳面」列)+ 追加 inc-233 句(snowflake 兜底 + QQ 接线), 测试证据行追加 3 个文件指针(守卫 5/5 绿)。
- 目录守卫事件(诚实记录): 首次全量跑中目录路径指针守卫(PATH_REF_RE 命中 tests/electron/src/scripts 前缀)将防御行中外部路径 team-reports/src/sources/discord/index.ts 误判为仓内指针 → 目录改写为文件名形态(全路径保留于本调研文档), 守卫 5/5 绿(仓内 238 指针全存在), 二次全量跑全绿。

## 六、本轮不做(backlog)

- 企微/公众号/WhatsApp 时间戳面取证(未取证前维持到达盖印诚实语义);
- QQ GROUP_MESSAGE_CREATE 事件页单独取证(当前同族推断 + 格式容错);
- 发送者时区上报(openclaw readSenderArrival 三级链等价, inc-230 已登记);
- elapsed 后缀(+30s 多轮时间感知依赖持久会话, inc-230 已登记);
- memory_write 写侧错误语义取证(inc-228 已登记)。

## 参考

- openclaw extensions/team-reports/src/sources/discord/index.ts(2026-12-12 实取, epochMs 常量 + 正反向推导式)
- openclaw extensions/discord/src/monitor/ingress.ts(2026-12-12 实取, snowflake 必带纪律 + 15min 新鲜度窗)
- discord-api-docs snippets/snowflake.jsx + developers/reference.mdx(官方 snowflake 位结构 + Epoch 1420070400000 + 示例值)
- tencent-connect/bot-docs docs/develop/api-v2/server-inter/message/send-receive/event.md(官方 QQ 消息事件 timestamp = 消息生产时间 RFC3339)
- AniaBot bot/adapter/qqofficial/types.go + LangBot adapters/qqofficial/event_converter.py(第三方官方 API 适配器交叉印证)
- docs/release/research-provider-native-timestamps-2026-12-12.md(inc-231 六通道接线调研, 本批修正其 QQ 判断)
