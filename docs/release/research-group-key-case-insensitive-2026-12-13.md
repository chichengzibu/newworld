# 调研: 大小写不敏感群键级联(inc-281)

日期: 2026-12-13. 主题: pickGroupScopedBoolean 三层键级联 —— 精确会话键 > 大小写不敏感会话键 > * 通配(openclaw resolveFeishuExplicitGroupConfigKey + resolveScopeKeyCaseInsensitive 融合等价), 闭合 inc-278 残余「大小写不敏感群键匹配」.

## 一、问题与动机

- inc-275/276 每群覆盖级联为精确会话键 > * 通配 > 缺位; 用户在 UI 配置群键时大小写手误一格, 覆盖即静默失效(回落通道级), 用户无感知 —— 配置面缺错字容忍.
- openclaw 存在两个独立的大小写不敏感群键解析面(本轮活体核实): feishu resolveFeishuExplicitGroupConfigKey(精确 > 大小写不敏感排 * > undefined, 再回落 * 通配)与 scope 树 resolveScopeKeyCaseInsensitive(精确 > 大小写不敏感首键命中; * 在 buildChannelGroupsScopeTree 被拆为 defaults, 天然不参与键扫描).
- 公共基座 resolveFromScopes 为字段级级联(value !== undefined 即返, 否则续探更浅层)—— 与本项目 pickGroupScopedBoolean 字段间不串扰同纪律.
- 诚实定位: 本项目各平台会话 ID 为精确字符串(Telegram 数字, Slack 大小写敏感 ID), 平台侧 ID 无大小写变体证据; 本功能价值 = 配置键错字容忍(UI 用户手输群键)+ openclaw 平价, 非平台 ID 大小写变体假设.

## 二、活体取证(本轮 api.github.com contents 端点实取, 归档 .tmp-build-logs/inc281-*)

1. extensions/feishu/src/policy.ts(活体 10290B; inc276 归档 10919B, diff 仅 10 行注释删除, 逻辑未变): resolveFeishuExplicitGroupConfigKey —— groupId trim, 空或 * → undefined; 精确 Object.hasOwn(groups, groupId) 命中即返; 否则 normalizeOptionalLowercaseString(groupId) ?? 空串 与 Object.keys(groups).find(key 不等于 * 且 normalizeOptionalLowercaseString(key) 相等) 首键命中; resolveFeishuGroupConfig: 键命中 → groups[key], 否则 groups 的 * 项.
2. src/config/group-scope-tree.ts(4251B): resolveScopeKeyCaseInsensitive —— 空 key → undefined; 精确 hasOwn 命中即返; 否则 normalizeLowercaseStringOrEmpty(key) 与 Object.keys(tree.scopes).find(candidate 归一相等) 首键命中; buildChannelGroupsScopeTree 将 * 拆为 defaults(scopes 无 *, 大小写扫描天然不涉通配); resolveFromScopes 字段级级联(value !== undefined 即返, 否则续层, 终以 defaults).
3. packages/normalization-core/src/string-coerce.ts(3685B): normalizeOptionalString = 非字符串 → undefined + trim + 空 → undefined; normalizeOptionalLowercaseString = normalizeOptionalString(value)?.toLowerCase() —— 归一语义 = 字符串检查 → trim → 空检 → toLowerCase.
4. 代码搜索(search/code, 令牌鉴权): resolveFeishuExplicitGroupConfigKey 命中 1 文件(feishu 专属设计); normalizeOptionalLowercaseString 命中 extensions 内 84 文件(归一原语广泛使用); resolveFromScopes 命中 1 文件(group-scope-tree.ts).

## 三、行业交叉参照

- 配置标识符大小写不敏感是长期行业惯例: HTTP 字段名大小写不敏感(RFC 9110), DNS 标签大小写不敏感(RFC 1035), git config 变量名大小写不敏感 —— 标准文本引用(稳定标准, 未做活体抓取, 如实标注).
- 精确优先 + 大小写不敏感兜底 + 插入序确定性是 openclaw 两面共同融合模式: 精确命中恒胜(精确纪律不变), 大小写不敏感仅为错字兜底层.
- 键级级联与字段级级联正交: 键级决定「用哪个条目」, 字段级决定「条目无该字段续探」(resolveFromScopes 纪律).

## 四、设计与实现

- GroupReplyPolicy.ts pickGroupScopedBoolean 升三层级联: 层 1 精确会话键(hasOwn 严格查找, inc-268/275 纪律不变); 层 2 大小写不敏感(两侧 trim + toLowerCase, Object.keys 插入序首键命中, * 除外; 候选条目无该字段 → 续下一候选, resolveFromScopes 纪律); 层 3 * 通配(hasOwn 严格查找, 纪律不变).
- 双字段(requireMention / requireMentionInBotThreads)经共享助手自动继承同级联 —— InboundBridge 消费面零改动.
- 注释同步: resolveGroupMentionOverride / resolveGroupBotThreadMentionOverride / IMConfigStore 注释级联描述更新; ImManagement.vue 每群覆盖说明文案增「群键匹配大小写不敏感(精确 > 大小写不敏感 > 通配)」.

## 五、偏离与如实声明

- openclaw scope 树 * 拆离 vs feishu * 排除: 本项目取 feishu 式排除(groups 记录含 * 键, Object.keys 扫描显式跳过 *).
- 大小写不敏感多变体的字段级续探: openclaw 两面均取插入序首键命中后不再做变体内字段级续探; 本项目变体缺该字段时续下一候选(字段级级联纪律更彻底, 插入序确定性不变)—— 偏离如实声明.
- 键归一防御: 键在 normalizeGroupMentions 写入时已 trim; 层 2 对候选键仍做 trim + toLowerCase(防御性归一, 与 openclaw normalizeOptionalLowercaseString 语义一致).
- toLowerCase 为 JS 默认大小写折叠(与 locale 无关); 无 locale 变体处理(openclaw 同用 toLowerCase).
- 平台会话 ID 大小写变体证据: 无平台侧变体证据, 本功能定位为配置错字容忍 + openclaw 平价(inc-278 残余「记」转关闭).

## 六、测试

- group-reply-policy.test.ts +10(GRP-6: 大小写变体双向命中 / 精确优先 / 大小写不敏感优先于通配 / 多变体插入序首键 / 字段级级联跨变体 / 前后缀无误命中 / trim + 大小写复合 / bot 线程维度继承 / 无字段级联通配缺位 / chatId * 语义不变), 28 → 38.
- 定向 2 文件 91 passed 绿(GRP 38 + inbound-bridge 53 回归).
- 过程修复如实: 首版编辑脚本锚点漏一全角句号中止(无副作用), 改行级替换; 修整脚本漏常量定义抛错(未写盘), 补齐重跑.

## 七、全量

- 全量: 7044 passed / 0 failed / 36 skipped(7080 例; 519 文件: 517 passed + 2 既有环境门控 skip, 546.62s; 较 inc-280 基线 7034/0/36 位移恰为 +10 例净增 —— GRP-6 10, 零回归; 文件数不变).
