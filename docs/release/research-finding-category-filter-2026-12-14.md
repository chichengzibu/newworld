# 调研报告: category 过滤面 —— 操作者优先级过滤轴(inc-363)

## 一 问题与动机

inc-359 过滤面落地 severity 复选框(带分面计数) + checkId 下拉(全部/去重); inc-362 兑现 category 显示面(操作者优先级前缀标签)。category 在类型注释中定位为「独立于 severity, 供过滤」(AudioCliDetection.ts L47), 但过滤轴缺失 —— 本迭代补齐过滤面家族第三维。「只看需立即动作的」是操作者最高频的过滤意图(错误修完后剩建议项时一键降噪); 过滤面与显示面同轴闭合, category 字段从「呈现闭环」走到「策略闭环」。

现状 5 产出点 category 与 severity 完全相关(inc-362 已声明), category 过滤现阶段与 severity 过滤结果趋同 —— 如实声明; 前向价值在 warning 级检查面(backlog)落地后(error 可能 recommended / info 可能 fix-now)与历史条目混合场景。

## 二 取证

- 本地证据(行号为改动前基线):
  - 过滤实现(useAudioCliSettings.ts L199-234, inc-359): cliFindingSeverityShown(skip 语义三布尔) + cliFindingCheckIdFilter(单选 only, '' = 全部) + cliFindingSeverityCounts(未过滤口径分面计数) + cliFindingCheckIdOptions(出现顺序去重) + cliPanelFindings(AND 语义);
  - category 类型(electron/llm/AudioCliDetection.ts L47-48): 'fix-now' | 'recommended' | 'historical'(historical 预留), 注释「独立于 severity, 供过滤」—— 过滤轴是设计预留;
  - 过滤作用域纪律(inc-359): 仅作用活动面板; 历史行展开呈现全量; 导出信封原串。
- 外部证据(GitHub 代码搜索 + contents 接口, 2026-12-14, 令牌认证):
  - openclaw/openclaw 代码搜索 "fix-now" 49 文件命中: 类型契约 src/flows/health-checks.ts L34(readonly category?: fix-now/recommended/historical, 归档 .tmp-build-logs/openclaw-health-checks-inc363.ts sha=9c6d70a) + 产出端设置(doctor-browser.ts L32 / doctor-ui.ts L100 等, 归档 openclaw-doctor-browser-inc363.ts / openclaw-doctor-ui-inc363.ts);
  - openclaw 显式过滤键是 checkId: health-contract L15(--only 例) + L40(checkId = Stable id for skip/only filters and CI allowlists, inc-362 重抓归档);
  - 抓取范围内未见 category 过滤/显示消费端 UI —— openclaw 核心 CLI-first, category 契约定位为操作者优先级供下游过滤与策略; category 过滤轴是本方沿该定位的扩展, 非 openclaw 既有 UI 复刻(如实声明)。

## 三 行业交叉参照

- openclaw health-contract(活体, inc-362 重抓 + 本轮代码搜索): checkId 是显式 skip/only 过滤键与 CI 白名单键; category 是操作者优先级独立维度 —— 本面把 category 从「呈现维度」升级为「过滤维度」, 与 checkId 过滤轴正交。
- SonarQube 问题列表: severity 下拉过滤(产品级过滤轴先例, 闭源知识声明) —— 过滤轴与呈现轴同键纪律同向。
- GitHub code scanning alerts: severity 过滤(知识声明)。
- inc-359 本仓判例: 选项出现顺序去重(新检查项自动入选项无需静态注册表) + 过滤状态跨重跑保持 + 过滤空态诚实不伪报健康 —— category 下拉全数循同。
## 四 设计与实现

1. 过滤状态(composable): cliFindingCategoryFilter ref('') —— 单选 only 过滤, '' = 全部, 循 cliFindingCheckIdFilter 同构; cliFindingCategoryOptions computed —— 当次 findings 出现顺序去重(新优先级档自动入选项, historical 档产出面落地即自动出现)。
2. AND 语义扩展: cliPanelFindings = severity 显示 AND checkId 匹配或全部 AND category 匹配或全部 —— 过滤组合语义单一(不引入 OR 歧义)。
3. 呈现方言: 过滤行 category 下拉(el-select, 选项显示名循 inc-362 formatFindingCategory 本地化映射, 未知值原串回退) —— 过滤面与呈现面显示名一致; 全部选项新键 cliFindingCategoryFilterAll(全部类别/All categories), checkId 的「全部检查」不复用(类别与检查是不同过滤轴, 文案如实)。
4. 形态差异有意声明: severity 是多选复选框(严格序级独立开关), category 是单选下拉(操作优先级一次看一档) —— 交互形态跟随语义, 非随意。
5. 作用域纪律(inc-359 延续): 仅作用活动面板; 历史行展开呈现全量 findings; 导出信封原串不动; 过滤状态跨诊断重跑保持(无隐藏自动重置)。
6. 无主进程改动; 无 IPC / 无通道 / 无金丝雀变更(312 不变); BUILTIN_TOOLS 42 不变。

## 五 偏离与如实声明

- 现阶段与 severity 过滤趋同: 5 产出点 category 与 severity 完全相关, category 过滤当前不产生独立信息增益 —— 如实声明; 兑现依据是类型注释「供过滤」设计预留 + warning 级检查面前向兼容 + 过滤面家族闭合。
- category 过滤非 openclaw 既有 UI: openclaw 显式过滤键是 checkId(--only/--skip), category 消费端 UI 在抓取范围内未见 —— 本面是沿 openclaw「操作者优先级」契约定位的扩展设计, 如实声明。
- historical 档无选项现状: 选项按当次 findings 去重, historical 无产出点故当前不出现 —— 出现顺序去重纪律的自然结果(非静态注册表), 产出面落地即自动出现。
- 过滤配置不持久化: 跨会话持久化是独立 backlog 面(过滤配置会话持久化面), 本面循 inc-359 判例保持会话内状态。
- Settings.vue 无组件级测试: 本仓纪律不为单面破例; composable 层 6 新例覆盖过滤全分支(默认/单选/AND 组合/未来档/跨重跑/无诊断)。
- SonarQube / GitHub code scanning 为知识或产品引用(未逐条访问一手来源); openclaw 为活体抓取归档(本轮代码搜索 + contents 接口) —— 均如实声明。
## 六 测试

- 新增单测 6 例: use-audio-cli-settings.test.ts 新 describe [inc-363](默认全量 + 选项出现顺序去重 / 单选 only 与空串回全量 / AND 组合语义 / 未来优先级档自动入选项且原串回退 / 过滤状态跨重跑保持 / 无激活诊断选项空)。
- i18n parity 与空值审计自动覆盖新键 cliFindingCategoryFilterAll 存在性与对称性(无插值 token); i18n-key-audit 自动扫描覆盖 Settings.vue 新 t() 键。
- 定向 4 文件 109 例全绿(use-audio-cli-settings + i18n + i18n-key-audit + audio-cli-detection 前缀契约守护)。
- vue-tsc --noEmit 通过; eslint 改动 5 文件通过。
- 全量 Vitest 7990 passed, 0 failed, 36 skipped, 565 文件, 时长 607.97s。

## 七 Backlog 增量

- 过滤配置会话持久化面(severity + checkId + category 三轴一并); 过滤面历史应用评估。
- warning 级检查面(旧配置格式/废弃键检查, category 独立维度信息增益的真正兑现点); finding CI 白名单面(openclaw CI allowlist 等价); docsUrl 字段面; severity 启动行为面(需产品决策); 启动诊断时间戳显示面。
- 导出信封 version 字段面(联动导入面); 诊断历史导入面; 导出路径记忆面。
- RecoveryBanner i18n 化面(其他英文硬编码文案簇的中文化迁移)。