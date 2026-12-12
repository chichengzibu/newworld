# 死信有界自动重投调度 调研与实现报告（inc-242）

日期：2026-12-12 ｜ 迭代：inc-242 ｜ 主线：出站失败治理收尾（inc-236 冷却+台账 → inc-239 死信持久化+重投 → inc-240 冷却态可视化 → inc-241 投递确定性分类 → inc-242 有界自动重投调度）

## 一、现状与问题

inc-241 给重投装上了风险分级确认（确定未投递可安全重投，其余先请用户确认），但重投动作仍全手动：用户须打开 IM 管理页逐条检视台账再点重投。openclaw 的等价纪律是 resubmit 把保留的失败原子归还队列后由 runtime 在有界窗口内重试 —— 对「确定未投递且有载荷」的条目，自动重投应当在有界预算内发生，不确定的才留人工。本轮关闭 backlog「重投自动重试调度」残余。

## 二、取证（活体实取）

存档 .tmp-build-logs/inc242-research-raw1.json（2026-12-12T01:46Z 实取）：
1. openclaw src/channels/message/ingress-queue.ts（21112B 实取）：resubmit(id) 原子归还保留失败到队列，kind 语义齐备（resubmitted 带 previous failed record / not-found / active / completed / unrecoverable）；prune 纪律（pendingTtlMs / completedTtlMs / failedTtlMs + 各状态 maxEntries + protectIds）—— 死信的保留与清理皆有界。
2. openclaw src/channels/message/ingress-retry-policy.ts（inc-236 取证档 raw7 复用）：重试预算有界 DEFAULT_INGRESS_RETRY_MAX_ATTEMPTS = 8 + 死信保留龄 DEFAULT_INGRESS_RETRY_DEAD_LETTER_MIN_AGE_MS = 24h。
3. openclaw src/commands/channels/dead-letters.ts 注记（inc-239 取证复用）：resubmitted 后 runtime 5 分钟内重试 —— 重试窗口有界，不是无限重投。

## 三、方案与实现（与 openclaw 的偏离如实声明）

1. DeadLetterAutoRetry.ts（新）：纯谓词 isAutoRetryEligible + 调度器 DeadLetterAutoRetry。
   - 合格性四条件全满足：有保留载荷 + certainty === definitely-not-delivered（inc-241 协同：无重复投递风险）+ attempts < 3 + 距上次留痕 >= 60s。
   - possibly-delivered / unknown / 旧记录缺位 certainty 一律留人工裁决 —— inc-241 分级确认纪律不被自动化绕过。
   - 有界：每条目至多自动重投 3 次（计满转人工），每 60 秒扫描一轮。较 openclaw maxAttempts 8 族 + 5 分钟窗口保守：本项目单进程无 durable queue，保守口径如实。
   - 零新投递路径：重投复用 ChannelRouter.resendFailed（载荷/冷却门/台账语义全复用）。
   - 冷却预检：当前处于冷却的通道跳过且不消耗尝试（避免制造拒绝记录刷屏台账），期满下一轮再试；重发前复核合格性（台账可能已被并行人工重投/上一轮改变）。
   - 状态不另持久化：合格性由持久台账字段派生（certainty / payload / attempts / ts —— inc-239 持久化为基座），重启后扫描自然恢复；单轮失败只 warn 非致命（存储故障不拖垮发送路径同纪律）。
2. ChannelRouter.ts：send() 返回增 rejectedByCooldown?: boolean（冷却门拒绝标志）；resendFailed 在 rejectedByCooldown 时不调 markResubmitAttempt —— 冷却门拒绝不构成真实投递尝试，不消耗尝试计数（attempts 只在请求到达平台时递增，openclaw attempts 纪律同精神）。
3. bootstrap.ts：initChannels 在 attachSendFailureLedger 之后挂接全局单例；shutdownChannels 停止并复位实例（无后台定时器残留，重启后可再拉起）。
4. UI：IM 管理页死信台账面板提示行载明自动重投语义 —— 「确定未投递的条目会在 3 次以内自动重投（每分钟一轮，有界）；其余条目需手动重投」。

## 四、测试

1. dead-letter-auto-retry.test.ts（新，12 例）：常量纪律（3 + 60000）；纯谓词 6 例（合格 / 无载荷 / possibly-delivered+unknown+缺位三形态 / 计满与计满-1 / 间隔边界 == 与差 1ms / 自定义 maxAttempts 与 intervalMs 覆盖）；sweep 纪律 4 例（只重投合格条目 / 冷却预检跳过不耗尝试 / 重入防护上轮挂起跳过新一轮 / 台账读取抛错非致命）；生命周期（start 幂等不叠加定时器 + 按间隔扫描 + stop 生效重复 stop 不抛，fake timers + getTimerCount 钉住）。
2. ChannelRouter.test.ts 追加 2 例：冷却门拒绝 → send 返回 rejectedByCooldown=true，手动重投亦被拒且 attempts 保持 1；非冷却期重投 → 真实尝试失败 attempts +1（inc-239 留痕纪律不变）。
3. 集群 5 文件（dead-letter-auto-retry + ChannelRouter + channel-send-guard + send-failure-ledger + ipc-contract-guard）78 passed / 0 failed 绿（新增 14 例）。

## 五、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 6 个改动文件 0 错 0 警。
- 全量：6413 passed / 0 failed / 36 skipped(493 文件: 491 passed + 2 既有环境门控 skip, 499.37s; 较 inc-241 基线 6399/0/492 位移恰为 +14 例净增, 零回归, 首跑即全绿)。
- 攻击面目录表面 7 更新：出站失败治理防御行追加有界自动重投声明；测试证据行追加新测试指针；缺口行关闭「重投自动重试调度」残余。
- EOL 纪律：源码/测试/文档维持 CRLF 轮廓，目录文件按其纯 LF 轮廓修改。

## 六、backlog（本轮不做，如实挂账）

钉钉 getsendresult 投递结果回查面（asyncsend_v2 受理 != 投递，官方页不可达证据受限）；平台码级证据若未来可达则升级码级分类；config-driven 参数（冷却/保留龄/重投参数待 IMConfigStore 扩展字段）；冷却态跨进程重启可见（内存态，openclaw 同）。
