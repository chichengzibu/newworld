# 调研报告: category 显示面 —— 操作者优先级显示名映射(inc-362)

## 一 问题与动机

AudioCliFinding.category(openclaw category 等价: 操作者优先级, 独立于 severity, 供过滤; historical = 预留)自 inc-349 落地起从未在 UI 呈现。inc-357 报告预留 path/category 两字段, inc-360 兑现 path, inc-361 报告五挂账「category 显示面(inc-357 预留字段兑现, 显示名映射循本面 checkId -> i18n 同构)」—— 本迭代兑现。

现状 5 产出点 category 与 severity 完全相关(error 全 fix-now, info 全 recommended), 看似冗余; 但 openclaw 契约明确 category 是独立维度, 且 warning 级检查面(backlog: 旧配置格式/废弃键检查)一旦落地将打破相关性 —— 显示面兑现是前向兼容必需, 非冗余装饰。

对标结论: openclaw health-contract category 纪律(活体复核, 见二) —— 操作者优先级独立于 severity, 产出检查处设置, historical = 留存证据描述; SonarQube 问题 type(bug/vulnerability/code smell)与 severity 正交双呈现同向。

## 二 取证

- 本地证据(行号为改动前基线):
  - 类型面(electron/llm/AudioCliDetection.ts L47-48): AudioCliFindingCategory = 'fix-now' | 'recommended' | 'historical'(historical 预留), 注释「操作者优先级(openclaw category 等价: 独立于 severity, 供过滤; historical = 预留)」;
  - 产出点(L170/186/202/212/228): command-not-found 与 ffmpeg-not-found 均 fix-now; placeholder-unset 双变体与 candidates-detected 均 recommended —— 当前与 severity 完全相关;
  - 消费面: 渲染端零消费(Settings.vue 无 category 引用); AudioCliFindingView(useAudioCliSettings.ts L36)已镜像 category 字段 —— 渲染端无主进程改动即可兑现;
  - 导出信封(inc-358)含 category 原串(机器可读), 本面不动。
- 外部证据(api.github.com contents 接口活体抓取, 2026-12-14): openclaw/openclaw docs/cli/doctor/health-contract.md(sha=057303250e92e7f6dd55a9cd1b671d4731851017, 重抓归档 .tmp-build-logs/openclaw-health-contract-inc362-refetch.md)—— category 段与 inc-348 归档逐字一致, 纪律稳定: category = optional fix-now/recommended/historical operator priority independent of severity; Set category at the producing check, do not classify free-form message text; historical findings describe retained evidence not current readiness。
- 调研笔记: .tmp-build-logs/inc362-research-notes.md。

## 三 行业交叉参照

- openclaw health-contract(活体复核, 本轮抓取): category 是操作者优先级独立维度, 产出检查处设置不对自由文本分类, historical = 留存证据非当前就绪 —— 显示名语义依据(立即修复/建议修复/历史参考)。
- SonarQube 问题详情页: type(bug/vulnerability/code smell/coverage)与 severity 正交双维度呈现 —— 操作类型与严重度分离呈现的产品先例(闭源知识声明)。
- npm audit / GitHub code scanning: 仅 severity 单维度 —— 反例参照: 单维度在检查项增多后无法表达「需立即动作 vs 建议动作」, 本面 category 维度是演进方向(知识声明)。
- inc-349 本仓调研文档: openclaw 六字段同构盘点(category 为六项之一), 本面是字段消费闭环的最后一环(docsUrl 仍挂账)。
- Nielsen 启发式 #9(HCI 经典, 广为人知): 操作优先级前缀帮助用户决定处理顺序 —— 识别之后立即回答「先修哪个」。
## 四 设计与实现

1. 映射函数(composable, formatFindingFixHint 后插入): formatFindingCategory(category) —— switch 三档(fix-now/recommended/historical)映射 i18n 键, 未知 category 原串回退(未来优先级档前向兼容, 循 inc-361 未知 checkId 同口径)。
2. i18n 三键 x 2 locale(cliDiagHintCandidates 键后): cliFindingCategoryFixNow(立即修复/Fix now) / cliFindingCategoryRecommended(建议修复/Recommended) / cliFindingCategoryHistorical(历史参考/Historical); en 循既有 title case 惯例(Error/Warning/Info 同族)。
3. 呈现位置: 两渲染环(活动面板环 cliActiveDiagnostic + 历史展开环 row.diagnostic)消息行前缀次要色方括号标签([立即修复] message 式)—— 操作优先级是消息第一属性, 前缀最贴合扫描动线; inc-357「展开面与活动面板同口径」纪律延续。
4. 色彩方言: 次要色(--el-text-color-secondary)静默呈现 —— severity 已承担色彩强调(error 红), category 不引入第三色彩维度(quiet utilitarian 面纪律, 与 inc-360 path/fixHint 次要色同族)。
5. 差分行不携带: formatHistoryFindings 摘要串保持 message 串接(inc-360 path 同判例: 摘要面可读性优先, 结构化面才呈现)。
6. 导出面原串不动: category 在导出信封本就是原串身份键(机器可读优先, inc-358 口径)。
7. 过滤面不扩: category 过滤是独立面(显示面范围克制, 挂账)。
8. 无主进程改动; 无 IPC / 无通道 / 无金丝雀变更(312 不变); BUILTIN_TOOLS 42 不变。

## 五 偏离与如实声明

- category 当前与 severity 完全相关: 5 产出点中 error 全 fix-now / info 全 recommended, 前缀标签现阶段不产生新信息 —— 如实声明; 兑现依据是 openclaw 独立维度契约 + warning 级检查面前向兼容 + inc-357 预留字段闭环, 非现状信息增益。
- historical 档无产出点: 类型预留档(historical = 留存证据描述, 非当前就绪), 映射先行, 产出面未来落地即插即用。
- 差分行不携带 category: 摘要串可读性优先(inc-360 path 同判例); 结构化面(活动面板/历史展开)才呈现。
- 方括号标签为呈现方言选择: 未引入 el-tag 组件(重组件与静默工具面气质不合); 次要色文本前缀与既有 path/fixHint 次要色同族。
- Settings.vue 无组件级测试: 本仓纪律不为单面破例; composable 层 4 新例覆盖映射全分支(三档 + 未知回退)。
- SonarQube / npm audit / Nielsen 为知识或概念引用(未逐条访问一手来源); openclaw health-contract 为本轮活体抓取归档 —— 均如实声明。
- 无动画无过渡: 标签随 findings 渲染直进直出(条件渲染面本就无动画, inc-360 同判例)。
## 六 测试

- 新增单测 4 例: use-audio-cli-settings.test.ts 新 describe [inc-362](spy t 记录调用模式, 覆盖三档映射 + 未知 category 原串回退且零 t 调用)。
- i18n parity 与空值审计自动覆盖新三键存在性与对称性(无插值 token, 不入 sampleWithTokens); i18n-key-audit 自动扫描覆盖 composable 新 t() 键。
- 定向 4 文件 103 例全绿(use-audio-cli-settings + i18n + i18n-key-audit + audio-cli-detection 前缀契约守护)。
- vue-tsc --noEmit 通过; eslint 改动 5 文件通过。
- 全量 Vitest 7984 passed, 0 failed, 36 skipped, 565 文件, 时长 604.73s。

## 七 Backlog 增量

- category 过滤面(过滤面家族第三维: severity 复选框 + checkId 下拉 + category; 独立于显示面)。
- 过滤配置会话持久化面; 过滤面历史应用评估。
- finding CI 白名单面(openclaw CI allowlist 等价); docsUrl 字段面; warning 级检查面(旧配置格式/废弃键检查, category 独立维度信息增益的真正兑现点); severity 启动行为面(需产品决策); 启动诊断时间戳显示面。
- 导出信封 version 字段面(联动导入面); 诊断历史导入面; 导出路径记忆面。
- RecoveryBanner i18n 化面(其他英文硬编码文案簇的中文化迁移)。