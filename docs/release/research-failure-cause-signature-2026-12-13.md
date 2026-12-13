# 调研: 失败通知签名分类化 —— 分类原因忽略 provider 文案漂移(inc-265)

> 目标: 关闭 inc-263/264 挂账 —— FailureNoticeGuard 文本级指纹在 provider 文案微变(请求 id / 时间戳 /
> 措辞差异)时产生新指纹, 同类故障窗内重复通知。对标 openclaw failure-alerts 分类签名。

## 一、现状与问题

- inc-263 指纹 = failureText.trim() + 空白折叠 —— 文案级去重。
- 「rate limit exceeded (req-a)」与「rate limit exceeded (req-b) 429」为同一故障, 但文本不同 → 两条回执。
- openclaw 用分类原因做签名: 「Classified causes ignore changing provider prose; unknown errors stay private」。

## 二、取证(openclaw main, 活体实取)

- packages/gateway-protocol/src/failover-reasons.ts(本轮活体实取 345B, .tmp-build-logs/inc265-openclaw-failover-reasons.ts): FAILOVER_REASONS 冻结枚举 auth / auth_permanent / format / rate_limit / overloaded / billing / server_error / route_unavailable / timeout / tls_certificate / context_overflow / model_not_found / session_expired / empty_response / no_error_details / unclassified / unknown —— 拼写冻结(注释明示 Spellings are frozen)。
- src/agents/failover/signal.ts(本轮活体实取 2229B, inc265-openclaw-failover-signal.ts): FailoverReason 经 normalizeProviderFailoverReason 校验(含 retryDelaysMs 逐项有限非负); FailoverClassification {kind: reason|context_overflow} —— 传输层结构化分类(status/code/errorType/message)。
- failure-alerts.ts(inc263 实取 30289B 重读): 签名 = sha256([status, scope, cause, route.mode, route.channel, route.to, route.accountId, route.threadId, ...target]); cause = errorReason ?? failureNotificationDetail ?? error.trim() —— 分类原因优先于原始文案。

## 三、方案与实现

- 新增 electron/channel/FailureCauseClassifier.ts: 有序关键词启发式分类 auth > rate-limit > cooldown > overloaded > timeout > network > model-config > unknown(中英双语 needles, 大小写不敏感, 匹配前先归一空白 —— 不规则空白不得让单空格关键词失配); 类别与 openclaw 冻结枚举可映射者对齐(auth / rate_limit→rate-limit / overloaded / timeout / model_not_found→model-config), 另设 network(连接族)与 cooldown(ChannelSendGuard 内部拒绝)。
- 签名 failureNoticeSignature: 分类命中 → cause:<类别>(跨文案稳定); 未命中 → text:<归一指纹>(未知错误保持文本级去重); 空/纯空白 → ''(无法签名, guard 不去重照常通知)。scope 维度由 guard scopeKey 承担(openclaw 签名含 scope/route 的等价分层)。
- FailureNoticeGuard 接入: shouldNotify/record 内部以签名入窗(fingerprints 字段存签名, 字段名保持史试口径 —— 持久化 schema 兼容); normalizeFailureFingerprint 移入分类器并原路重导出(既有导入路径不变); InboundBridge 零改动。
- 偏离(如实声明): (1) openclaw 在传输/provider 层以结构化 FailoverSignal 分类, 本项目失败仅存错误文本 → 关键词启发式(诚实声明, 误分类风险由 unknown 回落兜底); (2) 不做 sha256 —— 签名直接可读(cause:rate-limit), 作用域已由 scopeKey 分层; (3) 不另设 billing/tls_certificate/format 等类(v1 无对应失败源, 出现即 unknown 回落)。

## 四、测试

- 新增 tests/unit/failure-cause-classifier.test.ts 13 例: FCC-1 分类 9(auth/rate-limit/cooldown/overloaded/timeout/network/model-config 各族 + unknown 回落与大小写不敏感 + 顺序优先级) + FCC-2 签名 4(跨文案稳定/unknown 文本回落/空签名/归一行为不变)。
- inbound-failure-notice.test.ts 追加 IFN-3 2 例: 文案漂移同因抑制(rate limit (req-a) vs (req-b) 429 → 第二条 same-fingerprint 抑制)/unknown 错误文本回落各自通知。
- 回归: failure-notice-guard 20 + failure-notice-governance-store 14 + inbound-failure-notice 原 7 = 41 绿(文本级行为在 unknown 族不变)。

## 五、验证

- 定向: failure-cause-classifier 13 + inbound-failure-notice 9 + failure-notice-guard 20 + failure-notice-governance-store 14 = 56 passed 绿。
- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 5 个改动文件 0 错 0 警。
- 全量: 6773 passed / 0 failed / 36 skipped(6809 例; 512 文件: 510 passed + 2 既有环境门控 skip, 521.35s; 较 inc-264 基线 6758/0/36 位移恰为 +15 例净增 —— failure-cause-classifier 13 + inbound-failure-notice 2, 零回归; 文件数 511 → 512(failure-cause-classifier.test.ts 新文件))。

## 六、Backlog(如实挂账)

- 同失败长提醒窗独立项(SAME_FAILURE_REMINDER_MS 24h 与 cooldownMs 分离);
- 失败回执跨通道改道(原通道坏 → 回执经健康通道送达);
- 分类词表扩充(billing / tls_certificate / format 等 openclaw 冻结族对应失败源出现时);
- sendGovernance 每群/每账户覆盖(inc-261 挂账); dispatch 核算(inc-242 挂账);
- isBotOwnedThread/requireMentionInBotThreads + 线程根作者判定; conversations.history hydration。
