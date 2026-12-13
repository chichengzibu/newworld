# 调研: 同失败长提醒窗 —— 未解决故障至多每日提醒一次(inc-266)

> 目标: 关闭 inc-263/264/265 连续挂账 —— 同失败静默窗统一 cooldownMs(缺省 1h), 故障未修复时回执按
> 冷却窗反复重达(每小时噪音面)。对标 openclaw failure-alerts SAME_FAILURE_REMINDER_MS 字面公式,
> 社区参照 Prometheus Alertmanager repeat_interval 同纪律族。

## 一、现状与问题

- inc-263 FailureNoticeGuard 同签名抑制窗 = cooldownMs(缺省 1h, 可配 0..24h); record() 落 expiresAt = now + cooldownMs。
- 持续未修复的失败: 每过一个 cooldown 窗即再通知一次 —— 对日/周频运维场景是小时级噪音(与 openclaw 设计意图相反)。
- inc-263 头注已如实声明该偏离(不另设 24h 长窗); 本轮以独立迭代关闭。

## 二、取证(活体实取)

- openclaw src/cron/service/failure-alerts.ts(本轮自 raw.githubusercontent.com main 再取 30293B, 与 inc263 归档逐字节一致; .tmp-build-logs/inc266-openclaw-failure-alerts.ts):
  - SAME_FAILURE_REMINDER_MS = 24 * 60 * 60_000 冻结常量;
  - 注释原文口径: The same unresolved failure is raised again at most daily, so a fix that did not work is noticed on the next run of a daily or weekly job without hourly noise;
  - 静默窗公式: quietMs = sameFailure ? Math.max(SAME_FAILURE_REMINDER_MS, alertConfig.cooldownMs) : Math.max(0, alertConfig.cooldownMs) —— 同因取大者, 异因仅 cooldown;
  - sameFailure 判定 = job.state.failureAlertIncident.signature === incident.signature(分类签名, inc-265 同族);
  - cooldownMs 配置侧 clampNonNegativeInt(jobConfig ?? globalConfig, 缺省 1h) —— 非负整数无上界, 故 max() 在配置 > 24h 时生效;
  - retry 语义: 静默窗内若上一次通知未送达(previousAlertNotDelivered)则立即重发;
  - 恢复语义: 成功 run 清除 incident + lastFailureAlertAtMs(本项目 reset() 同构等价, inc-263 已建)。
- 社区交叉参照: Prometheus Alertmanager repeat_interval(官方 README 活体实取, .tmp-build-logs/inc266-alertmanager-repeat-interval.txt): If an alert has successfully been sent, wait repeat_interval to resend them —— 告警成功送达后, 未解决告警按 repeat_interval 周期重发, 重发窗独立于首达通知; 代码检索佐证 dispatch/route.go / app/reloader.go / CHANGELOG.md。与 openclaw 同纪律族: 未解决故障需周期性再提醒, 间隔有防噪下界。

## 三、实现

- FailureNoticeGuard: 新增导出常量 SAME_FAILURE_REMINDER_MS = 24h(openclaw 字面公式); record() 窗长改为 now + Math.max(SAME_FAILURE_REMINDER_MS, gov.cooldownMs) —— 同因静默窗至少 24h;
- FAILURE_NOTICE_BOUNDS.cooldownMs.max 自 24h(86_400_000) 提至 7 天(604_800_000): openclaw clampNonNegativeInt 无上界, 提上界使该配置在 24h 地板之上仍有意义(48h 配置 → 静默窗 48h); normalize/resolve 引用同一边界常量, 单点生效;
- shouldNotify 决策逻辑零改动: 抑制判定仍为 expiresAt > now, reason 枚举不变(silent/below-threshold/same-fingerprint/once-window); InboundBridge 零改动;
- store 零改动: schema 不变(expiresAt 数值语义天然承载 24h 窗), 跨重启水合自动生效;
- UI(ImManagement.vue): 通知冷却(秒) 上限 86400 → 604800; 提示文案改为 同一失败静默窗 = max(24 小时, 本值) —— 至多每 24 小时提醒一次(openclaw 等价, 0 = 仅地板)。

## 四、偏离(如实声明)

- 每签名独立窗 vs openclaw scope 级 last-alert 窗: 本项目 fingerprints 每签名独立, 不同签名互不抑制(openclaw 新签名在任何签名上次告警的 cooldownMs 内被抑制 —— 本项目更宽松, inc-263 已声明, 本轮维持每签名独立);
- 未送达 retry 语义(previousAlertNotDelivered 立即重发)不移植: 本项目回执经 InboundBridge 同步发送, 送达失败走发送失败回执路径, 无通知风暴面;
- 上界 7 天 vs openclaw 无上界: 有界纪律优先(项目一贯边界口径), 7 天覆盖运维场景富余。

## 五、测试

- failure-notice-guard 20 → 26 例: 重写冷却到期测试为 max 公式边界(cd=5s: 86_400_999 仍抑制 / 86_401_000 通知); 新增 FN-4 6 例(cd=0 地板主导 / 48h 配置主导 / 提醒再通知续窗 / 不同签名互不受影响 / once 窗长同取 max / 边界 604800000 合法 604800001 丢弃);
- failure-notice-governance-store 14 → 15 例: 新增长提醒窗跨重启保留(重启 10h 后仍抑制, 24h 后通知);
- 定向 failure-notice-guard 26 + failure-notice-governance-store 15 + inbound-failure-notice 9 + failure-cause-classifier 13 = 63 passed 绿;
- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 4 个改动文件 0 错 0 警。

## 六、全量

- 全量: 6780 passed / 0 failed / 36 skipped(6816 例; 512 文件: 510 passed + 2 既有环境门控 skip, 512.04s; 较 inc-265 基线 6773/0/36 位移恰为 +7 例净增 —— failure-notice-guard 6 + failure-notice-governance-store 1, 零回归; 文件数 512 不变)。

## 七、挂账(本轮不做, 如实记录)

- 失败回执跨通道改道(原通道坏时经健康通道送达);
- 分类词表扩充(billing/tls_certificate/format 细类);
- sendGovernance 每群/每账户覆盖(inc-261); dispatch 核算(inc-242);
- 其余 inc-265 台账残余挂账顺延。
