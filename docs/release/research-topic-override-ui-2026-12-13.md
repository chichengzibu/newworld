# 调研: 话题级覆盖 UI 行编辑(inc-273)

日期: 2026-12-13. 主题: 失败通知治理话题级覆盖的用户面 —— 扁平 UI 行 ↔ 嵌套配置映射, 闭合 inc-272 挂账「UI 话题行编辑」.

## 一、问题与动机

- inc-272 话题级覆盖机制落地但仅配置可写面: 运维需手写嵌套 JSON(overrides → 会话条目 → topics 子表)才能配置话题静默, 与 inc-268 会话级覆盖的 UI 行编辑器体验割裂.
- 同一覆盖编辑器应同时承载会话级与话题级: 群内不同话题噪音水平不同, 「某群某话题静默」需要与「某会话静默」同等的编辑便利性.
- openclaw 为 headless 配置驱动(无配置 UI) —— 本 UI 是本项目超越竞品面的增值, 非对标翻译, 如实定位.

## 二、活体取证(本轮 api.github.com / raw main 实取, 归档 .tmp-build-logs/inc273-*)

1. src/config/types.telegram.ts(3776B) 配置契约实取: TelegramGroupConfig.topics?: Record<string, TelegramTopicConfig> —— topics 为字符串键记录; TelegramTopicConfig 含 errorPolicy?: always|once|silent —— 话题级策略是配置契约一等字段(与 inc-272 级联实现同构); 同契约另见 requireMentionInBotThreads / ingest 等字段(本项目治理面无对应字段, 不编造; requireMentionInBotThreads 记 backlog).
2. extensions/telegram/src/group-config-helpers.ts(inc-272 归档 3257B, 本轮沿用): 话题键语义 = String(messageThreadId) 精确 + * 通配; 合并 = { ...defaultConfig, ...exactConfig } 逐字段 —— UI 行写回的键口径与解析口径一致.
3. extensions/telegram/src/error-policy.ts(inc-272 归档 2326B, 本轮沿用): resolveTelegramErrorPolicy 从配置对象解析 —— openclaw 无配置 UI 面(纯配置驱动), 本项目 UI 行编辑器为增值面.
4. 代码搜索(search/code): TelegramTopicConfig 命中 10 文件(配置契约/插件 SDK 契约/telegram 扩展族) —— topics 子表为跨层共享契约而非孤立字段.

## 三、行业交叉参照

- 层级配置的扁平表格视图是通用编辑模式: 防火墙规则表(一行 = 一个 scope × 动作组合)、kubectl 标签选择器列表 —— 一行一(会话, 话题)组合, 空话题列 = 会话级行; 嵌套结构在写回时重建.
- 行级固定宽度 + 换行兜底: 输入不引起布局移位(inc-268 纪律沿用); 小窗兜底 flex-wrap.

## 四、设计与实现

- OverrideRow 增 topic 字段(话题 ID, 线程 ID 或 *; 空 = 会话级行).
- initOverrideRows 水合展开: 条目携带任一直接治理字段 → 会话级行(topic 空); topics 子表逐键展开为话题行(仅携带 topics 的条目也展开 —— 与 inc-272 归一器「仅 topics 条目保留」对称).
- syncOverrideRows 嵌套重建: 同会话多行合并为一条目(会话级行写直接字段, 话题行写 topics[话题键]); 同话题键重复行后者覆盖前者(Map 语义); 会话 ID 为空的行不写(嵌套结构无对应面, 话题行必须挂在会话下).
- 往返保真: 冷却秒 ↔ ms 整数往返; 水合后未改动同步结构与原配置一致(测试钉住).
- 模板: 覆盖行新增话题 ID 输入列(maxlength 200 与归一器键长同界) + 提示文案更新; 对话框加宽 600 → 780px(原会话级行 554px 已逼近 600px 内容宽, 新列必须扩宽) + 行 flex-wrap 兜底 + 列宽重平衡(150/120/96/90/90).
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42; 配置面零 schema 变化(写回结构与 inc-272 归一器完全一致).

## 五、偏离与如实声明

- openclaw headless 无配置 UI —— 本 UI 为超越竞品面的增值, 行编辑语义严格对齐其配置契约与解析口径.
- UI 只写三个治理字段(policy/cooldownMs/afterFailures); openclaw TelegramTopicConfig 另含 ingest/requireMentionInBotThreads/groupPolicy 等字段, 本项目治理面无对应字段不编造(requireMentionInBotThreads 记 backlog).
- 对话框加宽 600 → 780px 为通道对话框全局变化(其余表单字段随之变宽, 无截断风险, 如实声明).
- 同话题键重复行后者覆盖前者为 Map 语义(与配置对象同构); 不做重复键 UI 警示(编辑面简单优先).

## 六、测试

- ImManagement 视图新增 inc-273 describe 6 例(水合展开/话题行写回 ms 换算/空会话 ID 不写/同会话多行合并/同键后者覆盖/往返保真).
- 视图回归 85 → 91 全绿; 过程修复: 本轮无(一次通过).

## 七、全量

- 全量: 6859 passed / 0 failed / 36 skipped(6895 例; 514 文件: 512 passed + 2 既有环境门控 skip, 520.55s; 较 inc-272 基线 6853/0/36 位移恰为 +6 例净增 —— ImManagement 视图 6, 零回归; 文件数 514 → 514)。
