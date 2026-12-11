# 调研报告: IM 入站时间信封 —— openclaw 消息信封纪律的等价适配 (inc-230)

日期: 2026-12-12 · 主线: 时间纪律对标融合(inc-229 时间锚点注入 → inc-230 IM 入站时间信封)
主题: inc-229 给了系统提示一个时钟; 本轮把时间纪律延伸到 IM 入站面 —— openclaw 消息信封等价: 入站消息包一层「通道 + 发送者 + 星期 + 日期 + 秒级时间 + UTC 偏移」的单行信封再交给模型, 消息时序对模型可见, 「今天几号/昨天那条消息」这类相对时间表述获得到达基准。

## 一、开源现状(GitHub 实取 + 活体复核, 2026-12-12)

| 仓库 | 实取文件 | 对本项目启示 |
| --- | --- | --- |
| openclaw/openclaw | docs/date-time.md(4.4KB; 活体复核 sha b6102d4 与归档逐字节一致) | 信封形态 `[WhatsApp +1555 Mon 2026-01-05 16:26:34 PST] message text`; 本地时区默认(配置 → 宿主); 共享消息已知发送者区时按发送者区 stamp; elapsed 后缀(+30s) |
| openclaw/openclaw | src/agents/date-time.ts(8.4KB, inc-229 归档) | readSenderArrival: 发送者时区在消息准入时固定(后续重放不受影响); normalizeTimestamp: Date/秒/毫秒/字符串四形态归一 + timestampMs/timestampUtc 双字段 |
| GitHub 代码搜索 | "Temporal Context" "Current date" language:typescript, 394 命中 | openclaw date-time.ts 居首; 其余命中为 mem0 openclaw 集成配置/DeepResearch 查询改写器等小项目 —— 信封 + 时间上下文纪律的系统化实现为 openclaw 独有, 未发现他平台等价物(取证存档 .tmp-build-logs/inc230-research-raw.json) |

关键事实归纳: ① 信封是 per-message 层(每条消息自带时序), 与 Temporal Context 的 per-turn 层(inc-229 已覆盖)正交互补; ② 时区纪律: 默认本地(用户时区配置 → 宿主), 群聊场景发送者区时优先且在准入时固定; ③ 信封字段取自 provider 可信字段, openclaw 未见发送者字段净化 —— 本项目链路发送者可自设(webhook/三方通道), 净化是必需的超越项。

## 二、本项目现状(缺口盘点)

inc-230 之前 IM 入站链路零时序信息: ChannelMessage 契约(to/from/text/subject/attachments)无时间戳字段, 11 个通道适配器采集侧均未取 provider 时间; InboundBridge 交给 LlmReplyGenerator 的 ReplyContext 只有路由与文本 —— 模型收到「今天几号」「昨天那条消息帮我总结下」无任何到达基准, 相对时间表述靠猜。与 inc-229 前系统提示缺时钟同源, 本轮补 IM 面。

## 三、实现

1. 契约: ChannelMessage 增加可选 receivedAt(毫秒 epoch) —— ChannelRouter 单点收口盖印, 出站消息不携带(出站无到达语义)。
2. 新模块 electron/channel/InboundEnvelope.ts(纯函数, 无 IO): formatInboundEnvelope(通道 + 发送者 + 星期 + 日期 + 时间 + UTC 偏移, 复用 TemporalAnchor inc-229 单一真源)、sanitizeEnvelopeToken(发送者净化)、displayChannelName(11 个 ChannelKind 固定映射, 未知 kind 净化透传)。
3. ChannelRouter.register 单点收口: onMessage 处理器在路由判定前盖印到达时刻 —— 缺位/非有限(NaN/越界)盖当前时刻, 已带合法时间戳(未来 provider 原生时间)保留原值不覆盖。单点 = 所有通道适配器共享, 无需逐通道改动。
4. InboundBridge: ReplyContext 增加可选 envelope 字段(向后兼容), handle 组装信封传入生成器。
5. LlmReplyGenerator: 用户消息 = 信封 + 空格 + 正文(openclaw 信封形态 `[envelope] message text`); 系统提示追加一句声明信封即消息到达时刻、相对时间以信封时刻为基准换算。

## 四、适配与偏离(含超越项)

| openclaw 做法 | 本项目适配 | 偏离理由 |
| --- | --- | --- |
| 信封包裹消息正文 | 信封 + 空格 + 正文拼接进 user 轮 | 本项目 IM 是单轮 chat(无持久会话/无 agent loop), 信封是请求级上下文而非持久消息流; 拼接语义等价且改动面最小 |
| 发送者时区三级链(配置 → 宿主), 群聊发送者区时优先且准入时固定 | 宿主时区(UTC 偏移标签), 到达时刻由路由盖印 | 本项目 11 通道均未上报发送者时区, 三级链无从取第二级; UTC 偏移标签已足够模型换算, 发送者区时上报留 backlog |
| 无实时时钟(委派 session_status) | 信封即到达时刻(盖印即真值) | 信封时刻是消息属性非「现在几点」, 无陈旧问题; inc-229 的 epoch 直给纪律在信封层延续 |
| 信封字段取 provider 可信字段, 未见发送者净化 | 发送者 token 净化(方括号剥离 + 控制字符 + 换行折叠 + 截断 32) | 超越项: 本项目链路发送者可自设(webhook/三方通道), 方括号是信封定界形态, 不净化则发送者可伪造信封边界注入误导时序; 与 untrustedContent 模块定界符中和同精神 |

## 五、测试与门禁

- tests/unit/inbound-envelope.test.ts 新 14 例: 甲 信封纯函数(固定时刻全要素/偏移标签宿主重算对照/发送者缺位无双空格), 乙 发送者净化与通道显示名(方括号剥离/控制字符与换行/超长截断 32/缺位安全/映射表与未知 kind 透传), 丙 非法 receivedAt 回落(锚点恒合法), 丁 ChannelRouter 单点收口(缺位盖印/合法保留/非法重盖), 戊 InboundBridge 信封接线(放行消息携带完整信封/receivedAt 缺位回落不阻塞)。
- tests/unit/llm-reply-generator.test.ts 增 LG-3 2 例: 信封拼进用户消息 + 系统提示声明/信封缺位向后兼容。
- im-inbound-injection-adversarial.test.ts 契约同步 1 处: ctx 字段封闭断言纳入 envelope(时间元数据非执行面), 对抗矩阵仍 18/18 绿 —— inc-228「公共契约变更存量断言同批同步」纪律延续。
- 门禁: vue-tsc 0 错(双 tsconfig), tsc(node) 0 错, eslint 8 文件 0 错(no-useless-escape 首跑捕获即修), 定向 4 文件 44 例绿 + IM 回归簇 61 例绿, 全量 Vitest 6280 passed, 36 skipped, 486 文件, 533.4s(较 inc-229 基线 6265/0 位移 +16 例恰为本批新增 14 + LG-3 2); 全量跑中 1 例 mcp-job-object AppContainer 测试 30s 超时, 单独重跑 4/4 绿(负载 flake, 非本轮改动面, 与 llm-request-timeout 已知负载敏感族同谱)。

## 六、Backlog(登记)

- provider 原生时间戳采集(Telegram message.date / Slack ts 等, openclaw timestampMs/timestampUtc 双字段等价)—— 收口点已预留(合法 receivedAt 保留不覆盖), 逐通道接入即可。
- 发送者时区上报(通道侧 sender TZ → 三级链补全, openclaw readSenderArrival 等价)。
- elapsed 后缀(+30s, 多轮时间感知)—— 依赖持久会话, 与单轮 chat 形态绑定, 暂缓。
- 信封在消息查看器的展示(IMMessageStore 消费 receivedAt)。
