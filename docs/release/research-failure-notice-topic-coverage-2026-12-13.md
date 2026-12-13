# 调研: 失败通知治理话题级覆盖(inc-272)

日期: 2026-12-13. 主题: failureNoticeGovernance 话题级覆盖 —— openclaw telegram topics 字段合并纪律等价, 闭合 inc-268 挂账「话题级覆盖」.

## 一、问题与动机

- inc-268 落地每会话覆盖(精确会话键 > * 通配 > 通道级 > 缺省), 但话题级(telegram 论坛话题/飞书话题群)留 backlog: 同一群内不同话题的噪音水平不同 —— 运维希望「某群某话题静默」而非整群静默.
- openclaw 以两层结构承载: 群组配置条目内嵌 topics 子表(线程 ID 键 + * 通配), 解析为逐字段合并 { ...wildcard, ...exact }, 再进入 errorPolicy 级联 topic > group > account > always.
- 本项目治理 scope 键自 inc-263 起已含 threadId(makeFailureNoticeScopeKey channelId|to[|thread|threadId]) —— 状态面天然按话题隔离, 仅策略解析缺话题层, 本轮闭合.

## 二、活体取证(本轮 api.github.com / raw main 实取, 归档 .tmp-build-logs/inc272-*)

1. 路径迁移发现: inc-268 归档路径 extensions/telegram/error-policy.ts 本轮 404 —— search/code 定位上游已迁移至 extensions/telegram/src/ 下(error-policy.ts + group-config-helpers.ts + bot-message-dispatch-reply.ts 等); 重取两文件与 inc-268 归档逐字节一致(2326B / 3257B, 字节比较通过) —— 语义自 inc-268 未变, 仅目录重组, 如实记录.
2. extensions/telegram/src/error-policy.ts(2326B): resolveTelegramErrorPolicy({accountConfig, groupConfig, topicConfig}) —— policy 级联 topicConfig?.errorPolicy || groupConfig?.errorPolicy || accountConfig?.errorPolicy || always; cooldownMs 为固定常量 DEFAULT_ERROR_COOLDOWN_MS = 14400000(4h)不可分层配 —— 与 inc-268 归档一致.
3. extensions/telegram/src/group-config-helpers.ts(3257B): resolveTelegramScopedGroupConfig —— 群组级整条目选取 [chatId, *].find(hasOwn)(精确 chat 掩盖全部通配字段); 话题级 topics?.[String(messageThreadId)] 精确 + topics[*] 通配, 合并 = 双命中 ? { ...defaultConfig, ...exactConfig } : (exactConfig ?? defaultConfig) —— 逐字段合并语义原值.
4. extensions/telegram/src/bot-message-dispatch-reply.ts(25465B) 消费方实取: shouldReportTelegramError 以 {accountConfig: turn.telegramCfg, groupConfig: turn.context.groupConfig, topicConfig: turn.context.topicConfig} 解析策略, always 直报 / once 经 buildTelegramErrorScopeKey(accountId+chatId+threadSpec) 冷却门 —— topicConfig 由入站管线经 resolveTelegramScopedGroupConfig 注入 turn.context, 话题层在真实回复失败路径消费.
5. extensions/telegram/src/group-config-helpers.test.ts(2373B) 测试证据: whole-entry exact-over-wildcard replacement 用例(精确条目掩盖通配全部字段) —— 与 inc-268 会话级整条目选取纪律同构, 本轮话题层沿用逐字段合并(openclaw 话题层原生即字段合并, 两层纪律不同如实呈现).

## 三、行业交叉参照

- 两级配置覆盖是通用模式: nginx server/location 指令级联、Alertmanager route 树子路由继承(match + continue 逐字段覆盖)、RFC 9110 字段级默认与请求级覆盖 —— 本项目话题层取 Alertmanager 式逐字段合并(openclaw 原生语义), 会话层保持 inc-268 整条目选取(openclaw 原生语义), 两层纪律差异如实呈现不强行统一.
- 有界纪律: 配置为用户可写面, 子表条目数/键长必须有界(openclaw topics 无界为配置面自由; 本项目沿 inc-268 有界纪律, 话题子表每条目 50 条上限).

## 四、设计与实现

- FailureNoticeGovernanceOverride 增可选 topics 子表(Record<string, Override>): 键 = 线程 ID(trim 非空 ≤ maxKeyLength, 原型链键拒收), * = 话题通配.
- 归一重构: coerceOverrideMap(raw, maxEntries, withTopics) 会话级与话题级共用键纪律; 话题层 withTopics = false —— 话题条目仅收三个治理字段, 嵌套 topics 被剥离(无更深层); 仅携带 topics 的会话条目保留(无直接治理字段不丢弃).
- 解析级联升级: resolveFailureNoticeGovernanceFor(raw, to, threadId?) —— 会话条目选取不变(精确 > *); 传入 threadId 且条目携带 topics 时 topicConfig = { ...topics[*], ...topics[threadId] } 逐字段合并(openclaw 原式), 级联 = 话题合并字段 > 会话条目字段 > 通道级字段 > 缺省值; threadId 缺位或条目无 topics → 行为与 inc-268 完全一致(向后兼容).
- ?? nullish 安全沿用: 话题 cooldownMs 0 合法不穿底.
- 接线: InboundBridge 生成失败回执解析传入 ev.message.threadId(scope 键同源自 inc-263); 发送失败回执复用同一 gov.
- 有界: FAILURE_NOTICE_BOUNDS.overrides 增 maxTopicsPerEntry = 50.
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42; 台账 schemaVersion 不变(治理状态与策略面分离).

## 五、偏离与如实声明

- openclaw cooldown 为固定常量 4h 不可分层; 本项目 cooldownMs 可分层配(inc-266 已声明的增强, 沿用).
- openclaw topics 子表无界; 本项目有界 50 条(配置面有界纪律优先, 超限按插入序截断如实声明).
- openclaw 群组级为整条目选取而话题级为字段合并(两层纪律不同); 本项目如实呈现同一差异, 不强行统一.
- 话题键为精确匹配不做大小写不敏感回落(沿 inc-268 会话键纪律; 飞书话题 id 与 telegram thread_id 均为精确 ID, 无歧义碰撞面).
- UI 侧覆盖行编辑器保持会话级扁平; 话题级经配置文件写入(normalizeFailureNoticeGovernance 为配置读侧与 UI 侧共用入口) —— UI 话题行编辑留 backlog, 如实挂账.
- 账户层仍无对应物(单账号通道, inc-263 声明延续).

## 六、测试

- failure-notice-guard 新增 FN-7 话题级覆盖 11 例(精确优先/通配回落/字段合并/精确逐字段优先/threadId 缺位向后兼容/条目无 topics/话题 cooldownMs 0/原型链话题键拒收/全非法话题条目丢弃/子表有界 50 截断/仅 topics 条目保留 + 嵌套剥离).
- inbound-failure-notice 新增 IFN-6 接线 2 例(话题级 silent 带 threadId 抑制无 threadId 照常; 话题通配对带 threadId 消息生效).
- 定向 66 passed 绿(guard 49 + bridge 17); 过程修复如实记录: 多行参数列表首写缺逗号 TS1005; 集成测试 set 调用行大括号少两层 esbuild 转换失败.

## 七、全量

- 全量: 6853 passed / 0 failed / 36 skipped(6889 例; 514 文件: 512 passed + 2 既有环境门控 skip, 515.55s; 较 inc-271 基线 6840/0/36 位移恰为 +13 例净增 —— failure-notice-guard 11 + inbound-failure-notice 2, 零回归; 文件数 514 → 514)。
