# inc-311 调研报告 —— 入站反应事件留痕持久化(InboundReactionLedgerStore, persistedJson 版本化原子快照)

日期: 2026-12-14
迭代: inc-311
主题: InboundReactionLedger 从进程内存 FIFO 200 升级为可选持久化 store 注入 —— InboundReactionLedgerStore(persistedJson 原子快照, 跨重启保留) + 五通道具名持久化接线 + 磁盘不可信输入逐条形状校验

## 一 问题与动机

- inc-307~310 反应事件面四平台达成后, 诚实缺口最大项即留痕易失: InboundReactionLedger 为进程内存 FIFO 200, 重启即失 —— 反应事件审计留痕无法跨重启存续, IPC recentReactionEvents 探测与 UI 面板重启后归零。
- 同引擎先例已在: SlackThreadParticipationStore(inc-262)与 SendFailureLedger(inc-239)均以 persistedJson 版本化原子快照持久化, 本轮以同一纪律收口反应事件留痕。

## 二 活体取证

- 本轮复用既有取证(未重复拉取): inc-262 SlackThreadParticipationStore 取证(persistedJson 引擎族形态)与 openclaw sent-thread-cache 持久 keyed store 形态 —— 反应事件留痕的持久化形态与其同构(单进程写者, 快照落盘, 载入形状校验)。
- openclaw 对标: 其会话/发送留痕为持久化 keyed store(跨进程重启存续); 本项目单进程 Electron 无多写者并发, 采用 persistedJson 原子写整表快照(同族偏离, 第五节声明)。
- persistedJson 引擎既有测试族(persistedJson.test.ts 等)已锁: 原子写(tmp+fsync+rename)/版本化 schemaVersion/损坏文件保留副本自恢复/未来 schema 保护 —— 本轮直接复用该引擎保证, 不重复造持久层。

## 三 行业交叉参照

- Codex/CLI 类会话留痕: 多为 JSONL 追加式(每事件一行, 天然崩溃安全); 本项目反应事件低频(有界 200), 整表快照写放大可忽略, 且载入语义简单(版本化 JSON 单文件), 取舍如实记录。
- 磁盘数据是不可信输入: 全行业持久层纪律(openclaw 载入校验 / persistedJson 引擎 corrupt 自恢复) —— 本轮 coerceReactionEvent 逐条形状校验(chatRef/messageRef 必备非空, added/removed 字符串数组过滤, operatorId/atMs 可选类型严格), 非法条目丢弃不拖垮整表。
- 存储失败非致命纪律: 持久层故障不得拖垮入站主路径 —— load/save 异常均 warn 收口, 内存留痕与订阅派发继续(与 SendFailureLedger/SlackThreadParticipationStore 同纪律)。

## 四 设计与实现

1. 新文件 InboundReactionLedgerStore.ts: INBOUND_REACTION_LEDGER_SCHEMA_VERSION = 1; coerceReactionEvent 磁盘条目形状校验收口; 类收 load()(缺失/损坏/未来 schema → 空表自恢复非致命)与 save()(整表快照原子写, 失败只 warn); static defaultPath(channelId) = userData/inbound-reaction-ledger-<channelId>.json(每通道独立文件, 通道删除/重建互不污染)。
2. InboundReactionLedger.ts: 新增 InboundReactionLedgerStoreLike 接口与 options.store 可选注入; 构造器载入 store(超界裁剪同 push 语义); push() 在有界裁剪后派发前 save —— 落盘先于订阅派发, 订阅者抛错不影响已落盘留痕; 无 store = 纯内存语义不变(测试注入路径零回归)。
3. 五通道具名接线: Telegram/Discord/Slack/Feishu/Lark 构造器内 new InboundReactionLedger({ store: new InboundReactionLedgerStore(InboundReactionLedgerStore.defaultPath(id)) }) —— 通道 id 具名文件, 重启等价恢复。
4. IPC/UI 零改动: channel:reaction-events 探测面不变, 重启后 recentReactionEvents 自动带出持久留痕。
5. 注释口径更新(重启即失 → 持久化快照): types.ts 契约 / ipc/channel.ts handler / channelRegistry.ts / preload d.ts / ImManagement.vue / 五通道 recentReactionEvents 注释。

## 五 偏离与如实声明

- persistedJson vs openclaw 原生状态库: openclaw 为持久 keyed store(键级更新); 我们整表快照写(有界 200 反应事件低频, 写放大可忽略), 不引入原生依赖的重编译风险 —— 同族偏离, 如实声明。
- 每通道独立文件而非单库多键: 单进程 Electron 无并发写者, 独立文件使通道生命周期(删除/重建)与留痕文件一一对应, 载入路径无键路由复杂度; 代价是文件数随通道数增长(当前 5), 可接受。
- legacy(无 schemaVersion)文件不消费: readVersionedJson 区分 legacy 与 loaded, 本轮 load() 只认 loaded —— 该文件为本轮新建, 不存在历史 legacy 形态; 若未来引入 v2 迁移再评估。
- 落盘时序为 push 内同步 save(先落盘后派发): 单进程低频无性能顾虑; 若未来反应事件高频化, 可改防抖合并写(挂账)。

## 六 测试

- 新测试文件 inbound-reaction-ledger.test.ts +7 例: push 落盘新实例恢复且保持到达顺序(重启等价) / 有界 200 内存与磁盘同裁剪 / 损坏文件空表自恢复 / 非法条目逐条丢弃(磁盘不可信输入: 缺 chatRef、缺 messageRef、字符串垃圾、added 非数组、operatorId/atMs 类型非法均按 coerce 语义处置) / 存储失败非致命(路径被同名文件占据 → mkdir 抛 → warn 收口, 内存留痕与派发继续) / 无 store 纯内存语义 / 通道具名接线同 id 两实例共享持久留痕。
- 测试侧修正一处: 用例误从 persistedJson 导入 INBOUND_REACTION_LEDGER_SCHEMA_VERSION(该常量实际由 store 模块导出), 致写入无 schemaVersion 走 legacy 分支 —— 生产代码路径经 tsx 复现验证正确, 修测试导入后全绿。
- 定向回归 8 文件(五通道 + channel-reaction-wiring + bootstrap-lark-inbound + ipc-message-action)290 例全绿零回归(通道 ledger 现走真实 store 路径, TestHost userData 每用例清空无残留影响)。
- 三道门禁: eslint 改动 13 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7191 passed, 0 failed, 16 skipped, 482 文件, 时长 467.37s

## 七 Backlog 增量

- 飞书 v1 事件形态取证(方向判定补全); action_time 单位取证融合; 反应事件策略门控(reactionNotifications 通知语义)如需要再评估; fetchMessage 作者核对成本再评估; bot open_id 来源取证(自反应精确核对); 落盘防抖合并写(高频化再评估); Discord pins >50 before 游标翻页; Slack pinned_message_info 快照消费面; 置顶/反应事件常驻面板形态; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投能力声明扩展。
