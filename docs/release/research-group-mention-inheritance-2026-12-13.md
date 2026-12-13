# 调研: 每群 bot 线程提及继承(inc-276)

日期: 2026-12-13. 主题: 入站提及门控的每群 bot 线程维度 —— GroupMentionPolicy 条目双字段 + resolveGroupBotThreadMentionOverride 字段级级联(openclaw feishu configuredBotThreadMention 群 ?? 账号继承等价), 闭合 inc-274/275 挂账「每群 requireMentionInBotThreads 继承」.

## 一、问题与动机

- inc-274 落地通道级 requireMentionInBotThreads 三态覆盖(bot 所有权线程: true = 仅显式提及有效, false = 免提及, 缺位 = 跟随通道门控); inc-275 落地每群 requireMention 覆盖(groupMentions 字段, 级联 精确 > 通配 > 通道). 两维度交叉处仍有缺口: 每群条目无法单独覆盖 bot 线程维度 —— 同一群内「普通消息免提及但 bot 线程要求提及」的运维语义无配置面.
- openclaw 的对应契约是继承而非并列: 群条目契约继承 bot 线程字段, 解析时 群 ?? 账号 级联. 本项目 inc-275 条目结构已为双字段留位, 本轮闭合继承面.

## 二、活体取证(本轮 api.github.com contents 端点实取, 归档 .tmp-build-logs/inc276-*)

1. extensions/feishu/src/policy.ts(10919B) resolveFeishuGroupConfig 实取(240-247 行): 空 groupId → undefined; resolveFeishuExplicitGroupConfigKey(222-238 行) 键查找语义 = Object.hasOwn 精确命中, 否则大小写不敏感扫描(排除 * 键), 均不中 → 回落 groups 通配键; resolveFeishuReplyPolicy(265-293 行) 级联 = 群条目 requireMention ?? 账号合并配置 ?? (groupPolicy 非 open).
2. extensions/feishu/src/bot-thread-mentions.ts(inc274 归档 2872B) configuredBotThreadMention 实取(39-41 行): resolveFeishuGroupConfig 取群条目 requireMentionInBotThreads ?? account.config.requireMentionInBotThreads —— 群 ?? 账号 继承级联的原始出处.
3. src/config/types.telegram.ts(inc273 归档 3776B) 群条目契约实取: 67 行 groups?: Record<string, TelegramGroupConfig>; 92-93 行 TelegramTopicConfig 携 requireMentionInBotThreads?: boolean; 101-103 行 TelegramGroupConfig = TelegramTopicConfig 派生 + topics 嵌套 —— 群条目一等继承 bot 线程字段, 非并列新字段.

## 三、行业交叉参照

- 继承式覆盖(群条目缺位 → 上层缺省)是配置系统通用模式: openclaw 群 ?? 账号 / 飞书 policy.ts 群 ?? 通道 / inc-268 失败通知治理会话覆盖 ?? 通道缺省. 字段级级联(精确 > 通配 > 缺位)与 inc-275 requireMention 解析同构 —— 同一表结构两维度共用查找助手是自然实现.
- 只收显式布尔纪律延续: 非布尔值逐项丢弃, 无显式字段的条目不写(空条目无解析面).

## 四、设计与实现

- GroupReplyPolicy.ts: GroupMentionPolicy 条目扩展 requireMentionInBotThreads?: boolean(双字段); normalizeGroupMentions 逐项双字段归一(至少一个显式布尔才写条目); 新增私有助手 pickGroupScopedBoolean(groups, chatId, field) —— 精确 > 通配 > 缺位, hasOwn 严格查找, 字段间不串扰; resolveGroupMentionOverride 与新增 resolveGroupBotThreadMentionOverride 共同委托该助手.
- IMConfigStore.ts: groupMentions 值类型由单字段内联结构改为 GroupMentionPolicy(类型导入, 结构兼容).
- InboundBridge.ts: bot 线程三态消费序 = resolveGroupBotThreadMentionOverride(每群) ?? normalizeRequireMentionInBotThreads(通道级); requireMention 基值仍走 inc-275 每群 ?? 通道级 —— 两维度独立解析, 层叠纪律与 openclaw 一致(群级 requireMention 解析后 bot 线程覆盖再叠加).
- ImManagement.vue: 每群提及策略行编辑器增第二维度选择(bot 线程: 跟随 / 要求提及 / 免提及); 行结构 GroupMentionRow 增 botThread 字段, 水合与写回双维度独立, 与解析器同一口径.
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42.

## 五、偏离与如实声明

- 大小写不敏感键扫描(openclaw resolveFeishuExplicitGroupConfigKey 有)未引入 —— 本项目会话 ID 为平台不透明精确字符串(Telegram 数字 chatId 等), 无大小写变体证据; inc-275 已声明, 本轮延续.
- 账号层继承(openclaw 群 ?? 账号)本项目无对应物(单账号通道) —— 级联简化为 每群 ?? 通道级, 语义方向一致.
- 所有权事实面仍为本地出站跟踪(openclaw 根作者判定近似, inc-274 偏离声明不变).
- 每群覆盖与通道级三态的交叉语义(每群 botThread=true 覆盖通道缺位, 每群 botThread=false 覆盖通道 true)为 openclaw 继承语义的直接推广, 无额外发明.

## 六、测试

- group-reply-policy.test.ts +6 GRP-5 例(双字段归一 / 非布尔逐项丢弃 / 精确命中 / 精确优先 + 通配回落 / 空 chatId + 原型链 / 字段级不串扰集成), 22 → 28.
- inbound-bridge.test.ts +5 IB-12 例(每群 botThread 启用隐式失效 / 缺位跟随通道对照 / 每群 botThread 豁免覆盖通道门控 / 通配作用 / 每群 requireMention 豁免 + botThread 要求提及交叉 —— 三态覆盖每群豁免), 38 → 43; 预发送经真实 router 记录所有权后 mockClear(IB-10 纪律).
- ImManagement 视图 +4 例(双字段水合 / 双维度写回不串扰 / 同键覆盖 + 全跟随删除 / openEditDialog 往返保真), 96 → 100.

## 七、全量

- 全量: - 全量: 6915 passed / 0 failed / 36 skipped(6951 例; 515 文件: 513 passed + 2 既有环境门控 skip, 547.66s; 较 inc-275 基线 6900/0/36 位移恰为 +15 例净增 —— GRP-5 6 + IB-12 5 + 视图 4, 零回归; 文件数 515 → 515).
