# 调研: Slack 线程参与持久化 —— 参与记录快照持久化(inc-262)

日期: 2026-12-13 · 迭代: inc-262 · 主题: IM 线程治理面 · 线程参与持久化
取证存档: .tmp-build-logs/inc262-openclaw-plugin-state-store.ts + inc260-*(openclaw main 活体实取)

## 一、现状与问题

inc-260 已建 Slack 线程参与缓存(SlackThreadParticipation 内存有界 Map, MAX=2000) + bot_thread_participant 证据收集 + 出站线程锚点优先 + UI 开关面, 但当时声明「持久化留 backlog」—— 重启即清零: 重启后 bot 已参与线程的记录全部丢失, 同线程后续消息仍需 @提及, bot stay engaged 跨重启断裂。openclaw 用持久化 keyed store 解决(重启保留), inc-262 关闭该挂账。

## 二、取证(openclaw main, 活体实取)

- extensions/slack/src/sent-thread-cache.ts(5196B, inc260 存档复读): createPersistentDedupeCache —— namespace slack.thread-participation、maxSize=5000(内存)、persistent.maxEntries=1000(持久上限)、ttlMs=0(有效至有界最旧条目淘汰 —— 无保留龄, 仅计数有界)、openStore → openKeyedStoreV2、logError → plugin-state 错误上报; record → register(key, {agentId?, repliedAt})(repliedAt 为未来 per-agent 线程路由预留, 当前读只需 presence); 读 → peek(内存) / lookup(含持久); clearForTest 清内存与持久。
- src/plugin-state-store.ts(26855B, inc262 实取): openKeyedStoreV2 → createPluginStateKeyedStoreV2, 底层 openclaw-state-db(SQLite 族) + native binding —— openclaw 持久化引擎为原生状态库; createSyncKeyedStore 已标 deprecated(2027-01 迁移窗口)。
- 本仓 SendFailureLedger.ts(inc-239) 先例: persistedJson 版本化原子快照 + 逐条形状校验 + 载入落盘前裁剪 + 存储失败非致命 —— 同类单进程快照持久化已有成熟仓内模式(与 inc-239 同一存储引擎偏离口径)。
- 业界共识: 有界快照 + 版本号 + 原子写 + 逐条校验为单进程桌面应用持久化通行做法(本仓 persistedJson 族: secureJsonStore / legacyConfigMigration / IMConfigStore 同构)。

## 三、方案与实现

1. 新增 electron/channel/SlackThreadParticipationStore.ts: SLACK_THREAD_PARTICIPATION_SCHEMA_VERSION=1 + PERSIST_MAX_ENTRIES=1000(openclaw PERSISTENT_MAX_ENTRIES 同口径) + boundParticipationEntries 裁剪纯函数(上限取最近, 非有限 repliedAt 剔除, 无保留龄 —— openclaw ttlMs=0 同口径) + SlackThreadParticipationStore 类 —— load: readVersionedJson + 逐条校验 + repliedAt 升序 + 有界; save: 原子写 + 有界裁剪; 缺失/损坏/未来 schema → 空表非致命; 读写异常只 warn 不抛。
2. SlackThreadParticipation.ts: attach/detach 挂接点 —— attach 自快照水合入内存 LRU(repliedAt 升序插入, 最旧在前, 内存有界纪律不变, 幂等覆盖); record 整表快照落盘(key 按首个冒号解析回 channelId/threadTs —— 两者均不含冒号); clear 清内存与持久双清(诚实清除语义, openclaw clearForTest 同精神); 未挂接 = 纯内存 v1 行为不变(零回归)。
3. bootstrap.ts: initChannels → attachSlackThreadParticipation()(attachSendFailureLedger 同模式, try/catch 非致命) —— 应用启动挂接 + 水合, 参与记录跨重启保留。
4. SlackChannel / SlackSocketReceiver / InboundBridge / UI: 零改动(inc-260 的 record 路径与证据收集路径消费同一模块 API, 持久化对消费方透明)。零新增 IPC/事件面。

**偏离如实声明**:

- openclaw 原生状态库 keyed store(openKeyedStoreV2 → openclaw-state-db, SQLite 族, 按 key 持久化) → 本项目 persistedJson 版本化原子快照(SendFailureLedger inc-239 同一存储引擎偏离: 单进程 Electron 无多写者, 不引入原生依赖的重编译风险, 单进程下无实质收益);
- openclaw 按 key 持久化 → 本项目每次 record 整表快照落盘(快照有界 1000 条, 写频率 = 线程回复频率, 与失败台账持久化路径同量级, 写放大可控);
- openclaw 内存 5000 / 持久 1000 → 本项目内存 2000 / 持久快照 1000(持久上限同口径, 内存上限为单进程保守值);
- 无 account/teamId 作用域(单账号通道, inc-260 声明不变);
- repliedAt 仅保留参与时刻(openclaw agentId 字段为未来 per-agent 路由预留, 本项目无 per-agent 面, 不移植)。

## 四、测试

- 新增 tests/unit/slack-thread-participation-store.test.ts 14 例: STP-S1 快照读写 9 例(save+load 往返升序 / 缺失空表 / 损坏空表自恢复 / 未来 schema 保护 / 逐条校验丢弃重建 / bound 裁剪上限与非有限剔除 / load 上限 1000 保留最近 / 存储失败非致命 / defaultPath); STP-S2 挂接集成 5 例(record 落盘 / attach 水合跨重启保留 / clear 双清 / 未挂接纯内存不落文件 / 重复 record 同键单条更新)。
- 回归: SlackThreadParticipation 6 + slack-channel 10 + im-inbound-receivers 18 = 34 passed(inc-260 全链路零回归) + bootstrap-lark-inbound + channel-reaction-wiring + channel-length-chunk-wiring + im-full-roundtrip 4 文件 37 passed。

## 五、验证

- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 4 个改动文件 0 错 0 警。
- 定向: slack-thread-participation-store 14 + SlackThreadParticipation 6 + slack-channel 10 + im-inbound-receivers 18 = 48 passed 绿; 回归 4 文件 37 passed 绿。
- 全量: 6717 passed / 0 failed / 36 skipped(6753 例; 508 文件: 506 passed + 2 既有环境门控 skip, 511.15s; 较 inc-261 基线 6703/0/36 位移恰为 +14 例净增 —— slack-thread-participation-store 14, 零回归; 文件数 507 → 508(slack-thread-participation-store.test.ts 新文件))。

## 六、Backlog(如实挂账)

- sendGovernance 每群/每账户覆盖(openclaw telegram topic/group/account 三层解析等价);
- dispatch 核算(send-context.ts, inc-242 残余, 取证已存 inc257);
- 失败通知去重(failure-notice.ts —— openclaw 同文件指纹去重族: trim + 空白折叠 + scope 键);
- isBotOwnedThread/requireMentionInBotThreads bot 线程策略 + 线程根作者判定 + 反双计守卫;
- 入站缺 thread_ts 的 conversations.history hydration; first/batched 单次模式(inc-258); Slack 域缺省 off 差异化(inc-258); 每群覆盖 accounts.*(inc-258);
- 其余平台活性原语取证(网络不可达); root_id 直发线程接线(inc-257); 跨目标继承禁止(inc-257); quote 文本(inc-255); Slack 父消息删除回落(inc-255); 钉钉 getsendresult(inc-241);
- openclaw-gateway-http-adversarial 测试隔离修复(inc-260 新已知 flake)。
