# 调研报告: warning 级检查面 —— args 无效格式 + 配置值未使用(inc-365)

## 一 问题与动机

现有 5 产出点 severity 与 category 完全相关: error <-> fix-now(command-not-found / ffmpeg-not-found), info <-> recommended(placeholder-unset x2 / candidates-detected)。warning 级恒 0(类型注释「预留」)—— category「独立于 severity 供过滤」的设计承诺没有兑现场景, 过滤面家族的第三维在数据层面形同虚设。

静默失效是真实用户痛点: args 非法 JSON 时 getAudioCliEntry 返回 null, CLI 回退静默不执行(诚实降级但用户不可知); language/prompt 配置了但 args 未引用占位符时配置值静默不生效。doctor 的职责就是点名这些「配置了但不工作」的事实。

inc-364 过滤持久化面已就绪(severity 三布尔含 warning 键 + 过滤态跨会话), 本面产出 warning finding 后, 过滤/计数/呈现全链路首次有真实 warning 数据 —— 过滤面家族的完整闭环。

## 二 取证

- 本地证据(行号为改动前基线):
  - AudioCliDetection.ts: 5 产出点精确文本 + severity 类型注释「warning = 预留」+ AudioCliFinding 契约(checkId/severity/message/path/fixHint/category);
  - audioCliSettings.ts getAudioCliEntry: 内联解析(JSON.parse + 数组 + 非空 + 全字符串) —— 抽 parseAudioCliArgs 单一真源供诊断面复用, 行为不变;
  - audio-cli-detection.test.ts: audioCliSettings 全模块 vi.mock(Map 替身) —— 新导出必须同步进 mock; 既有 8 fixture 逐一审计: 无非法 args、无「配置值已设但未引用」场景, 新检查不误触(inc-350 toHaveLength(0) fixture 的 args 引用 {{Language}}, config-value-unused 不触发);
  - Settings.vue: severity 渲染仅 error->danger 与 regular 两档 —— warning 视觉缺失, 呈现面补齐。
- 外部证据(GitHub 代码搜索 + contents 接口, 2026-12-14, 令牌认证):
  - openclaw/openclaw 代码搜索 "severity: warning" 6 文件命中; 抓取 src/flows/doctor-model-reference-check.ts(sha=44ef0d5, 归档 .tmp-build-logs/openclaw-doctor-model-reference-check-inc365.ts 5096 bytes): 未知 provider -> warning(配置了但可疑 = warning 而非 error); legacy reference 迁移检测(resolveKnownModelRefMigrationTarget + doctor --fix, info 级); 目录警告 status unavailable -> info, 其余 -> warning;
  - ConfigStore.ts L380 importAll 注释「未知键保留(允许新版本向前兼容)」—— 未知键检查与平台自身前向兼容纪律冲突, 放弃(见五)。

## 三 行业交叉参照

- openclaw doctor-model-reference-check: 「配置了但可疑 = warning」定级直接支持本方 args-invalid -> warning; 其迁移面(doctor --fix 显式 opt-in)本方不入范围 —— 本仓 doctor 纪律「检测只报告不自动修改配置」严格于 openclaw。
- ConfigStore 前向兼容纪律: 未知键保留是新版本兼容设计 —— 未知键检查会让新版配置被旧版标记为噪音, 放弃该半, 取「无效格式」半(偏离声明)。
- SonarQube: warning = 可能有问题值得审查(error = 需立即处理); npm deprecated: 功能仍在但应迁移的警告级信号 —— 与本方 warning 定级同向(知识声明)。
- 学术侧无直接对应: 配置诊断属工程实践非学术议题(如实声明)。
## 四 设计与实现

1. 检查一 audio-cli/args-invalid-format(warning + fix-now): args 已配置(非空串)但非合法 JSON 字符串数组 -> 当前按未配置处理, CLI 回退静默不执行。fix-now 理由: 显式配置的模板被静默禁用 = 操作者意图失效; warning 而非 error 理由: 系统诚实降级不硬失败(定级循 openclaw 「配置了但可疑 = warning」语义)。
2. 检查二 audio-cli/config-value-unused(warning + recommended, 双变体 language/prompt 循 placeholder-unset 先例): language/prompt 已配置但 args 未引用对应占位符 -> 配置值静默不传给 CLI。placeholder-unset 的镜像(彼为引用但未配置, 此为配置但未引用)—— 配置<->模板一致性双向闭环; recommended 理由: 转写功能存活仅提示词面未生效。
3. 单一真源: parseAudioCliArgs 抽取(getAudioCliEntry 与 getAudioCliArgsDiagnostic 共用同一有效性判定, getAudioCliEntry 行为不变 —— audio-cli-settings.test.ts 全分支守护) + getAudioCliArgsDiagnostic 原语(present/valid, ConfigStore 抛错防御回退)。
4. category-severity 解耦兑现: error<->fix-now(2 既有) + warning<->fix-now(1 新) + warning<->recommended(2 新) + info<->recommended(3 既有) —— 两轴不再完全相关, category 独立维度信息增益兑现。
5. severity 呈现面: Settings.vue findingSeverityColor 三档(error=danger / warning=warning / info 及其他=regular), 活动面板与历史行展开两渲染环共用; warning 复选框与分面计数 inc-359 已有, 全链路无需 UI 结构变更。
6. i18n 映射面: 两新 checkId 入 formatFindingMessage/formatFindingFixHint switch; config-value-unused 以 path 区分双变体循 findingPlaceholderToken 先例; 4 新键 zh/en 对称(cliDiagMsgArgsInvalidFormat / cliDiagHintArgsInvalidFormat / cliDiagMsgConfigValueUnused / cliDiagHintConfigValueUnused); 未知 checkId 原串回退纪律不变(前向兼容)。
7. 无新 IPC 通道(CONFIG 与诊断通道既有, 312 不变); BUILTIN_TOOLS 42 不变; 无新 ConfigStore 键(inc-353 谓词不动)。

## 五 偏离与如实声明

- 未知键检查放弃: ConfigStore importAll 明确「未知键保留(允许新版本向前兼容)」—— 标记未知键与平台自身前向兼容纪律冲突(新版配置被旧版标记为噪音)。backlog「废弃键」半放弃, 取「无效格式」半, 如实声明。
- 无真实废弃键: git 史 nova.audio.cli.* 键从未改名(inc-344 command/args/wavRequired + inc-350 language/prompt)—— 无废弃键可检, 如实声明。
- 不做自动迁移: openclaw doctor --fix 有 legacy reference 迁移面; 本仓 doctor 纪律「检测只报告不自动修改配置」严格 —— 迁移面不入范围, 偏离声明。
- 测试 fixture 修正披露: args 三测试初版用 whisper-cli found 路由, 但 args 无效时 entry null -> commandFound false -> candidates-detected 连带触发 —— 改空路由隔离被测检查面(既有「未配置」场景的 candidates 行为不变)。
- Settings.vue 无组件级测试: 本仓纪律不为单面破例; composable 层 3 新例覆盖两新 checkId 的 message/fixHint 映射(静态键与具名插值两形态)。
- 首次全量跑 4 例负载相关 flaky(openclaw-gateway-http-adversarial B4/B5/B7/E1 期望 403 得 500, 网关权限面与本变更面无交集): 该文件单跑 33/33 绿 + 全量重跑全绿(8016 passed) —— 环境瞬态异常, 如实记录(PermissionManager 权限检查路径瞬态异常进 500 通道)。
- 学术侧无直接对应(配置诊断属工程实践)—— 如实声明。

## 六 测试

- audio-cli-detection.test.ts 新增 7 例(args 非法 JSON / 非数组空数组非字符串元素三变体 / 空白串不视为无效 / language 未使用 / prompt 未使用 / 双变体序 / 健康镜像)+ mock 同步扩展 getAudioCliArgsDiagnostic。
- audio-cli-settings.test.ts 新增 8 例(getAudioCliArgsDiagnostic 全分支: 未配置 / 空白串 / 非法 JSON / 非数组 / 空数组 / 非字符串元素 / 合法数组 / ConfigStore 抛错防御)。
- use-audio-cli-settings.test.ts 新增 3 例(args-invalid-format 静态键无 named / config-value-unused language 变体 token+path 具名插值 / prompt 变体 token 推导循 path)。
- i18n parity 与 i18n-key-audit 自动覆盖 4 新键对称性与存在性(具名插值 token/path 无裸双花括号)。
- 定向 7 文件 214 例全绿(含 getAudioCliEntry 重构影响面 audio-cli-transcription + llm-reply-generator)。
- vue-tsc --noEmit 通过; eslint 改动 9 文件通过。
- 全量 Vitest 8016 passed, 0 failed, 36 skipped, 565 文件, 时长 602.95s。

## 七 Backlog 增量

- warning 级检查面兑现(本面)。新增: args 空元素检查面(空串/纯空白 argv 元素原样传入 CLI 的点名); finding CI 白名单面(openclaw CI allowlist 等价); docsUrl 字段面; severity 启动行为面(需产品决策); 启动诊断时间戳显示面。
- 过滤面历史应用评估; 导出信封 version 字段面(联动导入面); 诊断历史导入面; 导出路径记忆面; 安全模式请求取消面; RecoveryBanner i18n 化面(其他英文硬编码文案簇的中文化迁移); 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面。