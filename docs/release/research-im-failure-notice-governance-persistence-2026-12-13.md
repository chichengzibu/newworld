# 调研: 失败通知治理状态持久化 —— 冷却窗与连续失败计数跨重启保留(inc-264)

> 目标: 关闭 inc-263 挂账首项 —— FailureNoticeGuard 纯内存态重启即清零,
> 故障持续期重启应用会再次刷屏同类失败回执。对标 openclaw cron job state 持久化冷却。

## 一、现状与问题

- inc-263 FailureNoticeGuard 为纯内存态: 冷却窗(record)与连续失败计数(noteFailure)重启即清零。
- 故障持续期(如模型未配置)重启应用 → 同指纹冷却窗丢失 → 立即再发一条同类失败回执 → 重启刷屏。
- afterFailures 阈值计数同样丢失 → 阈值语义跨重启不成立。

## 二、取证(openclaw main, 活体实取)

- src/plugin-sdk/dedupe-runtime.ts(本轮活体实取 5034B, .tmp-build-logs/inc264-openclaw-dedupe-runtime.ts): createPersistentDedupeCache —— 双层存在缓存(进程内存 dedupe + best-effort 持久层); 关键纪律: 持久层首次 open/read/write 失败即禁用本进程持久层(disablePersistentStore + logError 一次) —— 状态错误永不拖垮消息处理(shipped channel-cache 契约); 持久命中 re-prime 内存; clearForTest 清双层。
- inc260 sent-thread-cache.ts 重读: persistent.maxEntries=1000 持久上限口径; ttlMs=0 无保留龄仅计数有界; namespace 隔离。
- inc262 plugin-state-store.ts(26855B 已存): openKeyedStoreV2 → openclaw-state-db(SQLite 族) —— openclaw 持久化引擎为原生状态库; 本项目 persistedJson 版本化原子写(SlackThreadParticipationStore inc-262 / SendFailureLedger inc-239 同族偏离: 单进程 Electron 无多写者, 不引入原生依赖重编译风险)。
- 社区参照: 告警治理的持久化去重同构 —— Alertmanager silence/ inhibition 规则存内存+配置源, cron 类系统(如 sidekiq/chronos)故障告警状态持久化于任务存储防重启刷屏; 本设计与 openclaw cron 同精神。

## 三、方案与实现

- 新增 electron/channel/FailureNoticeGovernanceStore.ts: persistedJson 版本化原子快照(schemaVersion=1), 条目 { scopeKey, fingerprints[{fingerprint, expiresAt}], consecutiveFailures }; 载入逐条形状校验(不可信输入纪律: 非法条目丢弃, 条目内非法指纹丢弃但 scope 保留) + 载入时剪除过期指纹 + 防御性有界 1000(与 guard 运行时上限同口径)。
- 失败禁用纪律(openclaw disablePersistentStore 等价): 读/写首次异常即禁用本进程持久层并 warn 一次, 后续 load → [] / save → no-op; isDisabled() 可观测; 存储故障不得拖垮回复路径, 也不反复敲坏盘。
- FailureNoticeGuard 挂接: 构造 opts.store 或模块级 attachFailureNoticeGovernanceStore(bootstrap 挂接, inc-262 同模式); 构造时水合(store.load 已剪过期); noteFailure/record 状态变更后整表快照落盘; reset 仅在实际删除时落盘 —— 健康回复流零额外 IO(无失败史会话不写盘)。
- bootstrap.ts: initChannels → attachFailureNoticeGovernance()(attachSlackThreadParticipation 同模式 try/catch 非致命), 先于 ensureBridge —— guard 构造即水合; 默认路径 userData/failure-notice-governance.json。
- 语义: 重启后过期冷却窗自然失效(expiresAt 绝对时刻), 未过期窗与连续计数保留 —— 故障持续期重启不再刷屏; openclaw cron cooldown 持久化于 job state 的等价层。
- 偏离(如实声明): (1) 存储引擎 persistedJson 快照 vs openclaw 原生 keyed store(SQLite) —— inc-262/inc-239 同族偏离; (2) 快照整表落盘 vs openclaw 按 key register —— 单进程无多写者, 整表快照更简; (3) 无 namespace 层(单存储文件); (4) 禁用后不自动恢复(openclaw 同为进程级禁用, clearForTest 才复原)。

## 四、测试

- 新增 tests/unit/failure-notice-governance-store.test.ts 14 例: FNG-S1 快照读写 9(往返守恒/缺失/损坏自恢复/未来 schema/逐条校验(非法条目丢弃+条目内非法指纹丢弃 scope 保留)/过期剪除/有界裁剪+prune 纯函数/失败禁用纪律/defaultPath) + FNG-S2 挂接集成 5(record 落盘/冷却窗跨重启水合抑制/连续计数跨重启阈值水合/reset 双清/模块级 attach 自动持久化 detach 纯内存)。
- 回归: failure-notice-guard 20 + inbound-failure-notice 7 = 27 绿(未挂接 = 纯内存 v1 行为不变, 零回归)。

## 五、验证

- 定向: failure-notice-governance-store 14 + failure-notice-guard 20 + inbound-failure-notice 7 = 41 passed 绿。
- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 4 个改动文件 0 错 0 警。
- 全量: 6758 passed / 0 failed / 36 skipped(6794 例; 511 文件: 509 passed + 2 既有环境门控 skip, 514.34s; 较 inc-263 基线 6744/0/36 位移恰为 +14 例净增 —— failure-notice-governance-store 14, 零回归; 文件数 510 → 511(failure-notice-governance-store.test.ts 新文件))。

## 六、Backlog(如实挂账)

- 通知签名分类化(sha256 分类原因, 忽略 provider 文案漂移 —— failure-alerts 族);
- 同失败长提醒窗独立项(SAME_FAILURE_REMINDER_MS 24h 与 cooldownMs 分离);
- 失败回执跨通道改道(原通道坏 → 回执经健康通道送达);
- sendGovernance 每群/每账户覆盖(inc-261 挂账); dispatch 核算(inc-242 挂账);
- isBotOwnedThread/requireMentionInBotThreads + 线程根作者判定; conversations.history hydration。
