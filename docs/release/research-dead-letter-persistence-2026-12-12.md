# 死信持久化与检视/重投 调研与实现报告（inc-239）

日期：2026-12-12 ｜ 迭代：inc-239 ｜ 主线：出站失败治理收尾（inc-236 失败冷却+台账+部分失败语义 → inc-239 死信持久化 + 检视/重投）

## 一、现状与问题

inc-236 给 ChannelSendGuard 建了失败冷却与内存失败台账（dead letter 语义），但台账是内存 FIFO —— 进程重启即清零，用户无法检视「上次失败是什么、投递到第几块、冷却了没有」，更无法对死信重投。台账残余两项就此挂账：「台账未持久化」与「死信只记不重投」。本轮关闭。

## 二、竞品口径（openclaw 活体实取，存档 .tmp-build-logs/inc239-research-raw1.json + inc236-research-raw5.json）

1. src/commands/channels/dead-letters.ts（3712B 实取）：死信条目带 id/reason/attempts/failedAt；list 按 channel/account 作用域、limit 默认 100；resubmit(eventId) 返回 kind: resubmitted / completed / active / unrecoverable（无保留载荷不可重投）/ not-found；设计注记「原子地把一条保留的失败归还队列」，resubmitted 后 runtime 在 5 分钟内重试。
2. src/channels/message/ingress-retry-policy.ts（7227B 实取）：DEFAULT_INGRESS_RETRY_DEAD_LETTER_MIN_AGE_MS = 24h —— 死信保留龄有界，不是无限堆积。
3. src/infra/delivery-queue-sqlite.ts（5679B 实取）：条目状态机 pending/failed/tombstone；年龄界 tombstone 定期物理清除；terminalize-while-unchanged 乐观并发；纪律「存储读失败不得拖垮健康端点」（health-delivery-queue.ts 同口径）。
4. 偏离定调（核心决策，如实声明）：openclaw 用 SQLite 持久化投递队列，服务多进程 worker + 乐观并发；本项目是单进程 Electron，无多写者 —— 用仓库既有 persistedJson 版本化原子写（readVersionedJson/writeVersionedJson）做快照持久化，保留龄 24h/上限 200/可见性/resubmit 状态机纪律等价。不引入原生 SQLite 依赖的重编译风险，单进程下无实质收益。存储引擎偏离如实记录。

## 三、方案与实现

1. SendFailureLedger.ts（新）：SEND_FAILURE_LEDGER_RETENTION_MS = 24h、SEND_FAILURE_LEDGER_MAX_ENTRIES = 200、schema 版本 1；纯函数 pruneSendFailureLedger（保留龄 ts >= cutoff、上限截断留最近、非有限 ts 丢弃）；coerceLedgerRecord 磁盘条目逐字段形状校验（磁盘数据是不可信输入 —— 与入站净化同纪律）；SendFailureLedgerStore：defaultPath = userData/send-failure-ledger.json，load（缺失/损坏/未来 schema → 空表非致命自恢复）、save（整表快照原子写，失败只 warn 不抛 —— openclaw 健康纪律等价）。
2. ChannelSendGuard.ts：SendFailureRecord 增 attempts（重投尝试计数，openclaw attempts 口径）与 payload?: FailedMessagePayload{to, from?, text}（openclaw 死信保留载荷等价）；LedgerSink 挂接点 attachLedger（载入水合按 id 去重、按 ts 排序、上限截断、回写快照）；removeLedgerEntry（重投成功移除 —— 已投递不再是死信）；markResubmitAttempt（重投失败原条目 attempts+1、错误/时刻刷新、轨迹连续不产生新条目）；reset 同步清空快照。未挂接 sink = 纯内存台账，inc-236 既有行为逐字节不变。
3. ChannelRouter.ts：send 失败路径携带待重投载荷；新增 resendFailed(id) 重投状态机 —— kind: resubmitted（按原载荷重发成功，条目移除）/ failed（重投失败，原条目计数+1，常规失败路径同时入记一条带载荷的新条目，每次尝试留痕）/ not-found / unrecoverable（无保留载荷不可重投，冷却拒绝记录即此形态 —— 未发生真实发送）。重投经 this.send 走既有冷却门（fail-fast 纪律不因重投绕过）。
4. 接线：bootstrap.initChannels 最先 attachSendFailureLedger（try/catch 非致命）；preload CHANNEL_SEND_FAILURE_LEDGER / CHANNEL_SEND_FAILURE_RESEND 常量 + agentRuntime.sendFailureLedger / sendFailureResend；channelRegistry 两域登记（类型级键匹配强制）；ipc/channel.ts 两 handler（台账视图 + 重投校验）。
5. UI：ImManagement.vue 状态页新增「发送失败台账」面板 —— 24h 保留提示、刷新按钮、表格（时间/通道/错误/部分投递 sentChunks+totalChunks/尝试/操作）；有载荷行显示「重投」按钮，无载荷行如实显示「无载荷」（unrecoverable 可见性 —— 超越 openclaw CLI 只读 resubmit 返回值的形态）。重投结果按 kind 分诉（ElMessage）。

## 四、测试

1. send-failure-ledger.test.ts（新，10 例）：保留龄边界（>24h 丢弃、==24h 保留）；非有限 ts 丢弃；FIFO 上限截断留最近；常量口径；save→load 往返字段保真（payload/sentChunks/attempts）；load 保留龄裁剪；磁盘非法形状逐条丢弃；文件缺失/损坏 → 空表非致命；落盘失败不抛（块文件路径阻塞写）。
2. channel-send-guard.test.ts 追加 5 例：recordFailure 携带载荷 attempts=1 且变更即快照；attachLedger 水合排序回写；removeLedgerEntry 移除快照 + ghost 不落盘；markResubmitAttempt 计数/错误/时刻刷新 + ghost false；reset 清快照 + sink 落盘异常不拖垮发送路径。
3. ChannelRouter.test.ts 追加 4 例：重投成功 resubmitted 且条目移除；重投失败 failed 原条目 attempts=2 错误刷新 + 新条目带载荷（HTTP 401 不可重试分类，零等待）；not-found；冷却拒绝记录无载荷 → unrecoverable。
4. ipc-channel-registry.test.ts：channel 域通道数 7 → 9（两个新通道登记核对）。
5. 集群 5 文件（send-failure-ledger + channel-send-guard + ChannelRouter + ipc-channel-registry + ipc-contract-guard）212 passed / 0 failed 绿（新增 19 例）。

## 五、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 14 个改动文件 0 错 0 警（prefer-const 4 警当场修复）。
- 全量：- 全量: 6376 passed / 0 failed / 36 skipped(490 文件: 488 passed + 2 既有环境门控 skip, 493.14s; 较 inc-238 基线 6357/0/489 位移恰为 +19 例净增, 零回归)。首跑 2 失败均为通道数金丝雀(ipc-event-channel-guard 290 / ipc-split-guard channel.ts 12), 同步登记后复跑全绿。
- 攻击面目录表面 7 更新：防御行追加死信持久化声明（版本化 JSON 快照 + 24h 保留 + 上限 200 + 磁盘不可信输入逐条校验 + 存储失败非致命）；测试证据行追加三文件指针；缺口行关闭「台账未持久化」「死信只记不重投」两项残余（冷却态 UI 可视化与「确定未投递」分类仍开放，如实保留）。
- EOL 纪律：源码/测试文件维持各自工作区轮廓（CRLF 文件保持 CRLF，ipc-channel-registry.test.ts 按其 HEAD 纯 LF 轮廓修改）；台账/调研文档纯 CRLF 无 BOM。

## 六、backlog（本轮不做，如实挂账）

失败冷却态 UI 可视化（当前只有台账可见，冷却中状态无独立展示）；「确定未投递」错误分类（需逐平台错误码取证）；config-driven 保留龄/上限参数（待 IMConfigStore 扩展字段）；重投自动重试调度（openclaw resubmitted 后 5 分钟内 runtime 重试 —— 本项目是人工点按重投，自动调度留 backlog）。
