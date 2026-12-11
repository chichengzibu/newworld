# 调研报告: Provider 原生时间戳采集 —— openclaw normalizeTimestamp 纪律的等价适配 (inc-231)

日期: 2026-12-12 · 主线: 时间纪律对标融合(inc-229 时间锚点注入 → inc-230 IM 入站时间信封 → inc-231 provider 原生时间戳采集)
主题: inc-230 的信封到达时刻是「路由接收时刻」(到达盖印); 本轮把 provider 原生时间前置采集 —— 消息真实发送时刻对模型可见, 到达盖印降级为兜底语义。轮询批量延迟与重连补投场景下两者不等价, 原生时间消除该失真。

## 一、开源现状(GitHub 实取, 2026-12-12)

| 仓库 | 实取文件 | 对本项目启示 |
| --- | --- | --- |
| openclaw/openclaw | packages/normalization-core/src/number-coercion.ts(13.5KB, sha 00ac5bd 活体实取) | MAX_DATE_TIMESTAMP_MS = 8.64e15 范围常量; asDateTimestampMs / parseDateStringTimestampMs / parseDateFirstTimestampMs / resolveDateTimestampMs 函数族; isFutureDateTimestampMs 未来检测 |
| openclaw/openclaw | src/agents/date-time.ts normalizeTimestamp(inc-229 归档 + 活体复核) | 五形态收口: Date → getTime; 有限数字 < 1e12 视为秒 ×1000 否则毫秒(Math.round); 字符串 trim 后纯数字串(含小数点或不足 13 位视为秒, 否则毫秒)→ 其余 Date.parse; 非安全整数 → undefined; withNormalizedTimestamp 不覆盖合法既有值(provider 原生保全) |
| GitHub 代码搜索 | resolveDateTimestampMs 命中 17 处 | normalization-core 是 openclaw 跨模块单一真源(gateway / plugin-sdk / agents 复用)—— 「时间归一单点收口」纪律与本项目 ChannelRouter 到达盖印同构 |

Provider 字段契约(公开 API 稳定契约 + 仓内类型佐证): Telegram Bot API Message.date(Unix 秒; 仓内 TelegramUpdate 接口已声明 date?: number); Slack events API message.ts(秒级 epoch 字符串, 如 1733999999.000200); Discord gateway MESSAGE_CREATE timestamp(ISO 8601, 亦可由 snowflake id 推导); Rocket.Chat chats.messages ts(ISO; 仓内 poller 已用作增量水位 lastTs); 钉钉机器人回调 createAt(毫秒); 飞书事件 v2 header.create_time(毫秒字符串)/ v1 顶层 ts(秒级字符串)。

## 二、本项目现状(缺口盘点)

inc-231 之前信封 receivedAt 全部是路由到达盖印 —— 模型看到的是「我们何时收到」而非「用户何时发出」。IM 场景通常接近等价(网络延迟小), 但两类场景失真: ① 轮询型通道(Telegram 长轮询 / Rocket.Chat 轮询)批量投递延迟; ② 重连补投(Discord RESUME / QQ 补发)把历史消息按当前时刻盖印。provider 原生时间前置采集消除这两类失真。

## 三、实现

1. InboundEnvelope.ts 增 normalizeProviderTimestamp(openclaw normalizeTimestamp 五形态收口同构 + ±8.64e15 范围界, 与 TemporalAnchor 同界): Date / 有限数字(秒毫秒启发)/ 数字字符串启发 / Date.parse; 非法 → undefined。
2. 六通道接线 receivedAt = normalize(provider 字段): TelegramPoller(Message.date)、SlackSocketReceiver(event.ts)、DiscordGatewayReceiver(d.timestamp)、RocketChatPoller(m.ts)、DingTalkCallbackServer(payload.createAt)、FeishuCallbackServer(v2 header.create_time ?? v1 payload.ts)。
3. 兜底纪律不变(inc-230): undefined/缺位 → ChannelRouter 收口点盖印到达时刻; 合法 provider 时间不覆盖(路由判定 typeof + isFinite 检查天然保留)。
4. 飞书双 schema: v2 header.create_time 优先, v1 顶层 ts 兜底(?? 链); 数字字符串启发(含小数点或不足 13 位视为秒)恰好覆盖飞书两形态, 无需逐通道单位配置。

## 四、适配与偏离(含超越项)

| openclaw 做法 | 本项目适配 | 偏离理由 |
| --- | --- | --- |
| number-coercion 数字一律毫秒, 秒转换在边界层 | normalize 内置秒启发(< 1e12 界, 与 date-time.ts normalizeTimestamp 一致) | 六通道字段单位不一(秒/毫秒/ISO), 单函数收口是本项目的适配简化; 界值与 openclaw 同源 |
| withNormalizedTimestamp 在消息对象层不覆盖合法既有值 | 等价在路由层(合法 receivedAt 保留), inc-230 已落地 | 同构层, 语义等价; 无需消息对象层再包一层 |
| 发送者时区 readSenderArrival 三级链 | 未做(到达时刻无时区, 信封用宿主 UTC 偏移) | 与 inc-230 同偏离; 发送者时区上报留 backlog |
| 无 provider 时间戳采集的逐通道清单 | 六通道接线 + 未接线通道如实声明(QQ/企微/公众号/WhatsApp 载荷暂无稳定时间戳面) | 诚实语义: 到达盖印是兜底非缺陷, 不编造 provider 不存在的字段 |

## 五、测试与门禁

- tests/unit/inbound-envelope.test.ts 增己组 5 例: Date/秒/毫秒数字、1e12 边界、数字字符串启发(Slack ts 形态 + 飞书毫秒形态)、Date.parse(ISO)、垃圾/缺位/越界回落 undefined。
- tests/unit/telegram-poller.test.ts 增 2 例: message.date → receivedAt 毫秒、date 缺位 → undefined(路由盖印)。
- tests/unit/im-inbound-receivers.test.ts 增 3 断言: Discord timestamp(ISO)、Slack event.ts(秒级字符串)、Rocket.Chat ts(ISO)。
- tests/unit/dingtalk-callback-server.test.ts + feishu-callback-server.test.ts 增 4 断言: 钉钉 createAt(毫秒)、飞书 v2 header.create_time(毫秒)、飞书 v1 ts(秒级)、飞书加密 v2。
- 门禁: vue-tsc 0 错(双 tsconfig), tsc(node) 0 错, eslint 12 文件 0 错, 全量 Vitest 数字见台账 inc-231 记录。

## 六、Backlog(登记)

- Discord snowflake id → timestamp 推导兜底(payload 无 timestamp 字段时, id 高位即毫秒)。
- QQ 官方机器人事件时间戳面取证(平台若提供则接线)。
- 发送者时区上报(openclaw readSenderArrival 三级链等价, inc-230 已登记)。
- elapsed 后缀(+30s 多轮时间感知, 依赖持久会话, inc-230 已登记)。
