# 调研: 失败通知治理每会话覆盖(inc-268)

日期: 2026-12-13。主题: failureNoticeGovernance 每会话覆盖 —— openclaw telegram errorPolicy 层叠纪律等价。

## 一、问题与动机

- inc-263 起失败通知治理策略面为通道级(IMConfig.failureNoticeGovernance): policy/cooldownMs/afterFailures 全通道统一。
- 运维现实: 噪声会话(测试群/低价值群)需静默, 关键会话需更严阈值 —— 通道级一刀切存在缺口。
- openclaw 的 errorPolicy 为 topic > group > account > 缺省 四层字段级联, 且策略三值(always/once/silent)与本项目 FailureNoticePolicyMode 同构(inc-263 已声明) —— 本轮把级联纪律移植到会话级。

## 二、活体取证(本轮 api.github.com / raw main 实取)

1. extensions/telegram/error-policy.ts(2326B, 归档 .tmp-build-logs/inc268-openclaw-tg-error-policy.ts):
   - resolveTelegramErrorPolicy: policy = topicConfig?.errorPolicy || groupConfig?.errorPolicy || accountConfig?.errorPolicy || "always" —— 字段级联, 首个非空即胜。
   - cooldownMs = DEFAULT_ERROR_COOLDOWN_MS(4h 固定常量, 不随群可配) —— 本项目 cooldownMs 通道级可配, 覆盖项再可配为超集, 偏离如实声明。
   - 上游改名漂移如实记录: inc261 归档路径 telegram-error-policy.ts 现 404, 现路径 error-policy.ts, 与归档逐字节一致(本轮验证)。
2. extensions/telegram/group-config-helpers.ts(3257B, inc268-openclaw-tg-group-config-helpers.ts):
   - resolveTelegramScopedGroupConfig: 群组级 groupKey = [chatIdStr, "*"].find(Object.hasOwn) —— 精确命中优先, "*" 回落, 整条目选取(注释原文 an exact chat hides every wildcard field)。
   - 话题级: topics map 的 "*" 缺省与精确话题字段合并 { ...defaultConfig, ...exactConfig } —— 话题级为字段合并。
   - resolveTelegramGroupIngestEnabled: topicConfig?.ingest ?? groupConfig?.ingest ?? defaultConfig?.ingest —— 同文件 ?? 级联第二例。
3. extensions/feishu/src/policy.ts(10919B, inc268-openclaw-feishu-policy-resolver.ts):
   - resolveFeishuGroupConfig: 精确 groupId → 大小写不敏感回落(排除 "*") → groups["*"] —— 跨平台同纪律(飞书/Telegram 均精确 + "*" 通配)。

## 三、行业交叉参照

- Prometheus Alertmanager 路由树(docs/configuration.md 活体实取 98627B, inc268-alertmanager-configuration.md): 官方口径 most optional configuration parameters ... are inherited from its parent node if not set —— 子路由未设继承父节点 = 字段级联继承, 与本轮「覆盖未设字段回落通道级」同纪律族。
- 分层配置解析(越具体层越优先, 未设回落上层)为配置系统业界共识: Alertmanager 路由树 / Kubernetes 配置合并 / ESLint 级联配置同型。本项目级联(精确 > "*" > 通道级 > 缺省)为该模式在单通道面的简化(openclaw 账户层本项目无对应物 —— 单账号通道, inc-263 已声明)。

## 四、设计与实现

- 配置面: failureNoticeGovernance.overrides?: Record<string, { policy?, cooldownMs?, afterFailures? }>(附加字段, 类型兼容, schema 不升版)。
- 解析级联 resolveFailureNoticeGovernanceFor(raw, to): 精确会话键 > "*" 会话通配 > 通道级字段 > 缺省值; ?? nullish 安全 —— cooldownMs 0 为合法值不得穿底。
- 有界纪律: FAILURE_NOTICE_BOUNDS.overrides = maxEntries 100(超限按插入序保留前 100) + maxKeyLength 200(逐项丢弃); 原型链键 __proto__/constructor/prototype 拒收(配置为用户可写面, 防御性); 非法值同一校验器 pickGovernanceFields 逐项丢弃(通道级与覆盖项单点)。
- 接线: InboundBridge 按 ev.message.to 每会话解析(生成失败 + 发送失败回执两路径共用 gov); IMConfigStore 类型注释同步(顺带修正过时表述: 冷却上限 7 天, 持久化 inc-264 已建)。
- UI: ImManagement.vue 每会话覆盖编辑器 —— 会话 ID 输入(maxlength 200) + 策略选择 + 冷却/阈值 + 删除/添加; 行级固定宽度防布局移位; 空会话 ID = 不写(跟随上级级联, unset 语义一致)。
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42。

## 五、偏离与如实声明

- openclaw 三层 topic > group > account; 本项目 v1 会话级两层(账户层无对应物 —— 单账号通道; 话题层 = 线程级覆盖留 backlog)。
- openclaw 话题级为字段合并 { ...default, ...exact }, 群组级为整条目选取; 本项目会话级覆盖为单条目无合并层, 语义更简。
- openclaw 群组键有大小写不敏感回落(feishu policy.ts); 本项目仅精确匹配 —— provider 原生 ID(Telegram 数字 ID/Slack 大写前缀)避免大小写折叠歧义碰撞。
- openclaw 冷却为固定常量不可配; 本项目 cooldownMs/afterFailures 亦可覆盖(超集, 如实声明)。
- UI 与配置面均不引入话题级嵌套 —— 全表面保持活配置面, 避免死表面。

## 六、测试

- failure-notice-guard 30 → 38 例(FN-6 8 例: overrides 归一逐项丢弃 / 有界截断 + 键长边界 / 原型链键拒收且无污染 / 精确优先 / "*" 回落 + 字段级联 / cooldownMs 0 nullish 安全 / 无命中等价旧解析 / 仅 overrides 配置)。
- inbound-failure-notice 12 → 15 例(IFN-5 3 例: 每会话 silent 覆盖 / "*" 通配 + 精确覆盖 / 每会话 afterFailures 阈值)。
- 回归 failure-notice-governance-store 18 + failure-cause-classifier 13 绿, 定向 84 passed 绿。
- 全量裁决记录: 第一次全量(523.86s)两失败 —— tests/integration/mcp-job-object AppContainer SID 用例并发负载下超时(既有易波, 单独重跑 4/4 绿裁决) + runtime-icon-registry 报 Plus 未注册(本轮新增按钮 :icon 引用暴露缺口 —— 该守卫扫描渲染端源码中字符串形态的图标名引用, 修复为 src/icons/runtimeIcons 注册 Plus); 第二次全量全绿零失败(513.27s)。

## 七、全量

- 全量: 6801 passed / 0 failed / 36 skipped(6837 例; 512 文件: 510 passed + 2 既有环境门控 skip, 513.27s; 较 inc-267 基线 6790/0/36 位移恰为 +11 例净增 —— failure-notice-guard 8 + inbound-failure-notice 3, 零回归; 文件数 512 不变)。
