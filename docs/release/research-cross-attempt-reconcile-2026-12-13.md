# 调研: 跨尝试身份对账 —— 重投前对账门(inc-282)

日期: 2026-12-13. 主题: Slack 未知发送对账的跨尝试闭环 —— 人工重投前对账门(openclaw delivery-queue-recovery 融合等价), 闭合 inc-280 挂账的未决死信重复投递开口.

## 一、问题与动机

- inc-280 落地了同尝试内联对账: 发送失败(歧义)后扫描会话历史对账持久投递标记, 证明已发视为成功. 但对账未决而落入死信台账的失败, 投递身份(send 内 randomUUID)随尝试结束即丢失 —— 人工重投使用新身份, 原消息的标记成为孤儿, 重复投递风险回来(重投确认对话框只能警告, 不能证明).
- openclaw 队列模型的 queueId 跨重试稳定, recovery 路径在重新派发前先对账(delivery-queue-recovery.ts L542-554): needsUnknownSendReconciliation -> reconcileUnknownQueuedDelivery -> status sent -> 条目终结为 SENT 不再派发. 本项目单进程直发模型无队列层, 身份需经台账携带跨尝试 —— 台账携带身份是融合形态而非翻译.
- 目标: 人工重投从「猜测有无重复风险」升级为「证明是否已投递」—— 证明已发即终结条目不重投; 未决回落原重投路径(零回归).

## 二、活体取证(本轮 api.github.com / raw main 实取, 归档 .tmp-build-logs/inc282-*)

1. inc282-openclaw-delivery-queue-reconciliation.ts(3811B, 与 inc-280 归档一致): 能力门 adapter?.durableFinal?.capabilities?.reconcileUnknownSend === true 才走 reconcileUnknownSend(buildUnknownSendContext(params)) —— 对账是适配器可选能力而非强制契约.
2. inc282-openclaw-delivery-queue-recovery.ts(46781B, 本轮关键新证据): recovery 路径 L542-554 —— needsUnknownSendReconciliation(entry) -> reconcileUnknownQueuedDelivery({entry, payloads, cfg, warn, assertCurrent}) -> status === sent -> buildReconciledSentResult -> 条目终结为 SENT 不再派发; 不完整批次 -> warn + failed 结算. L275: 失败结算把 unknown-send 结局归为 unknown(而非 failed)并打 unknownSendCleanup 标记. L1094: 重试预算细节 attemptCount >= maxRetries 且 !needsUnknownSendReconciliation(entry) 才因预算耗尽出局 —— 待对账条目不被预算误杀. entry.legacyUnknownSendReconciliation = 缓存对账结果复用.
3. inc282-openclaw-dead-letters.ts(3532B): 该文件为 ingress 侧死信命令面(与 inc-239 时代出站归档 3712B 不同, 上游路径有迁移, 如实记录), resubmit 语义与 inc-239 调研一致.
4. 代码搜索: buildReconciledSentResult 命中 2 文件(reconciliation + recovery); reconcileUnknownQueuedDelivery 命中 3 文件(+ migration) —— 对账是跨文件协作契约而非孤立函数.

## 三、行业交叉参照

- 重投前对账是至少一次投递系统的通用纪律: 消息队列(publisher confirm 后重入队前先查投递事实)、支付网关(幂等键冲正查询)、webhook 投递(retry 前先查上次结局)同此模式 —— 重试动作之前先问「上次是否实际成功」, 对账证据优先于重试.
- openclaw 能力门模式(capabilities.reconcileUnknownSend === true)与本项目 Channel 可选能力钩子先例(typing / reaction)同构 —— 无法自证投递的平台不实现, 门自然跳过, 零回归.
- 身份跨重试稳定(queueId)是队列制系统对账的前提; 单进程直发模型后台账是唯一跨尝试载体 —— 台账携带身份是架构差异下的融合等价.

## 四、设计与实现

- Channel 契约增可选能力 reconcileUnknownSend(params): sent + messageId = 证明已投递; unresolved = 无法判定; 对账异常抛错由调用方非致命治理(contracts/types.ts, typing/reaction 可选能力先例同构).
- SlackChannel: (a) send() catch 顶部把本次尝试身份附挂到错误对象(errObj.deliveryIdentity = identity, Error 与 ChunkSendError 均适用); (b) reconcileUnknownSend 方法实现 —— 配置调用时读取(token 变更即生效), 委托 reconcileUnknownSlackSend(inc-280 扫描/标记/证据序全套复用).
- ChannelSendGuard: SendFailureRecord 增 deliveryIdentity(recordFailure 从错误对象提取, 非法/缺位 = 不带); FailedMessagePayload 增 threadId(重投保留原线程锚点 + 对账 threadTs 同源).
- ChannelRouter.resendFailed 重投前对账门: 条目带身份 且 certainty 非 definitely-not-delivered 且 通道有能力 -> 先对账; 证明已发 -> removeLedgerEntry + 返回 {ok:true, kind:reconciled}(不再派发, 不发投递事件 —— 事实已在平台, 不制造新投递); 未决/异常 -> warn 后回落原重投路径. 重投回放补全 threadId.
- SendFailureLedger: coerce/save 增 deliveryIdentity 与 payload.threadId 逐字段校验(磁盘是不可信输入同纪律).
- IPC/UI: SendFailureResendView 与 electron-api.d.ts kind 枚举增 reconciled; ImManagement 重投成功提示区分 reconciled(对账证明已投递, 已从台账移除)与实际重投.
- DeadLetterAutoRetry 零改动: 自动重投仅准入 definitely-not-delivered 条目, 天然不触对账门(安全重投语义不变).
- 零新增 IPC 通道(既有 sendFailureResend 返回枚举扩展), 零新增事件面, BUILTIN_TOOLS 仍 42.

## 五、偏离与如实声明

- 窗口锚点: openclaw recovery 用队列条目的入队时刻; 本项目用 entry.ts(台账入记时刻 = 失败发生时刻). failedAt 相对 sentAt 的偏差 = RetryPolicy 退避(最多 8s) + 内联对账时长(每请求 10s 超时有界); SLACK_RECONCILE_LOOKBACK 30s + CLOCK_SKEW 5min 窗口覆盖该偏差(窗口下界 = sentAt - 35s, 标记时刻恒在窗内). 人工重投延迟数小时也不影响: 窗口按 entry.ts 而非重投时刻计算, 标记恒在窗内(台账保留龄 24h 内均可对账).
- 身份不跨重投复用: 每次重投的 send() 仍生成新身份. openclaw 若复用 queueId 会与分块部分投递语义冲突 —— 前 N 块已投递而余块重投时, 同身份同 partIndex 产生冲突标记, 其证据序 conflict 档直接拒绝结论. 残余: 未决重投再失败后, 原标记成为孤儿(原消息确实可能已在平台, 新条目身份无法对账它) —— 直发模型固有残余, 记 backlog(身份复用 + 冲突容忍合并).
- 证明已发后不发 im:channel:send:ok 事件: 投递事实发生在前次尝试, 本次只是台账结算, 发事件会让消息查看器重复计数(如实声明).
- certainty 缺位(旧版快照记录无判定)按歧义对待 -> 进对账门(保守纪律, 与 inc-241 UI 确认分级同精神).
- dead-letters.ts 路径迁移如实记录: 上游重构后出站死信面与 ingress 死信面文件有变动, 本轮以实取为准.

## 六、测试

- slack-channel.test.ts SI-7/SI-8 新增 5 例: deliveryIdentity 附挂(歧义 500 + 确定 404 两臂), reconcileUnknownSend 三态(证明已发带 messageId / 未决带 error / threadTs 携带走 conversations.replies). 16 -> 21.
- channel-send-guard.test.ts 新增 4 例: 身份提取, 无身份缺位, 无错误参数防御, payload threadId 透传. 47 -> 51.
- send-failure-ledger.test.ts 新增 3 例: 新字段快照往返保真, 磁盘投毒 identity/threadId 丢弃(条目保留). 14 -> 17.
- ChannelRouter.test.ts 新增 7 例: 对账门全分支(证明已发终结且不再派发不发事件 / 未决重投 / 异常非致命 / 确定未投递不对账 / 无身份不对账 / 无能力不对账 / threadId 回放同源).
- 定向 6 文件 165 passed 全绿; 门禁: eslint 12 文件 0 错, vue-tsc 0 错, tsc node 0 错.

## 七、全量

- 全量: 7063 passed / 0 failed / 36 skipped(7099 例; 519 文件: 517 passed + 2 既有环境门控 skip, 573.04s; 较 inc-281 基线 7044/0/36 位移恰为 +19 例净增 —— SI 5 + guard 4 + ledger 3 + 对账门 7, 零回归; 文件数 519 → 519 不变)。
