# 调研: bot 线程所有权持久化(inc-277)

日期: 2026-12-13. 主题: BotThreadOwnership 持久化 —— BotThreadOwnershipStore 版本化 JSON 快照 + attach 水合 + record 落盘, 闭合 inc-274 挂账「bot 线程所有权持久化」(openclaw 三平台线程参与持久状态融合等价).

## 一、问题与动机

- inc-274 的 BotThreadOwnership 为内存有界 Map(v1) —— 重启即清零, 所有权记录丢失后 bot 线程提及策略退化为跟随通道级门控(安全方向, 但策略精度回退).
- openclaw 以平台读取面重取根消息判定所有权(extensions/feishu bot-thread-mentions.ts 验 senderType=app 且发送者 = 本 bot), 每次实时判定, 无需持久化; 本项目通道无消息读取 API, 本地出站跟踪是所有权事实面的唯一来源 —— 持久化是等价耐久性的必由路径(inc-260 → inc-262 Slack 参与缓存同路径, 本轮闭合).
- openclaw 的 Slack / Mattermost / MS Teams 三平台均将线程参与状态持久化 keyed store(重启保留) —— 持久化是行业既成模式而非本项目发明.

## 二、活体取证(本轮 api.github.com contents 端点实取, 归档 .tmp-build-logs/inc277-*)

1. extensions/slack/src/sent-thread-cache.ts(5196B, 与 inc260 归档字节一致, sha d3bbe73 —— 契约稳定): createPersistentDedupeCache, MAX_ENTRIES=5000 / PERSISTENT_MAX_ENTRIES=1000 / ttlMs=0(有效至有界最旧条目淘汰), openStore → openKeyedStoreV2; register 值形状 {agentId?, repliedAt}; 注释明言 bot 首次回复后同线程免 @提及自动响应.
2. extensions/mattermost/src/mattermost/thread-participation.ts(2505B): TTL_MS=7 天, MAX_ENTRIES=5000 / PERSISTENT_MAX_ENTRIES=1000; readTimestamp: repliedAt 原值 —— 注释明言 恢复参与不得延长原提及豁免窗(恢复不刷时刻纪律).
3. extensions/msteams/src/sent-message-cache.ts(3522B): TTL 24h, MAX_ENTRIES=20000, PERSISTENT_MAX_ENTRIES=1000(三平台持久上限统一); readTimestamp 以原发送时刻再素 —— 恢复条目保持 TTL 窗; 每账户命名空间隔离(命名空间按账户摘要分域).
4. 代码搜索(search/code) openKeyedStoreV2 命中 213 文件 —— 持久状态为平台级基座(plugin-state-store → openclaw-state-db SQLite 族)而非通道内孤立实现.

## 三、行业交叉参照

- 三平台线程参与/已发状态同构: 内存有界 + 持久有界(统一 1000) + 原时刻恢复(readTimestamp) + 存储失败非致命(错误上报器收口).
- TTL 策略随平台语义而变: slack 0(参与至有界淘汰) / mattermost 7 天 / msteams 24h(已发缓存防重放). 本项目所有权语义 = bot 在该线程说过话, 取 slack ttlMs=0 纪律(有效至有界最旧条目淘汰, 无保留龄).
- 与 inc-262 SlackThreadParticipationStore 同一存储引擎(persistedJson 版本化原子快照) —— 仓库内第二实例, 模式已验证.

## 四、设计与实现

- BotThreadOwnershipStore.ts(新): 版本化 JSON 快照(schema v1), 持久上限 1000(openclaw 三平台同口径), 磁盘逐条形状校验(三维必备非空 + ownedAt 有限), load 按 ownedAt 升序排序 + 裁剪, 读写失败只 warn 非致命; 默认路径 userData/bot-thread-ownership.json.
- BotThreadOwnership.ts: 持久层挂接点(缺位 = 纯内存 v1 行为不变, 测试隔离友好); record 整表快照落盘(openclaw register 持久语义等价); clear 内存与持久双清(诚实清除); attach 水合(ownedAt 升序插入 LRU, 原时刻不刷 —— readTimestamp 纪律); detach 解除挂接; botThreadOwnershipSize 测试断言面.
- bootstrap.ts: initChannels 序列 attachBotThreadOwnership 挂接(线程参与挂接之后; 存储故障非致命, 回复路径不受影响).
- 键纪律: channelId|conversationId|threadId 三维键; channelId 与 conversationId 不含竖线(通道实例 ID 与平台会话 ID 无该字符), threadId 为第二个竖线后余部可含竖线(如实声明).
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42.

## 五、偏离与如实声明

- openclaw 原生状态库 keyed store(SQLite 族) → 本项目 persistedJson 版本化原子快照(inc-262 / SendFailureLedger inc-239 同一引擎偏离: 单进程 Electron 无多写者, 不引入原生依赖重编译风险).
- openclaw 按 key 持久化 → 本项目每次 record 整表快照落盘(快照有界 1000 条, 写频率 = 线程回复频率, 与 inc-262 同量级, 写放大可控).
- 内存上限 2000(v1 原界) vs openclaw 三平台 5000/5000/20000; 持久上限 1000 同口径.
- 无 account 作用域(单账号通道, openclaw msteams 每账户命名空间无对应物); 无 TTL(slack 同纪律) —— 若未来引入 TTL 须循 readTimestamp 纪律(恢复不刷时刻).
- 平台读取面所有权校验仍无对应物(openclaw feishu 根消息验 senderType=app; 本项目本地出站跟踪为参与近似, inc-274 偏离声明不变, 仍记残余).

## 六、测试

- bot-thread-ownership-store.test.ts +15 新增(BTO-S1 快照读写 9: 往返升序 / 文件缺失 / 损坏自恢复 / 未来 schema 保护 / 磁盘逐条校验 / 裁剪纯函数 / load 上限 1000 / 存储失败非致命 / defaultPath; BTO-S2 挂接集成 6: record 落盘 / 重启水合三维保真 / threadId 竖线保真 / clear 双清 / 未挂接纯内存不落文件 / 重复 record 更新), 0 → 15.
- bot-thread-ownership.test.ts 既有 5 例回归绿(纯内存 v1 行为不变); inbound-bridge 43 例回归绿(所有权消费方不受影响); 定向 3 文件 63 passed 绿.

## 七、全量

- 全量: - 全量: 6930 passed / 0 failed / 36 skipped(6966 例; 516 文件: 514 passed + 2 既有环境门控 skip, 546.64s; 较 inc-276 基线 6915/0/36 位移恰为 +15 例净增 —— BTO-S 15, 零回归; 文件数 515 → 516).
