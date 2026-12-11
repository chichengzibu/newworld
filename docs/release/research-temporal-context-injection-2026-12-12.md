# 调研报告: 每轮时间锚点注入 —— openclaw Temporal Context 等价语义 + epoch 直给 (inc-229)

日期: 2026-12-12 · 主线: 记忆能力对标融合(inc-221 显式时序锚 → inc-222 referenceDate 收口 → inc-224 结构化时间窗 → inc-229 时间锚点注入)
主题: 前几轮给了记忆工具「时间参数」, 但模型自己并不知道现在几点 —— 「今天/昨天/上周/最近」这类相对时间表述在模型侧没有换算基准, timeFrom/timeTo、referenceDate、at、asOf 四个时间参数面长期单边空转。本轮补上锚点层: 每轮向系统提示注入时间上下文段(openclaw `## Temporal Context` 等价), 并超越之: epoch 毫秒直给, 模型零换算算术。

## 一、开源现状(GitHub 实取, 2026-12-12)

| 仓库 | 实取文件 | 对本项目启示 |
| --- | --- | --- |
| openclaw/openclaw | docs/date-time.md(4.4KB 实取) | 时间纪律全谱文档: 信封/系统事件/Temporal Context/TZ 配置/12-24 时制检测; 缓存前缀设计动机的原始出处 |
| openclaw/openclaw | src/agents/date-time.ts(8.4KB 实取) | 实现面: TEMPORAL_CONTEXT_HEADING / buildTemporalContextText / resolveUserTimezone / readSenderArrival / normalizeTimestamp |
| openclaw/openclaw | docs/concepts/system-prompt.md(31.6KB 实取) | 缓存边界架构: 稳定内容在边界上, 易变段在边界下 —— 时间上下文置于系统提示外的架构语境 |

openclaw 关键事实(实取原文归纳):

1. 标题常量 `TEMPORAL_CONTEXT_HEADING = "## Temporal Context"`; buildTemporalContextText 输出两行核心: `Current date: YYYY-MM-DD` + `Time zone: IANA 时区名`。
2. 时区解析链(resolveUserTimezone): 配置项 agents.defaults.userTimezone(经 Intl 构造校验)→ 宿主 Intl.DateTimeFormat().resolvedOptions().timeZone → UTC 回落。
3. 无实时时钟: 需要精确当前时间且 session_status 可用时, 追加 `For the exact current time, use session_status.` —— 时钟委派给工具, 提示层只给日期。
4. 注入位置: 当前轮 runtime context 而非系统提示 —— 原文「This section travels in the current-turn runtime context without rewriting earlier messages, so date rollover preserves the complete system prompt and conversation-history prefix for caching」(日期翻页不破缓存前缀是设计动机)。
5. 消息信封: `[WhatsApp +1555 Mon 2026-01-05 16:26:34 PST]` —— 星期 + 秒级时间戳; 群聊场景用发送者到达时区(readSenderArrival, 消息入库即固定); 另有 elapsed 后缀(+30s)。
6. 工具载荷: provider 原生时间戳保留 + 归一化双字段 timestampMs(epoch UTC)/timestampUtc(ISO 8601)—— 不丢原始语义。
7. 12/24 时制: resolveUserTimeFormat 按宿主检测(macOS/Windows)后按进程缓存; 渲染值跟随操作系统与 locale。

GitHub 代码搜索(repo:openclaw/openclaw): "current date" 命中 19 处、"today's date" 命中 7 处 —— 时间纪律分散在 docs/date-time.md、src/agents/date-time.ts、system-prompt.md 三处, 文档 + 实现 + 提示三件套完整。

## 二、本项目现状(缺口盘点)

inc-229 之前全项目零时间注入: LlmAgentBrain 的 SYSTEM_PROMPT 是静态模板, ChatManager 系统提示只有「你是New World智能助手…」一句 + 记忆段, 均无任何时间信息。后果:

- 模型听到「今天几号/上周的会议纪要」无法换算, 只能猜或反问用户;
- memory_search 的 timeFrom/timeTo(inc-224)与 referenceDate(inc-222)、memory_timeline 的 at、memory_graph 的 asOf —— 四个时间参数面工具侧收口完备, 但模型没有换算基准, 相对时间表述填不出参数;
- 时序能力链(inc-214 图召回 → inc-225 排序融合)缺了「输入侧」的最后一环。

## 三、实现

1. 新模块 electron/core/TemporalAnchor.ts(纯函数, 无 IO, 无依赖):
   - resolveTemporalAnchor(nowMs?) → { epochMs, date 'YYYY-MM-DD', time 'HH:mm:ss', weekday '周X', utcOffsetLabel 'UTC+8' 风格, ianaTimeZone }; 缺位/非有限/越界(±8.64e15)入参一律回落当前时刻 —— 锚点恒为合法时刻, 调用方无需防御。
   - formatTemporalAnchorBlock(nowMs?) → 三行: `## 时间上下文` / `当前时间: {date} {time} ({weekday}, {偏移}, {IANA}, epoch ms {ms})` / `相对时间表述(今天/昨天/上周/最近等)以此时刻为基准换算; 本段随每次请求更新。`
2. 注入点两处: LlmAgentBrain.run 组装系统提示(userProfileContext 段后追加); ChatManager.handleNormalChat 基础提示后追加。两处都是每轮重建提示, 锚点无陈旧。
3. memory_search 工具描述同步: timeFrom/timeTo 说明指向「当前时间见系统提示『时间上下文』段」, 模型侧闭环。

## 四、适配与偏离(含超越项)

| openclaw 做法 | 本项目适配 | 偏离理由 |
| --- | --- | --- |
| 注入当前轮 runtime context, 不进系统提示 | 注入系统提示 | openclaw 动机是缓存前缀保全(系统提示 + 历史是跨轮复用前缀, 日期翻页重写会破缓存); 本项目 LlmAgentBrain 与 ChatManager 每轮从头重建系统提示, 不存在可复用缓存前缀, 系统提示注入是最直接且可测的位置 |
| 无实时时钟, 委派 session_status 工具 | 秒级时间 + epoch 毫秒直给 | openclaw「无实时时钟」只在他种场景成立(提示上下文跨轮复用, 注入陈旧时钟比不注入更糟); 本项目每轮重建, 实时时钟无陈旧风险。epoch 直给让模型对相对时间做零换算算术(如「3天前」= epoch - 259200000), 超越 openclaw「只给日期 + 工具委派时钟」 |
| TZ: 配置项 → 宿主 → UTC 三级链 | 宿主 Intl → UTC 两级(resolveTemporalAnchor) | 本项目暂无 userTimezone 配置面; ianaTimeZone + utcOffsetLabel 已返回, 为未来配置化留好接口 |
| 信封星期 + 秒级时间戳 + 发送者到达 TZ | 未做(backlog) | 信封属 IM 入站面(表面 7), 与提示层注入正交; 已登记 backlog |
| 工具载荷 timestampMs/timestampUtc 双字段 | 已有等价物(inc-224 闭区间毫秒时间戳或 ISO-8601 字符串) | 本项目记忆工具时间参数双格式收口 parseReferenceTime, 语义等价 |

## 五、测试与门禁

- tests/unit/temporal-anchor.test.ts(8 例): 解析甲组 5 例(epoch 往返/日期时间格式、Zeller 独立算法交叉验证星期 —— 含闰日 2024-02-29、世纪日 2000-03-01、跨月边界 1999-12-31、UTC 偏移标签宿主重算对照、IANA 与 Intl 一致、缺位/非有限/越界回落), 渲染乙组 2 例(三行结构/默认调用 epoch 直给), 注入丙组 1 例(ChatManager.sendMessage 旧通道系统提示含时间上下文段 —— getProvider mock + 旧管道空步骤旁路)。
- tests/integration/temporal-anchor-wiring.test.ts(1 例): LlmAgentBrain.run 端到端 —— mock LlmClient.prototype.streamChat 捕获请求, 断言系统消息含 `## 时间上下文`/`当前时间:`/`epoch ms`/换算基准声明。
- Zeller 交叉验证用独立同余算法而非实现 getDay 的同源自证; 初版映射表即被交叉验证抓错(2026-12-12 应为周六), 已修 —— 非同源验证的价值当场兑现。
- 门禁: vue-tsc 0 错、tsc(tsconfig.node.json) 0 错、eslint 6 个改动文件 0 问题; 全量 Vitest 6265 passed, 0 failed(36 skipped, 485 文件), 497.5s(较 inc-228 基线 6256/0 位移 +9 例恰为本批新增, 零回归, 本轮无 flake)。

## 六、Backlog(登记)

- openclaw 式消息信封(星期 + 秒级时间戳 + 发送者到达 TZ + elapsed 后缀)→ IM 入站面(表面 7)。
- userTimezone 配置化(agents.defaults.userTimezone 等价, 配置项 → 宿主 → UTC 三级链)。
- 12/24 时制宿主检测(resolveUserTimeFormat 等价, 按进程缓存)。
- 工具载荷归一化双字段审计(本项目 IM 通道是否全部携带 timestampMs/timestampUtc 等价物)。
