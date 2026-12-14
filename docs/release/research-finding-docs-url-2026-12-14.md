# 调研报告: docsUrl 字段面 —— AudioCliFinding 可选文档链接(inc-368)

## 一 问题与动机

音频 CLI 诊断 finding 携带 checkId/severity/message/path/fixHint/category, 但用户无法从 finding 直达详细排障文档 —— fixHint 文本是单一信息源, 复杂问题(args 格式纪律 / 占位符语义 / ffmpeg 归一化原理)文本承载有限。openclaw HealthFinding 契约含可选 docsUrl 字段, doctor-browser 命令的 finding 携 docsUrl 指向官方排障文档 —— 诊断面从「问题陈述」升级为「问题陈述 + 权威入口」, 降低用户排障成本。本面融合该契约, 并以 docs-as-code 适配为仓库内版本化调研报告。

checkId 身份键面已闭环(inc-359 过滤 / inc-361 本地化 / inc-366 确认管理)—— docsUrl 作为可选附加字段不触碰任何既有轴, 旧历史条目无字段即不渲染, 前向兼容零结构变更。

## 二 取证

- 外部证据(GitHub 代码搜索 + contents 接口, 2026-12-14, 令牌认证):
  - openclaw/openclaw src/flows/health-checks.ts(sha=9c6d70a, 归档 .tmp-build-logs/openclaw-health-checks-contract-inc368.ts 3231 bytes): HealthFinding 契约 L35 `readonly docsUrl?: string` 为可选字段(位于 category? 与 fixHint? 之间)—— 契约形状直接支持本面;
  - openclaw/openclaw src/commands/doctor-browser.ts(sha=51d55af, 归档 .tmp-build-logs/openclaw-doctor-browser-inc368.ts 2148 bytes) L36: `docsUrl: "https://docs.openclaw.ai/tools/browser/troubleshooting"` —— finding 携 docsUrl 指向排障文档为既有实例;
  - 代码搜索 repo:openclaw/openclaw docsUrl 145 命中; documentationUrl+finding 0 命中; docUrl+audit 1 命中 —— docsUrl 是 openclaw finding 文档字段既定命名。
- 本地证据(行号为改动前基线):
  - main.ts L971-975: setWindowOpenHandler -> shell.openExternal + deny, target=_blank/window.open 全局经系统浏览器 —— 文档链接无需新 IPC 通道;
  - target=_blank 惯例: Search.vue L46/L59 `<a :href="..." target="_blank" rel="noopener noreferrer">`; src/utils/sanitize.ts 确立「链接统一 target=_blank + rel=noopener noreferrer 交系统浏览器」;
  - AudioCliDetection.ts: AudioCliFinding 接口(L55-67)无 docsUrl; 9 产出点 fixHint 行文本各唯一(锚点可靠);
  - audio-cli-detection.test.ts: 无整 finding toEqual 断言(仅空数组断言)—— 加可选字段安全;
  - useAudioCliSettings.ts L185-186: IPC 数据 res.data 原样赋值 —— 视图镜像加字段即原样贯穿, 无需逐字段拷贝;
  - formatHistoryFindings(L476)返回 string —— delta 行文本摘要无链接位(纪律保持)。

## 三 行业交叉参照

- openclaw HealthFinding.docsUrl: 可选字段 + finding 产出点实例 —— 契约形状与发射纪律均直接同构, 本面为契约等价融合。
- openclaw doctor-browser: docsUrl 指外部文档站 docs.openclaw.ai —— 权威入口纪律; 本仓无文档站, 采 docs-as-code(仓库内版本化调研报告 GitHub blob URL, 随代码版本化避免链接漂移)。
- k8s Event / SonarQube 诊断自描述先例(inc-355/358 纪律): 可选字段自描述, 旧消费方(历史导出信封原串)无字段不崩 —— 前向兼容既定路径。
- 学术侧无直接对应: finding 级文档链接属工程实践(如实声明)。

## 四 设计与实现

1. 契约: AudioCliFinding 加可选 docsUrl(openclaw HealthFinding.docsUrl 契约等价); AudioCliFindingView 同步镜像(渲染端不 import electron 类型纪律)。
2. 映射: AUDIO_CLI_DOCS_BASE_URL(仓库 blob URL 基址)+ AUDIO_CLI_CHECK_DOCS_URLS(7 checkId -> 5 篇调研文档)+ audioCliDocsUrl 查询函数; 未映射 checkId -> undefined(前向兼容)。
3. 发射: 9 产出点各在 fixHint 行后发射 docsUrl(checkId -> 文档映射); 检测只报告不改配置纪律不变(docsUrl 为只读跳转链接)。
4. 渲染: 活动面板 ack 行加文档链接(v-if finding.docsUrl, flex 行加 align-items/gap 对齐); 历史展开 fixHint 行后加同款链接行; 均 target=_blank + rel=noopener noreferrer 交系统浏览器(setWindowOpenHandler 既有先例, 无新 IPC)。
5. delta 行保持 string 摘要无链接(inc-362 可读性优先纪律); 导出信封原串自描述(新条目含字段旧条目不含)。
6. i18n: models.cliFindingDocs(文档/Docs)一键 zh/en 对称; 无裸双花括号(单花括号插值纪律)。
7. 无新 IPC 通道(312 不变); BUILTIN_TOOLS 42 不变; 无新配置键(谓词不动)。
## 五 偏离与如实声明

- openclaw docsUrl 指外部文档站; 本仓无独立文档站 -> docs-as-code 指仓库内版本化调研报告(GitHub blob URL), 随代码版本化避免链接漂移(文档站结构不受本仓控制); repo URL 硬编码声明(单 remote, master 分支)。
- docsUrl 可选: 旧历史条目无该字段(v-if 前向兼容); 导出信封原串(新条目含字段旧条目不含, 自描述); delta 行(formatHistoryFindings string)无链接。
- 映射覆盖 7 checkId; 未来新 checkId 无映射 -> undefined -> 不渲染链接(前向兼容)。
- 文档链接只读跳转, 不改「检测只报告不改配置」纪律(docsUrl 不触发任何配置写路径)。
- Settings.vue 无组件级测试: 本仓纪律不为单面破例; composable 层 2 新例覆盖贯穿与前向兼容。

## 六 测试

- audio-cli-detection.test.ts: 新 describe 2 例(args-empty-element fixture 携 docsUrl 断言 URL / placeholder-unset fixture 携 docsUrl 断言 URL)。
- use-audio-cli-settings.test.ts: 新 describe 2 例(docsUrl 原样贯穿面板 findings / 旧条目无 docsUrl 为 undefined)。
- i18n parity 与 i18n-key-audit 自动覆盖新键对称性与存在性(无裸双花括号)。
- 定向 6 文件 193 例全绿。
- vue-tsc --noEmit 通过; eslint 改动 7 文件通过。
- 全量 Vitest 8038 passed, 0 failed, 36 skipped, 565 文件, 时长 608.79s。

## 七 Backlog 增量

- docsUrl 字段面兑现(本面)。本轮不做(backlog 如实挂账): severity 启动行为面(需产品决策); 启动诊断时间戳显示面; 过滤面历史应用评估; 导出信封 version 字段面(联动导入面); 诊断历史导入面; 导出路径记忆面; 安全模式请求取消面; RecoveryBanner i18n 化面; 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面。