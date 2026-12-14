# 调研报告: finding 过滤面 —— severity 复选框 + checkId 下拉(openclaw skip/only 等价)(inc-359)

## 一 问题与动机

inc-349 结构化 findings 面在 checkId 字段注释写明「过滤与白名单面(openclaw checkId 纪律)」, category 字段注释写明「独立于 severity, 供过滤」—— 过滤面是 finding 形状设计时的预留能力, 至今未兑现。诊断检查项随 backlog 增长(warning 级检查面/CI 白名单面), findings 变多后无过滤的平铺清单会淹没高优问题。本迭代兑现: 活动诊断面板加过滤行 —— severity 复选框(带分面计数) + checkId 下拉(全部/去重 checkIds), 过滤后空态诚实呈现(绝不误报健康)。

backlog 出处: docs/release/research-audio-cli-structured-findings-2026-12-14.md L54「finding 过滤面(checkId/severity 过滤, openclaw skip/only 等价); finding CI 白名单面(另挂)」。

对标结论: Windows 事件查看器 Filter Current Log(事件级别 + 事件 ID 双维过滤, severity 复选框 = 级别等价, checkId 下拉 = ID 等价); SonarQube 问题页分面计数(复选框带计数循此); kubectl --field-selector(身份键优先于文案匹配)。

## 二 取证

- 本地证据(行号为改动前基线):
  - finding 形状(electron/llm/AudioCliDetection.ts L50-68): checkId 注释「过滤与白名单面(openclaw checkId 纪律)」/ category 注释「独立于 severity, 供过滤」—— 过滤面为设计预留;
  - 现有 checkId 全集: audio-cli/command-not-found / ffmpeg-not-found / placeholder-unset(x2) / candidates-detected —— 全部 audio-cli/ 前缀, 下拉选项按出现顺序去重即可, 无需静态注册表;
  - !configured 时 findings 恒空(L158 起 findings.push 全部在 if (entry) 块内)—— 面板 v-else 重构语义等价, 未配置/健康态无过滤行;
  - 面板呈现方言(Settings.vue L509-517): message severity 着色 + fixHint 次要色 —— 过滤只改「显示哪些」不改方言; 控件先例 el-select L468/L482;
  - element-plus 2.13.7 经 unplugin-vue-components 按需注入(main.ts L5: 不再全量注册), ElementPlusResolver 覆盖全部 EP 组件;
  - zh 术语惯例「问题」(cliDiagOk 未发现问题 / cliHistoryIssues N 个问题)。
- 外部证据(api.github.com contents 接口 ref=dev 活体抓取, 2026-12-14): element-plus/element-plus packages/components/checkbox/src/checkbox.ts(归档 .tmp-build-logs/element-plus-checkbox-props.ts 5096 bytes): modelValue?: number|string|boolean(binding value, 独立复选框 v-model 布尔绑定官方 API) + value 仅用于 checkbox-group 内 + emits UPDATE_MODEL_EVENT/change。
- 调研笔记: .tmp-build-logs/inc359-research-notes.md。

## 三 行业交叉参照

- Windows 事件查看器 Filter Current Log: 按事件级别(critical/error/warning/information)与事件 ID 过滤当前日志 —— 桌面平台成熟的「级别 + 身份键」双维过滤先例; 本面 severity 复选框 = 事件级别等价, checkId 下拉 = 事件 ID 等价(广为人知概念声明)。
- SonarQube 问题页 facet 过滤(severity/rule 分面计数): 分面计数随选项呈现帮助用户预判过滤后果 —— 复选框带计数(错误 (2) 式)循此; SonarQube 闭源, 依产品知识引用如实声明。
- kubectl --field-selector / -o json: 命令行字段过滤纪律 —— 身份键(checkId)优先于文案匹配; 本面不做文案匹配过滤(message 是不稳定文案, checkId 才是身份键)。
- VS Code 问题面板: 过滤框为文案匹配维度 —— 形态不同, 不采纳(见五); 取其「过滤状态会话内保持」纪律。
- openclaw skip/only: 循本仓 inc-349 研究文档引用(本面 backlog 出处); openclaw 仓库侧未活体复核, 如实声明。等价映射: skip = severity 复选框取消勾选(排除该级), only = checkId 下拉单选(仅看该检查)。

## 四 设计与实现

1. 作用面: 仅活动诊断面板(cliActiveDiagnostic)。历史展开行/差分行不过滤 —— 历史是逐条目快照, 独立过滤属另一信息架构(进 backlog 评估); 导出面不过滤(视图关注点, 导出保持全量附证诚实)。
2. severity 模型: cliFindingSeverityShown ref 对象 {info, warning, error} 默认全 true —— 取消勾选 = skip 该级(openclaw skip 语义); 三个独立 el-checkbox 布尔 v-model(checkbox.ts 官方 modelValue API, 跨版本最稳), 弃 checkbox-group(组内 value 语义有 label->value 迁移史)。
3. checkId 模型: cliFindingCheckIdFilter ref 字符串, '' = 全部, 否则单选 only(openclaw only 语义); el-select(文件既有先例)选项 = 当次 findings 去重 checkId 按出现顺序 —— 新检查项自动入选项, 无需维护静态注册表。
4. 组合语义: AND(severity 显示 且 checkId 匹配或为全部)。
5. 分面计数: cliFindingSeverityCounts 按未过滤全量计数(复选框标签 错误 (2) 式)—— 用户可预判过滤后果; warning 级当前恒 0(warning 预留)如实呈现不隐藏, 为 warning 级检查面预留。
6. 过滤空态诚实: findings > 0 但过滤后为 0 时呈现「全部问题已被过滤隐藏」次要色行 —— 绝不复用健康绿行(那会说谎); 健康行仅在 findings 真实为 0 时呈现。
7. 模板重构: 面板 v-if/v-else-if 链后追加 template v-else 承载过滤行 + cliPanelFindings 列表 + 过滤空态行 —— !configured/健康态语义等价(!configured findings 恒空已取证); findings 列表数据源由 cliActiveDiagnostic.findings 换为 cliPanelFindings。
8. 过滤状态生命周期: 会话内跨诊断重跑保持(用户关注面稳定, SonarQube/VS Code 问题面板同向); 选中 checkId 在新诊断中消失时保持选中(诚实空态, 无隐藏自动重置)。
9. 无 IPC / 无通道 / 无金丝雀变更(312 不变): 纯渲染端 + composable 改动(条目形状本就含 checkId/severity, inc-349 已落盘)。BUILTIN_TOOLS 42 不变。

## 五 偏离与如实声明

- 无文案匹配过滤(VS Code 问题面板形态): message 是不稳定文案(随诊断演进), checkId 才是身份键(kubectl/SonarQube 同向); 文案过滤属另一信息架构, 不采纳。
- checkId 单选而非多选 skip: 「全部除 X」为低频需求; severity 面可表达多级 skip, checkId 面 only 单选覆盖主场景(openclaw only 等价)。
- 过滤状态不跨会话持久化(内存 ref): 过滤偏好持久化属「过滤配置会话持久化面」backlog; 会话内跨重跑保持已足够本轮排障价值。
- 历史展开行不过滤: 逐条目快照独立过滤属另一信息架构, 挂「过滤面历史应用评估」backlog; 导出保持全量(附证诚实, inc-358 口径)。
- checkId 原串呈现(audio-cli/command-not-found 式): 显示名映射属「诊断结果面板中文化映射面」backlog; 原串是稳定身份键, 如实呈现不发明文案。
- SonarQube 闭源依产品知识引用; openclaw 仓库侧未活体复核, 循本仓 inc-349 文档引用 —— 均如实声明。
- el-checkbox 本文件无先例: EP 2.13.7 经 unplugin-vue-components 按需注入(resolver 覆盖全部 EP 组件), vue-tsc 0 错(无 components.d.ts 亦同口径, 既有 el-switch/el-select 同等待遇)。
- 无动画无过渡: 过滤行显隐为条件渲染直进直出 —— 每个特效每个动画都要有存在的意义, 过滤是静默工具面, 此处没有存在的意义。

## 六 测试

- tests/unit/use-audio-cli-settings.test.ts 新增 7 例: 默认全量 + 计数与选项准确 / 取消勾选 error 排除该级(计数保持未过滤口径) / 全取消勾选面板空 / checkId 单选 only + 选项去重 / AND 组合(severity 隐藏时该 checkId 亦不呈现) / 过滤状态跨诊断重跑保持 / 无激活诊断空态(空数组 + 全零计数)。
- 定向 6 文件 82 例全绿(含 i18n-key-audit 键对称审计, i18n, 诊断历史 handler/export handler/diff 回归)。
- 全量 Vitest 7968 passed, 0 failed, 36 skipped, 565 文件, 时长 608.84s。

## 七 Backlog 增量

- 过滤配置会话持久化面: 过滤偏好(选中 severity/checkId)跨会话持久化。
- 过滤面历史应用评估: 历史展开行独立过滤(逐条目快照信息架构)。
- 诊断结果面板中文化映射面: checkId/message 显示名映射(过滤面原串呈现为临时口径)。
- finding CI 白名单面(openclaw CI allowlist 等价); docsUrl 字段面; warning 级检查面(旧配置格式/废弃键检查); severity 启动行为面(需产品决策); 启动诊断时间戳显示面。
- 导出信封 version 字段面(联动导入面); 诊断历史导入面; 导出路径记忆面。