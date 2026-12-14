# 调研报告: 展开面 path 显示面 —— finding 精确配置路径呈现(message -> path -> fixHint 三段)(inc-360)

## 一 问题与动机

inc-349 结构化 finding 形状含 path 字段(精确配置路径, 可 null), 注释写明「精确配置路径(可用时)」—— 设计预留但 UI 从未呈现。用户看到「cli command not found」后要知道改哪个配置键, 只能从 fixHint 文案里人工解析; 导出信封(inc-358)里 entries 本就含完整 path, UI 与导出不同口径。本迭代兑现: 活动面板与历史展开块两处 findings 渲染环在 message 与 fixHint 之间呈现配置路径行, UI 与导出同口径(所见即所导)。

backlog 出处: inc-357 报告五「展开面不呈现 path/category: 与活动面板同口径(面板亦不呈现); 如需展示另挂『展开面 path 显示面』backlog」—— 本面兑现, 两环同开不造第三方言。

对标结论: kubectl 校验错误一律点名点分字段路径(k8s apimachinery field.Error 活体取证); Nielsen 启发式 #9(message 识别 -> path 定位 -> fixHint 恢复)。

## 二 取证

- 本地证据(行号为改动前基线):
  - path 字段(electron/llm/AudioCliDetection.ts L58): path: string | null 注释「精确配置路径(可用时); 无配置路径为 null」; 现有 5 个 finding 产出点全部携带非空 path(L168 command-not-found -> nova.audio.cli.command / L184 ffmpeg-not-found -> nova.audio.cli.wavRequired / L200+L210 placeholder-unset -> nova.audio.cli.language 与 nova.audio.cli.prompt / L225 candidates-detected -> nova.audio.cli.command);
  - 渲染环现状(Settings.vue): 活动面板环 L525-528(cliPanelFindings, inc-359 后) + 历史展开环 L557-560(row.diagnostic.findings)—— 均为 message 着色行 + fixHint 次要色行, 无 path 呈现;
  - 视图镜像(AudioCliFindingView, useAudioCliSettings.ts L29-36): path 字段已在渲染端镜像 —— 无 composable 逻辑改动, 纯模板 + i18n;
  - 字体方言: Settings.vue 无 monospace/font-family 先例 —— 不引入新字体族;
  - i18n-key-audit 守卫: import 语言包真实结构 + 扫描源码字面量 key —— 新增 t('models.cliFindingPath') 自动被审计覆盖;
  - 引用 Settings.vue 的既有测试均为「自 Settings.vue 抽出」composable 注释, 无模板结构断言。
- 外部证据(api.github.com contents 接口 ref=master 活体抓取, 2026-12-14): kubernetes/apimachinery pkg/util/validation/field/errors.go(归档 .tmp-build-logs/k8s-field-errors.go 20134 bytes): type Error struct { Field string; ... } —— 字段路径是错误身份, Error() 渲染携带字段路径前缀, ErrorBody 显式「returns the error message without the field name」。
- 调研笔记: .tmp-build-logs/inc360-research-notes.md。

## 三 行业交叉参照

- kubectl / k8s apimachinery field.Error: 校验错误一律点名点分字段路径(spec.replicas 式), Error() 携带字段路径前缀 —— 「诊断点名配置路径」的行业标准; 本面 path 行同构(配置键 = 字段路径等价, 用户按路径直达配置)。
- Nielsen 启发式 #9「帮助用户识别、诊断和从错误中恢复」(HCI 经典, 广为人知): message(识别) -> path(定位) -> fixHint(恢复) 三段结构循此。
- VS Code 设置诊断: unknown configuration setting 类问题点名 settings key —— 产品级配置键命名先例(产品知识引用如实声明)。
- Windows 事件查看器详细信息窗格: 字段名 + 值呈现 —— 桌面诊断字段命名先例(广为人知概念声明)。
- SonarQube 问题详情页: 文件 + 行号定位问题 —— 「定位」纪律同向(闭源, 知识声明)。
- openclaw health-contract「精确配置路径」字段: 循本仓 inc-349 研究文档引用, openclaw 仓库侧未活体复核, 如实声明。

## 四 设计与实现

1. 作用面: 活动面板环(cliPanelFindings) + 历史展开环(row.diagnostic.findings)两处 findings 渲染环同开 —— inc-357「展开面与活动面板同口径」纪律, 不造第三方言; 差分行(formatHistoryFindings message 串接)不呈现 path(摘要串非结构化面, 保持可读)。
2. 呈现位置: message -> path -> fixHint 三段(Nielsen #9: 识别 -> 定位 -> 恢复)。
3. 条件渲染: v-if="finding.path"(形状可 null; 现有 5 产出点全非空, 但 null 安全契约保留, 未来无路径检查项不渲染空行)。
4. 呈现方言: 次要色(--el-text-color-secondary, 与 fixHint 同族) + i18n 标签前缀(配置路径/Config path) + 原串键 —— 显示名映射属「诊断结果面板中文化映射面」backlog; 原串是稳定身份键, 与 inc-359 checkId 过滤面原串呈现同口径。
5. 无 monospace 无字体族改动: Settings.vue 无 font-family 先例, 新字体族属新视觉方言, 键串可读性足够; 无动画无过渡(条件渲染直进直出, 呈现是静默工具面)。
6. 无 composable 逻辑改动: path 已在 AudioCliFindingView 镜像(inc-349); 纯模板 + i18n 一面一键(models.cliFindingPath)。
7. UI 与导出同口径: 导出信封 entries 含完整 finding(含 path, inc-354/358 落盘)—— 本面后 UI 呈现与导出内容一致(所见即所导), 排障附证不再依赖 fixHint 文案解析。
8. 无 IPC / 无通道 / 无金丝雀变更(312 不变): BUILTIN_TOOLS 42 不变。

## 五 偏离与如实声明

- 无新增单测例: 呈现改动; 本仓纪律 Settings.vue 无组件级测试, 不为单面破例引入; i18n-key-audit 自动扫描覆盖新键存在性与对称性(本轮定向 82 例含此审计), 全量回归为测试门禁 —— 测试故事如实声明。
- 无 monospace 字体族: Settings.vue 无 font-family 先例, 引入新字体族属新视觉方言; 键串(nova.audio.cli.command 式)可读性足够。
- 差分行不呈现 path: formatHistoryFindings 为 message 串接摘要串, 附加字段损害可读性; 结构化面(活动面板/历史展开)才呈现。
- 原串键无显示名: 「诊断结果面板中文化映射面」backlog 挂账; 原串是稳定身份键(inc-359 checkId 同口径), 不发明文案。
- category 不在本面: inc-357 展开面预留的是 path/category 两字段, 本 backlog 条目仅 path; category 显示名依赖中文化映射面, 另挂。
- Nielsen #9 / VS Code / SonarQube / Windows 事件查看器为知识或概念引用(未逐条访问一手来源); k8s field.Error 为活体抓取归档 —— 均如实声明。
- v-if 分支为 null 安全契约预留: 现有 5 产出点全非空, 分支非现状呈现差异, 是未来无路径检查项的防御。

## 六 测试

- 无新增单测例(呈现改动, 五节如实声明; i18n-key-audit 自动覆盖新键)。
- 定向 6 文件 82 例全绿(含 i18n-key-audit 新键审计, i18n, use-audio-cli-settings, 诊断历史 handler/export handler/diff 回归)。
- 全量 Vitest 7968 passed, 0 failed, 36 skipped, 565 文件, 时长 607.30s。

## 七 Backlog 增量

- 诊断结果面板中文化映射面: checkId/message/path 显示名映射(本面原串呈现为临时口径)。
- category 显示面: inc-357 预留字段兑现(显示名依赖中文化映射面)。
- 过滤配置会话持久化面; 过滤面历史应用评估。
- finding CI 白名单面(openclaw CI allowlist 等价); docsUrl 字段面; warning 级检查面; severity 启动行为面(需产品决策); 启动诊断时间戳显示面。
- 导出信封 version 字段面(联动导入面); 诊断历史导入面; 导出路径记忆面。