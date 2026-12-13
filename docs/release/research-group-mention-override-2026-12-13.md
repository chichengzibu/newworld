# 调研: 每群提及策略覆盖(inc-275)

日期: 2026-12-13. 主题: 入站提及门控的每群覆盖 —— normalizeGroupMentions 有界归一 + resolveGroupMentionOverride 字段级级联, 闭合 inc-254/274 挂账「requireMention 每群覆盖(openclaw groups.<chatId>)」.

## 一、问题与动机

- inc-254 群聊回复门控(requireMention)是通道级布尔: 整通道要么门控要么不门控. 实际运维需要「仅高噪音群门控, 其余群保持逐条回复」的每群粒度.
- openclaw 配置契约 src/config/types.telegram.ts(inc273 归档)含 TelegramAccountConfig.groups?: Record<string, TelegramGroupConfig> —— 每群配置表是一等契约字段; extensions/feishu/src/policy.ts 级联 groups.<chatId>.requireMention ?? channels.<ch>.requireMention(inc-254 取证)是其解析纪律.
- 本项目 IMConfigStore inc-254 注释明示「每群覆盖留 backlog」, inc-274 延续挂账, 本轮闭合.

## 二、活体取证(本轮 api.github.com / raw main 实取, 归档 .tmp-build-logs/inc275-*)

1. src/config/group-policy.ts(7054B) resolveChannelGroupRequireMention 实取: resolveChannelGroupPolicy(精确群组条目 + * 缺省) → buildSelectedGroupScope 投影(requireMention 只收 typeof 为 boolean 的显式布尔) → resolveScopeRequireMention; resolveChannelGroupConfig 精确键优先 + 可选大小写不敏感回落扫描.
2. src/config/group-scope-tree.ts(4251B) resolveFromScopes 实取: 字段级级联 —— 选中 scope 节点字段缺位 → * 缺省节点 → 缺位; resolveScopeRequireMention 决策序(before-config 覆盖 / 配置显式布尔 / after-config 覆盖 / configuredScopeDefaultsToNoMention / 最终缺省 true).
3. src/config/types.channel-messaging-common.ts(3005B): CommonChannelGroupConfig = SchemaContract<ChannelGroupEntrySchema> + tools —— 群条目基础契约为 schema 驱动. 取证过程如实: raw 通道一次网络抖动失败, 经 api.github.com contents 端点(base64)取回.
4. extensions/telegram/src/group-config-helpers.ts(inc272 归档 3257B) resolveTelegramScopedGroupConfig: 负 chatId(以 - 开头)走 groups, 私聊走 direct; 整条目选择纪律(精确 chat 屏蔽通配字段).
5. 代码搜索(search/code): resolveChannelGroupPolicy 命中 15 文件 —— 每群策略解析为跨通道共享契约而非孤立字段.

## 三、行业交叉参照

- 每群覆盖 + 通配缺省是群配置通用模式(openclaw groups.<chatId> / 飞书 group ?? account / Slack 通道配置解析); 字段级级联(精确 > 通配 > 通道)与 inc-268 失败通知治理覆盖级联同构.
- 只收显式布尔(typeof boolean 投影)与 inc-274 normalizeRequireMentionInBotThreads 同纪律 —— 配置归一必须区分显式 false 与未设置.

## 四、设计与实现

- IMConfigStore.ts: groupMentions?: Record<string, { requireMention?: boolean }> 字段(键 = 会话 ID, * = 通配).
- GroupReplyPolicy.ts: GroupMentionPolicy 接口 + normalizeGroupMentions(只收显式布尔; 键 trim 非空 ≤ 200, 原型链键拒收, 有界 100 条目, 无显式字段的条目不写) + resolveGroupMentionOverride(精确会话键 > * 通配 > 缺位, hasOwn 严格查找).
- InboundBridge.ts: effectiveGroupRequireMention = 每群覆盖 ?? 通道级 requireMention; 作为 bot 线程三态覆盖的基值(openclaw 层叠纪律: 群级 requireMention 解析后 bot 线程覆盖再叠加).
- ImManagement.vue: 「每群提及策略」行编辑器(会话 ID + 三态选择: 跟随通道门控 / 要求提及 / 免提及; 复用 override-row 模板; 写回结构与归一器口径严格一致).
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42.

## 五、偏离与如实声明

- openclaw account 层覆盖本项目无对应物(单账号通道, inc-248/254 同纪律).
- openclaw 未配置群缺省要求提及(resolveScopeRequireMention 最终缺省 true), 本项目通道级缺省 false(inc-254 纪律) —— 每群 requireMention=true 可在通道门控关闭时为单群启用门控(超集面, 如实声明).
- 大小写不敏感键匹配(openclaw groupIdCaseInsensitive)未引入 —— 平台会话 ID 为精确字符串(Telegram 数字 chatId / 各平台不透明 ID), 无大小写变体证据.
- openclaw groupPolicy 准入语义(allowlist / configuredScopeDefaultsToNoMention)本项目无对应面(准入面独立: IMInboundGuard / 权限管理器, inc-254 纪律不变).
- 每群 requireMentionInBotThreads 继承(openclaw 群条目继承同字段)记 backlog.

## 六、测试

- group-reply-policy.test.ts +11 GRP-4 例(归一 5: 非对象输入 / 显式布尔 / 原型链拒收 / 键长界 / 有界截断; 解析 6: 精确命中 / 精确优先 / 通配回落 / 空 chatId / 原型链不命中 / normalize → resolve 集成), 11 → 22.
- inbound-bridge.test.ts +6 IB-11 例(每群 require 启用门控 / 每群豁免放宽 / 直聊不受影响 / 通配作用 / 无配置通道级回归 / 每群覆盖进入 bot 线程策略基值), 32 → 38; 预发送经真实 router 记录所有权后 mockClear(IB-10 纪律).
- ImManagement 视图 +5 例(水合 / 写回 / 全跟随删除 / 同键后者覆盖 / openEditDialog 往返保真), 91 → 96.
- 过程修复如实: ① 原型链键测试首跑失败 —— 精确键未命中时通配回落是合法语义, 修正测试预期而非实现; ② 视图模板文本节点的 groups.<chatId> 尖括号被解析为元素标签致 SFC 收集失败, 改纯文本表述.

## 七、全量

- 全量: 6900 passed / 0 failed / 36 skipped(6936 例; 515 文件: 513 passed + 2 既有环境门控 skip, 545.72s; 较 inc-274 基线 6878/0/36 位移恰为 +22 例净增 —— GRP-4 11 + IB-11 6 + 视图 5, 零回归; 文件数 515 → 515).
