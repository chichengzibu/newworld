# 出站发送失败治理 调研与实现报告（inc-236）

日期：2026-12-12 ｜ 迭代：inc-236 ｜ 主题：每通道失败冷却 + 发送失败台账（dead letter 语义）+ 分块部分失败语义

## 一、现状与问题

inc-234/235 给 6 通道接了长度分块后，出站链路为 ChannelRouter.send → RetryPolicy（3 次尝试、1s/2s/4s 退避）→ channel.send。逐条检视后确认两个真实投递缺陷：

1. 失败风暴：InboundBridge 自动回复由入站消息触发。出站通道坏掉（token 失效、网络断、平台限流）时，每条入站消息都会触发 3 次退避重试（约 7 秒），入站量越大越猛敲已坏通道 —— 既拖慢入站处理，又给平台侧制造无意义请求。
2. 静默失败：send:fail 只是一个 EventBus 事件，无失败记录留存。分块发送中途失败（第 2 块失败、第 1 块已投递）时，上层无法得知「已投递至第 N 块」—— 用户视角整条消息像全败，排障视角无据可查。

## 二、竞品口径（openclaw 活体实取，存档 .tmp-build-logs/inc236-research-raw1..7.json）

1. 重启冷却 —— src/gateway/channel-health-monitor.ts（7776B 实取）：5 分钟健康检查（DEFAULT_CHECK_INTERVAL_MS = 5 * 60_000）+ 60 秒启动宽限（DEFAULT_MONITOR_STARTUP_GRACE_MS）+ 每账户重启冷却 DEFAULT_COOLDOWN_CYCLES = 2 个检查周期（10 分钟）；终端态 terminal-disconnect / blocked 不复活；supervisor 拥有尝试阶梯（crash-loop 通道达终态 give-up，健康监控不得重置阶梯）。纪律内核：失败依赖不得被无界猛敲，冷却与终态都要有界。
2. 失败告警冷却去重 —— src/cron/service/failure-alerts.ts（30289B 实取）：DEFAULT_FAILURE_ALERT_COOLDOWN_MS = 60 * 60_000（1 小时告警去重冷却）+ SAME_FAILURE_REMINDER_MS = 24h（同一未解决失败至多每日再提醒）+ DEFAULT_FAILURE_ALERT_AFTER = 1。纪律内核：失败信号冷却去重，避免告警风暴。
3. 重试预算有界 + 死信 —— src/channels/message/ingress-retry-policy.ts（7227B 实取）：DEFAULT_INGRESS_RETRY_MAX_ATTEMPTS = 8、DEFAULT_INGRESS_RETRY_DEAD_LETTER_MIN_AGE_MS = 24h、base 1s / max 3min。纪律内核：重试预算有限，超出进死信留存。
4. 死信可见可重投 —— src/commands/channels/dead-letters.ts（3712B 实取）：死信条目带 id / reason / attempts / failedAt，CLI 可 list 可 resubmit（重投后运行时默认 5 分钟内重试）。纪律内核：失败条目可检视。
5. 部分失败语义 —— src/infra/outbound/deliver-types.ts（8291B 实取）：文件头注明「Delivery result types define the normalized channel send contract plus partial-failure metadata for multi-payload outbound sends」；OutboundDeliveryError 携带 results / payloadOutcomes / sentBeforeError / stage；OutboundPayloadDeliveryOutcome 每 payload 状态 sent / suppressed / failed（failed 带 sentBeforeError）；PlatformMessageNotDispatchedError 为「确定未开始投递」的类型化错误（retryable 标志区分永久拒绝与可重试，注释明确 never use after an ambiguous send）。
6. 出站队列健康 —— src/gateway/health/delivery-queue.ts（2943B 实取）：SQLite 投递队列失败条目计数进健康摘要（countFailedDeliveryQueueEntries），存储读失败不得拖垮健康端点。
7. 发送结果规范化 —— src/plugin-sdk/channel-send-result.ts（5436B 实取）：OutboundDeliveryResult 统一形态（channel 戳记 + 空消息 id 哨兵），失败转 Error 抛出。
8. 本仓既有共识 —— electron/agent/RetryPolicy.ts 设计注记（业界调研）：熔断三态 closed → open → half_open；连续失败开闸；30-60s 冷却；half_open 限量探测；成功才完全关闭；full jitter 退避；Retry-After 优先。

【偏离声明（如实）】openclaw 的冷却族作用于入站运行时重启与 cron 失败告警；其出站路径没有每通道发送冷却 —— 出站可靠性靠 durable 投递队列（sendDurableMessageBatch / DurableFinalDeliveryRequirement）+ SQLite 死信。本模块是出站发送路径自身的冷却治理，与 durable 队列是不同层次的纪律。

## 三、方案与实现

1. 新增 electron/channel/ChannelSendGuard.ts（纯模块，可注入时钟与阈值）：
   - 每通道连续失败计数；达阈值（默认 3 次用户可见发送失败；每次发送内部已有 RetryPolicy 3 次尝试）臂冷却（默认 60_000 ms —— 业界共识 30-60s 区间上沿，与 openclaw 60 秒族常量同量级）。
   - canAttempt 门：冷却窗内 allowed=false + retryAfterMs 倒数（fail-fast，0 请求）。
   - half-open 语义：冷却期满后下一次发送即探测；成功完全重置（计数与冷却清零），失败重臂冷却 —— 无需显式探测计数，失败重臂本身就是纪律。
   - 失败台账（dead letter 轻量语义）：每次最终失败与每次冷却拒绝都入内存 FIFO 台账（上限 200 条），条目带 id / channelId / ts / error / partial / sentChunks / totalChunks / cooldownArmed / rejectedByCooldown / cooldownRemainingMs；ledgerFor 按通道过滤；冷却拒绝不延长冷却（冷却由自身计时器有界）。
   - getCooldownState 对外暴露冷却状态（健康检查 / UI 检视预留）。
2. MessageChunker 新增部分失败语义（对标 openclaw OutboundDeliveryError 的块级等价）：
   - ChunkSendError extends Error：sentChunks / totalChunks / cause；message 恒含原始错误文本（保全既有测试子串匹配纪律）。
   - sendChunksSequentially(chunks, sendOne)：逐块 await；任一块失败抛 ChunkSendError 携带已发块数；sendOne 自身抛 ChunkSendError 原样重抛；空数组 0 次调用。
3. ChannelRouter 接线：
   - sendGuard 为 router 实例属性（每实例独立，测试单例重置天然隔离）。
   - send() 先过冷却门（fail-fast：channel.send 完全不调用、0 请求，send:fail 事件带 cooldown / retryAfterMs，拒绝入台账），再走既有 RetryPolicy（不变），成功 recordSuccess、最终失败 recordFailure。
   - send:fail 事件增强：cooldown（是否臂冷却）/ retryAfterMs / partial（ChunkSendError 时携带 sentChunks / totalChunks）。
4. 六通道重构（Telegram / Discord / Slack / WhatsApp / 企业微信 / 公众号）：for-of 循环 → sendChunksSequentially 回调；行为等价（顺序、任一块失败即抛、空文本 0 请求）；错误消息保留原文子串，既有 /HTTP 429/、/HTTP 502/ 等断言不受影响。
5. 附带修复：WechatWorkChannel.ts 文件尾无换行（HEAD 既有瑕疵，历次 --check 不拦截无 EOF 换行）—— 按项目纪律补一个 CRLF。

## 四、与 openclaw 的偏离与超越项

偏离（有意为之）：
1. openclaw 死信为 SQLite 持久化 + 24h 保留 + 可 resubmit；本处为内存 FIFO 台账（200 条）只记不重投。理由：本仓无 SQLite 投递队列基建；自动重投在平台无事务语义下有重复投递风险，用户手动重发入口仍在。持久化留 backlog。
2. openclaw 重试预算消息级有界（ingress maxAttempts 8 → 死信）；本处出站维持消息级 RetryPolicy 3 次 + 新增通道级冷却，两层纪律并存（消息级重试治瞬时故障，通道级熔断治持续故障）。
3. openclaw 冷却常量分散于健康监控（10min 重启冷却）与告警（1h/24h 去重）；本处收敛为单一出站冷却参数（60s），取值依据见第三节。

超越项：
1. 块级部分失败语义接入直发路径：openclaw 的 OutboundDeliveryError 在 payload 级且依赖 durable 投递栈；其直发 chunk 路径无 sentChunks 级上报。本处六通道全部经 sendChunksSequentially，中途失败即得「已投递至第 N 块」并写入台账与事件。
2. 冷却 fail-fast 接入统一发送入口：直接保护 InboundBridge 自动回复风暴（openclaw 健康监控治理运行时连接，不治理每消息发送风暴；本处是每发送门）。
3. 可检视性：注入时钟 + getCooldownState + 台账全字段，确定性测试可钉住冷却全状态机（openclaw 健康监控经 scheduler 注入，无对应单测面证据）。

## 五、验证

- 集群测试：channel-send-guard（新增 21 例）/ ChannelRouter / channel-length-chunk-wiring / message-chunker / telegram-channel / DiscordChannel / WhatsAppChannel / inbound-bridge 共 8 文件 102 passed / 8 skipped（110 项），0 失败。
- 门禁：vue-tsc 0 错误；tsc（node 配置）0 错误；eslint 变更 10 文件 0 错误。
- 过程事件如实记录：① tsc TS18048（ChannelSendGuard.getCooldownState 中 st 与 st.cooldownUntil 关联性无法推断）—— 重构为合并守卫消除；② eslint prefer-const 警告 1 处（测试内 let t 未重赋值）—— 改 const。均为类型/风格修正，非逻辑缺陷。
- 全量 Vitest：Test Files 487 passed | 2 skipped (489)；Tests 6347 passed | 36 skipped (6383)；Duration 494.26s；0 失败（较 inc-235 基线 6326/0/488 位移 +21 例 +1 文件恰为净增，零回归）。

## 六、本轮不做（诚实残余与 backlog）

1. 台账持久化（SQLite，对标 openclaw 24h 死信保留）+ 死信检视/重投 UI。
2. 失败冷却 UI 可视化（健康面板冷却态、消息查看器失败记录展示）。
3. 「确定未投递」错误分类（PlatformMessageNotDispatchedError 等价）：需逐平台错误码取证（哪些错误确定 0 投递），本轮未做。
4. 企微/公众号/WhatsApp 时间戳面取证、QQ GROUP_MESSAGE_CREATE 事件页、发送者时区上报（既有 backlog 延续）。
5. config-driven 冷却参数（阈值/冷却时长接入 IMConfigStore，待配置面扩展）。
6. 字素簇拆分评估（inc-234 backlog 延续）。

## 参考

- 实取存档：.tmp-build-logs/inc236-research-raw1.json … raw7.json（openclaw cooldown/backoff/retry-after/dead-letter/delivery-failed 检索、channel-health-monitor.ts、channels-status-issues.ts、telegram error-policy、discord retry、outbound deliver facade、delivery-merge、feedback-reflection、health delivery-queue、dead-letters 命令、failure-alerts、channel-outbound-sdk、ingress-retry-policy、deliver-types、channel-send-result）。
- 实取脚本：.tmp-build-logs/fetch-research-inc236.mjs … fetch-research-inc236g.mjs。
- 代码变更：electron/channel/ChannelSendGuard.ts（新增）、MessageChunker.ts、ChannelRouter.ts、SlackChannel.ts、TelegramChannel.ts、DiscordChannel.ts、WhatsAppChannel.ts、WechatWorkChannel.ts、WeChatChannel.ts；tests/unit/channel-send-guard.test.ts（新增）。
