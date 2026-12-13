# 调研: 失败通知治理 —— 生成/发送失败回执的去重 + 冷却 + 阈值门控(inc-263)

> 目标: 用户可见失败回执(生成失败诚实回执 / 发送失败回执)不再刷屏 —— 对标 openclaw 三族融合,
> 并补齐发送失败对用户静默的缺口。主题来自 inc-262 交付报告的 backlog 首项。

## 一、现状与问题

- 生成失败诚实回执无去重: 同类故障(如模型未配置 / 限流)持续期间, 每条入站消息都回一条相同回执, 群聊刷屏。
- 发送失败对用户完全静默: 仅 im:channel:reply:failed 事件 + 台账入记, 用户不知道消息没发出去 —— 与「生成失败不静默吞掉」纪律不对称。
- 无策略面: 无法按通道选择 照常 / 窗内一次 / 静默, 也无法配阈值与冷却。

## 二、取证(openclaw main, 活体实取 + 归档重读)

- sent-thread-cache.ts failure-notice 族(inc260 归档 .tmp-build-logs/inc260-openclaw-slack-sent-thread-cache.ts 重读): 指纹 = failureText.trim().replace(/\s+/gu, " "); scope 键(线程/通道)记录最后送达指纹, 同指纹窗内抑制重复送达; MAX_FAILURE_NOTICES = 1000 有界; recordDelivered 仅送达后记录; complete() 健康回合清除使下一次失败可再通知。
- telegram-error-policy.ts(inc261 归档 .tmp-build-logs/inc261-openclaw-telegram-error-policy.ts 重读): errorPolicy always/once/silent 三值; scope → messageKey → expiresAt 两级 map; 冷却缺省 4h(14_400_000ms); 访问时剪除过期项, scope 数 > 100 全局剪除。
- cron/service/failure-alerts.ts(本轮活体实取 30289B, .tmp-build-logs/inc263-openclaw-failure-alerts.ts): after 阈值(连续失败达 N 才通知, 缺省 1); cooldownMs 缺省 1h; SAME_FAILURE_REMINDER_MS = 24h 同失败长提醒窗; cooldown 持久化于 job state 使重启不刷屏; 通知签名 sha256(分类原因忽略 provider 文案漂移); 恢复(成功 run)清除 incident 使下一次失败再通知。
- 社区/学术参照: 本设计与告警治理同构 —— Prometheus Alertmanager group_by + group_interval(scope 分组 + 窗内去重), PagerDuty incident grouping(同签名事件归并为单一 incident), 重试侧指数退避 + 抖动(AWS 架构博客)属发送重试治理, 与通知治理分层 —— 本项目 ChannelSendGuard(inc-236/261)管重试侧, 本轮 FailureNoticeGuard 管通知侧, 分层与业界一致。

## 三、方案与实现

- 新增 electron/channel/FailureNoticeGuard.ts: 纯内存状态机, scope → { 指纹 → 冷却截止, 连续失败计数 }; 决策与记录分离(shouldNotify 纯读, record 仅回执送达后调用 —— openclaw recordDelivered 纪律); 时钟可注入(测试确定性); scope 上限 1000 逐出最早(MAX_FAILURE_NOTICES 有界纪律等价)。
- 三族融合: 指纹归一(trim + 空白折叠, sent-thread-cache 族) + 按指纹冷却窗(telegram-error-policy 两级 map 结构) + afterFailures 阈值(failure-alerts after)。
- 策略面: IMConfig.failureNoticeGovernance = { policy: always/once/silent, cooldownMs, afterFailures }; normalizeFailureNoticeGovernance 有界归一(冷却 0..24h, 阈值 1..100, 非法字段逐项丢弃回落缺省 —— inc-261 normalizeSendGovernance 纪律等价)。
- InboundBridge 接线: 生成失败回执经治理门(抑制不吞事件 —— reply:failed 照常发布并附 noticeSuppressed 原因); 新增发送失败诚实回执(同治理, 回执送达失败不再通知 —— 无递归); 健康回复 → reset 恢复(openclaw complete()/recovery 等价); 失败回执送达 → record 臂窗。
- UI: ImManagement 通道配置弹窗新增三项 —— 失败通知策略(下拉) / 通知冷却秒数(0..86400) / 失败阈值(1..100); 空值 = 不写(跟随缺省)。
- 偏离(如实声明): (1) 治理状态为内存态, openclaw cron 冷却持久化于 job state 跨重启 —— 持久化留 backlog; (2) 同失败长提醒窗未另设 24h 独立项, 统一 cooldownMs(缺省 1h, 可配至 24h); (3) scope 键无 accountId/teamId 层(单账号通道); (4) telegram 族缺省 4h, 本项取 failure-alerts 族缺省 1h(更宽容, 可配)。

## 四、测试

- 新增 tests/unit/failure-notice-guard.test.ts 20 例: 指纹归一 2 + scope 键 2 + 配置归一与解析 5 + 决策与记录 11(首次通知/同指纹抑制/不同指纹/指纹归一等价/冷却到期/once/silent/afterFailures 阈值/reset 恢复/空指纹不落窗/有界逐出)。
- 新增 tests/unit/inbound-failure-notice.test.ts 7 例: 首次送达与二次抑制(事件携 noticeSuppressed) / 不同原因各自通知 / 失败-恢复-再失败再通知 / silent 不发回执 / afterFailures=2 阈值 / 发送失败回执尝试 / 回执送达臂窗后二次抑制。发送失败用例经 vi.spyOn(router, send) 控制结果, 避开 RetryPolicy 真实退避。
- 回归: inbound-bridge 26 + im-inbound-injection-adversarial 18 = 44 绿(既有失败回执行为在缺省策略下不变 —— 首次失败仍通知)。

## 五、验证

- 定向: failure-notice-guard 20 + inbound-failure-notice 7 + inbound-bridge 26 + im-inbound-injection-adversarial 18 = 71 passed 绿。
- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 6 个改动文件 0 错 0 警。
- 全量: 6744 passed / 0 failed / 36 skipped(6780 例; 510 文件: 508 passed + 2 既有环境门控 skip, 513.88s; 较 inc-262 基线 6717/0/36 位移恰为 +27 例净增 —— failure-notice-guard 20 + inbound-failure-notice 7, 零回归; 文件数 508 → 510(2 新测试文件))。

## 六、Backlog(如实挂账)

- 治理状态持久化(openclaw cron job state 持久化等价 —— 重启不刷屏; 可走 persistedJson 快照族, inc-262 已铺路);
- 通知签名分类化(sha256 分类原因, 忽略 provider 文案漂移 —— 本项目指纹为文本级, 文案微变会重复通知);
- 同失败长提醒窗独立项(SAME_FAILURE_REMINDER_MS 24h 与 cooldownMs 分离);
- sendGovernance 每群/每账户覆盖(inc-261 挂账); dispatch 核算(inc-242 挂账);
- 失败回执的跨通道改道(生成失败时原通道坏 → 回执经健康通道送达, 现仅原路)。
