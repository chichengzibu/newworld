# 调研: 失败回执送达追踪 —— 未送达回执跨重启可见(inc-267)

> 目标: 关闭 inc-263/264/265/266 挂账「失败回执跨通道改道」—— openclaw 实际机制取证后确认为送达追踪
> (delivery trace) 而非健康改道。实现 openclaw lastFailureNotificationDelivery* 追踪字面等价,
> 补齐「回执发送失败零痕迹」可观测缺口。

## 一、现状与问题

- InboundBridge 实读: 生成失败回执发送失败(result.ok=false 且 failureFingerprint 非空)时无 record / 无日志 / 无追踪 —— 治理态全 ignorant;
- 发送失败回执未送达(notice.ok=false)时无记录; 异常分支仅一行日志无状态;
- 隐式重试存在(指纹未 record → 同因下次失败再通知), 但未送达事实零痕迹, 重启后亦不可见。

## 二、取证(活体实取)

- openclaw src/cron/service/failure-alerts.ts(inc266 活体再取 30293B 与 inc263 归档逐字节一致, .tmp-build-logs/inc266-openclaw-failure-alerts.ts):
  - L56-69 failureNotificationDeliveryFromJobState: 自 job.state 读 lastFailureNotificationDeliveryStatus / lastFailureNotificationDelivered / lastFailureNotificationDeliveryError; status 缺位或 not-requested → undefined;
  - L418-440: previousAlertNotDelivered 时静默窗内仍重发(return retry) —— 未送达回执不因冷却窗永久丢失;
  - 追踪字段为 job state 一等公民, 重启保留。
- packages/gateway-protocol/src/schema/cron.types.ts(本轮活体实取 200, ECONNRESET 一次后重试成功):
  - CronCompactJob 投影 Pick<Job['state'], ... lastFailureNotificationDelivered | lastFailureNotificationDeliveryStatus | lastFailureNotificationDeliveryError> —— 送达追踪经列表读模型对外可见(可观测面, 非藏态)。
- 代码检索(api.github.com /search/code repo:openclaw/openclaw, 8 文件): job-read-view.ts / server-cron-plugin-job.ts / cron-list-projection.ts / cron.types.ts / startup-run-repair.ts / runtime-maintenance.worker.ts 等 —— 写入/投影/修复/维护全链路引用。
- 取证存档: .tmp-build-logs/inc267-openclaw-delivery-trace.txt。

## 三、结论: 机制修正与选题

- 挂账措辞「失败回执跨通道改道」是推测性解读; openclaw 实际机制是送达追踪 + 未送达重试 + 读投影可见,
  而非健康改道(alternateRoute 为配置性显式路由解析, 与通道健康无关);
- 本项目事件驱动模型已有隐式重试(未 record 指纹下次失败再通知), 真缺口是追踪的可观测面 —— 本轮实现追踪等价与可见面;
- 跨通道改道不采纳: 本项目回执面向原会话用户, 无用户身份跨通道映射; 台账以机制修正如实关闭。

## 四、实现

- FailureNoticeGovernanceStore: 条目可选 receiptTrace {atMs, error} —— 兼容扩展不升 schema 版本(旧版降级读取优雅丢弃该字段, 无迁移损失);
  coerce 逐条形状校验(atMs 有限非负数, error 非空串, 截断 FAILURE_RECEIPT_TRACE_ERROR_MAX = 500); pruneExpiredFingerprints / save 保留该字段;
- FailureNoticeGuard: markReceiptUndelivered(scopeKey, errorText)(trim + 截断 500 + 空回落 unknown)写追踪并落盘;
  record() 送达成功清除追踪(delivered 状态推进等价); reset() scope 整清含追踪; receiptTraces() 快照读投影; hydrate 跨重启恢复;
- InboundBridge 三点接线: 生成失败回执发送失败 → mark + log.warn(不再静默丢失); 发送失败回执未送达 → mark + log.warn;
  发送异常 → mark + log.warn; 新增公开方法 noticeReceiptTraces();
- IPC 可见面: channel:send-guard-state 响应行增可选 noticeTraces(按通道聚合, scopeKey 前缀 = channelId); 零新增 IPC 通道(既有通道响应形状扩展);
  channelRegistry SendGuardStateView 类型 + electron-api.d.ts 同步;
- UI: 失败冷却面板行增「回执未送达 · N」danger 标签(title 展示错误 + 距今分钟, 至多 3 条); cooldownRows 过滤含追踪行; 提示文案同步。

## 五、偏离(如实声明)

- 追踪语义简化: openclaw status 枚举(not-requested / delivered / failed 族)简化为「有追踪 = 未送达」(送达即清除) ——
  事件驱动模型无需 not-requested 态(回执失败即发), 如实声明;
- 未送达重试未独立持久化: 隐式重试(未 record 指纹)已等价, 追踪只承载可观测面;
- 跨通道改道不做: 见三机制修正, 本项目回执无用户身份跨通道映射;
- receiptTrace 兼容扩展不升 schema 版本: 旧版读新文件优雅丢字段(无迁移损失), 新版读旧文件缺字段(等价无未送达回执)。

## 六、测试

- failure-notice-guard 26 → 30 例(FN-5 4 例: 快照可见/trim/空回落 unknown + 500 有界 + record 清除 + reset 清除);
- failure-notice-governance-store 15 → 18 例(save/load 往返 + 非法形状丢字段保留条目 + prune 保留 + 跨重启水合);
- inbound-failure-notice 9 → 12 例(IFN-4 3 例: 生成回执失败追踪 + 发送回执失败追踪 + 重试送达成功清除);
- 定向 failure-notice-guard 30 + failure-notice-governance-store 18 + inbound-failure-notice 12 + failure-cause-classifier 13 = 73 passed 绿;
- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 10 个改动文件 0 错 0 警。

## 七、全量

- 全量: 6790 passed / 0 failed / 36 skipped(6826 例; 512 文件: 510 passed + 2 既有环境门控 skip, 523.30s; 较 inc-266 基线 6780/0/36 位移恰为 +10 例净增 —— failure-notice-guard 4 + failure-notice-governance-store 3 + inbound-failure-notice 3, 零回归; 文件数 512 不变)。

## 八、挂账(本轮不做, 如实记录)

- sendGovernance 每群/每账户覆盖(inc-261); dispatch 核算(inc-242);
- 分类词表扩充(billing/tls_certificate/format 细类); requireMention 每群覆盖(inc-259); first/batched 单次模式(inc-258); Slack 域缺省 off(inc-258);
- isBotOwnedThread/requireMentionInBotThreads + 线程根作者判定; conversations.history hydration;
- 其余平台活性原语取证(网络不可达); root_id 直发(inc-257); 跨目标继承(inc-257); quote 文本(inc-255);
- Slack 父消息删除回落(inc-255); 钉钉 getsendresult(inc-241); openclaw-gateway-http-adversarial 测试隔离修复。
