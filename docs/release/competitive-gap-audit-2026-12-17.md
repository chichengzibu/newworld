# New World 竞品对标差距审计（2026-12-17）

> 对标对象：**WorkBuddy**（腾讯，商业办公 Agent）、**Codex**（OpenAI，多端 coding agent）、**Claude**（Anthropic 系：Claude Code / Claude Desktop / MCP / Agent Skills 生态）、**Hermes Agent**（NousResearch，自学习闭环）。
> 评估基线：仓库源码与测试现状（inc-411，2026-12-17）+ `docs/release/competitive-readiness-2026-12-03.md`（2026-12-09 权威快照，十维加权 6.73 / 领先组合 9.35）+ README 能力边界表 + `.workbuddy/memory/MEMORY.md`。
> 本报告目的：回答「NW 离 agent 平台集大成者还差什么、先做什么」。不改变任何交付判断——内部 alpha 结论维持，公测门禁以 12-09 版 §8 为准。
> 信息源分级见 §6 诚实声明：仓内证据可查 / 知识库断言可能过时 / 离线不可验证。

## 0. 执行摘要

New World 当前是**工程证据密度高于多数开源竞品、但单维无一领先**的 Windows 本地优先中文桌面 Agent 内部 alpha。它的真实资产是「组合差异」：本地可控执行（AppContainer + Job Object + RBAC 三档审批 + 审计）、中文办公成品交付（真 OOXML + WPS 真机验收）、可见浏览器 + CDP 接管、免公网 IM 入站、轨迹级自学习架构、以及 8500+ 单测 / 217 项 e2e / 8 小时长稳 / NSIS 全链演练构成的可靠性工程。对照四个对标对象，NW 的不足不是「功能清单缺项」，而是四个**结构性短板的叠加**：

1. **旗舰差异化证据断档**——自学习是 NW 对 Hermes 的核心卖点，但受控基准在当前构建不可复现（12-09 版 §2.17.1：历史 8/12 p=0.0078，当前复跑 4/12、3/12、0/12，仅分数级差值五次运行一致为正）。
2. **分发与信任缺失**——未签名、Windows x64 单平台、GitHub 体量 1 star、无公开渠道；四竞品全部具备签名分发 / 多端 / 社区规模中至少两项。
3. **生态面缺失**——无公开技能市场、无插件市场、无用户级生命周期 hooks、不作为 MCP server 暴露自身能力、SDK 薄；Claude 以 MCP + Agent Skills + 插件市场 + Agent SDK 的事实标准占住生态位，WorkBuddy 有技能市场与连接器生态，NW 的 ClawHub 仍是私有 registry。
4. **远程触达与多端缺失**——无移动伴侣 / Web 端，IM 入站依赖用户自行公网暴露；WorkBuddy 远程助理覆盖 6 类 IM，Hermes 有多执行后端 + IM 网关，Codex 有云任务多端连续。

另有一个贯穿性缺口：**真实用户证据为零**。账本 / 观测看板 / 完成时间与接管率口径已齐备，但没有 dogfood 样本——四个竞品的护城河都有真实使用数据背书。

**Top 5 差距**（详单见 §3）：G1 学习闭环可复现性断档（P0）、G2 分发与信任（P0）、G3 生态面三件套：hooks + 公开技能层 + MCP server 暴露（P0）、G4 独立安全审查与攻击面收口（P0）、G5 远程触达与移动伴侣（P1）。

**一个重要的时点观察**：inc-186 → inc-411（12-09 评估之后的 225 个迭代）以 UX 检索（命令面板 v2 / 设置行级检索）、CI 治理、跨平台测试可移植性、依赖热修为主，无能力级变化——与 12-09 版 §11.4「高价值转活队列耗尽」一致。这说明仓内渲染端与工程治理已接近自洽，**下一段增长必须来自外部验收（安全审查 / 真机矩阵 / 真实用户）与生态面（市场 / hooks / 远程），继续堆内部功能边际收益已递减**。

## 1. 四竞品一句话对标表（较 12-09 版更新，新增 Claude 列）

| 对标 | 当前是否整体超过 | 对手最强项 | New World 可守的差异 | 本次新增观察 |
| --- | --- | --- | --- | --- |
| WorkBuddy | 否 | 商业签名分发、Office 模板与成品保真、连接器生态、技能市场、远程助理（微信/企微/钉钉/Slack/Telegram/Discord）、自动化产品化（有效期/工作空间/运行历史） | 本地可控、审批审计透明、MCP 开放性、Windows 本地数据边界、中文办公一体化 | 其「自动化产品化」粒度（运行历史、有效期、工作空间）是 NW 调度页的直接参照 |
| Codex | 否 | 前沿 coding 模型与任务循环成熟度、沙箱/审批工程（Seatbelt/Landlock）、CLI/IDE/App/Cloud 多端连续、插件治理与企业能力 | 不应正面竞争 coding 维度；借其任务循环、沙箱工程与发布工程经验；NW 差异在办公/IM/本地执行组合 | Codex 的「云任务并行 + 每任务隔离容器」是 NW 未来远程执行的形态参照 |
| Claude（Anthropic 系） | 否 | 生态标准制定权（MCP 事实标准、Agent Skills 规范、插件市场、Agent SDK）、模型与安全工程、Claude Code/Desktop/Enterprise 产品矩阵、computer use 研究 | NW 已采纳 Agent Skills 规范（SKILL.md 渐进披露 L1/L2/L3，README 明文）且是完整 MCP client；差异在 Windows 中文办公成品、可见浏览器 + CDP、本地优先数据边界与逐动作审批 | NW 与 Claude 是「规范采纳者 vs 规范制定者」关系：格式已对齐，生态位（市场/hooks/SDK/多端）差距最大 |
| Hermes Agent | 否 | 自学习闭环深度（经验→技能→使用中自改进）、长期用户模型、多执行后端（本地/Docker/SSH/Modal/Daytona/Vercel Sandbox）、IM 网关、社区规模（268k stars，12-05 GitHub API 口径） | 中文 Windows 办公、可见浏览器/CDP、本地成品交付、逐动作审批闸门；NW 学习架构对齐（轨迹捕获/提案带证据/效果统计）但**当前构建证据未闭环** | NW 用户已明确决策不做 Docker 沙箱——执行后端抽象应尊重该决策，以「本地 + 可选远程 Windows 节点」为限 |

注：12-09 版中的 DSH Desktop（Office 模板深度）与 OpenClaw（Gateway/渠道/设备节点）仍是 Office 与 IM 维度的有效参照，本报告在相应维度行内交叉引用，不再单列。

## 2. 维度对比矩阵

判定口径：**领先** / **持平** / **落后** / **显著落后** / **缺失**。NW 现状均附仓内证据；竞品列中无仓内文档佐证的断言标注〔知识库〕。

| # | 维度 | 竞品最强做法（来源） | NW 现状（仓内证据） | 判定 |
| --- | --- | --- | --- | --- |
| 1 | Agent 核心与任务循环 | Codex：前沿模型 + 任务评测 + 多端连续〔知识库〕；Hermes：多执行后端〔仓内 12-09 §4.3〕 | 真 LLM tool loop；run checkpoint 副作用安全恢复（`electron/chat/RunRecoveryCoordinator.ts`，20 例单测 + 真实 Electron E2E）；启动后失败禁回落、部分流输出禁重放、未知副作用禁自动重放；60 项固定任务基准 60/60（`benchmarks/public-beta/v1/tasks.json`）；缺用户级「回退对话到某一步」UX（Claude Code /rewind〔知识库〕） | 落后（循环工程持平，模型/评测/回退 UX 落后） |
| 2 | 工具生态与 MCP | Claude：MCP 发起者 + `claude mcp serve`（自身可作为 MCP server）+ 插件市场 + hooks〔知识库〕 | 38 项内置工具（`docs/release/attack-surface-catalog-2026-12-10.md` 1:1 清单；实测 `electron/agent/tools/` 37 个命名工具 + Bash/文件系）；MCP client 全生命周期：三 transport、roots、受限 sampling、elicitation、progress、资源订阅、重连恢复（`electron/mcp/`，12 文件 56 例）；随包 `electron/mcp/bin/filesystem-server.mjs`；插件 SDK v1（`electron/plugin/PluginSdk.ts`：definePlugin/PluginHost/PluginInstaller）；**缺**：MCP server 暴露、插件市场、用户级 hooks | 落后（client 侧持平偏上，生态侧落后） |
| 3 | 沙箱与审批安全 | Codex：Seatbelt/Landlock 成熟沙箱 + 企业治理〔知识库〕 | Windows AppContainer（文件/网络隔离、MCP 独立 SID、默认断网）+ Job Object 资源硬约束 + RBAC 三档（auto/confirm/deny）+ 审计 jsonl + 失败关闭纪律（`electron/sandbox/`、`electron/permissions/`、`electron/computeruse/`）；提示注入对抗矩阵数十文件（inc-186~194）；**缺**：跨平台等价隔离、MXC、独立 OS 用户、独立攻防审查 | 单平台深度领先 / 整体落后（仅 Windows，审查未做） |
| 4 | 记忆与自学习 | Hermes：经验→技能→使用中自改进、长期用户模型、轨迹研究〔仓内 12-09 §4.3 + 知识库〕 | 6 个记忆工具（memory_read/write/search/graph/timeline/community）；混合检索（中文 bigram 关键词零配置 + 可选向量 RRF，决策集中 `HermesAdapter.recall()`）；MemoryDistiller LLM 提炼；记忆反馈闭环 v1（使用证据→策展调分→召回回流）；用户画像 v1-v3；技能试验 SkillTrialCoordinator；GEPA 式自改进 + 版本回滚；`electron/hermes/` 28 文件 + `electron/learning/` 14 文件；**但** learning-benefit 受控基准当前构建不可复现（12-09 §2.17.1）；ADR-0005 已将自动经验桥接暂缓 | 落后（架构持平，证据与深度落后） |
| 5 | 多 agent 编排 | Hermes：多子代理编排〔仓内 12-09 §4.3〕；Claude Code：Task 子代理 + 独立上下文〔知识库〕 | `parallel_subtasks` 工具 2~5 并发（`electron/agent/tools/ParallelSubtasksTool.ts`）；SubtaskOrchestrator 父子级联 abort；subtask 事件 runId/childRunId 纪律；**缺**：子代理独立上下文/预算/回报协议、父子轨迹合并展示 | 落后 |
| 6 | 浏览器操作与 Computer Use | Codex/OpenClaw：浏览器自动化深度 + 设备节点〔仓内 12-09 §4.5〕；Claude：computer use API 研究〔知识库〕 | 应用内**可见**浏览器面板（WebContentsView 挂载主窗，用户可介入登录/验证码，与 Agent 共会话）+ CDP 接管本机调试实例（`electron/browser/`，BrowserSession/CdpClient 双后端）；STALE_REF 代次校验 + elementFromPoint 遮挡检查 + `fill_from_env` 凭据不进上下文；Computer Use：Win32 SendInput、单显示器前台、逐动作审批、窗口句柄/PID/标题哈希绑定、密码框阻断、安全桌面拒绝（`electron/computeruse/`，86 例）；**缺**：多显示器、后台窗口、通用密码框识别、无人值守 | 浏览器可见性/凭据纪律**领先**；Computer Use 广度**显著落后** |
| 7 | 模型接入与智能路由 | Codex/Claude：绑定自家前沿模型（自带模型优势，不可比）〔知识库〕；Hermes：多后端〔仓内〕 | 8 类 provider + 自定义兼容接口；显式规则路由（成本/上下文/工具/视觉硬门槛）；失败冷却 + 跨 provider 幂等故障转移（最多 2 次）；证据加权 v1 + 探索/利用 v1；原生 Ollama `/api/chat`、回环无 Key；视觉模型独立配置（`electron/llm/`、`electron/models/`） | 持平（本地多 provider 路由略领先；前沿模型获取落后） |
| 8 | 成本与预算管理 | WorkBuddy/DSH 产品化预算与配额〔知识库，未验证〕 | CostTracker 定价口径；预算预测 v1（按模型聚合样本，仅展示）；日预算守卫 v1（**只提醒不阻断**）；单次成本告警（趋势告警第六条规则）；观测看板 JSON/CSV 导出（`electron/insight/`） | 落后（无硬闸门、无团队配额） |
| 9 | Office 成品交付 | WorkBuddy/DSH：模板体系深度（DSH 宣称 16 套模板/192 版式〔仓内 12-09 §4.4〕）、模板市场〔知识库〕 | 真 OOXML 三格式（docx/exceljs/pptxgenjs）；professional/minimal 双模板 + 用户模板目录 + OOXML 母版导入 + 批量套版 v1（≤200 条/批）+ 图片/GIF 媒体 + 分页/行内样式/代码块保真 + 长文档压力验证；WPS 真机打开验收（`wps:6` 门禁）；**缺**：Microsoft Office 真机矩阵、模板数量与市场、复杂版式 | 落后（保真工程持平偏上，模板生态与 MS 矩阵落后） |
| 10 | IM 通道与远程触达 | WorkBuddy：远程助理 6 类 IM〔仓内 12-09 §4.2〕；OpenClaw：20+ 渠道 + 设备节点 + 多人 Gateway〔仓内 12-09 §4.5〕 | 11 通道出站；4 个免公网入站（Telegram getUpdates / Discord Gateway / Slack Socket Mode / RocketChat 轮询）默认拒绝 + 限流 + 跨实例防重放；企微/飞书/钉钉/公众号/WhatsApp 回调端点 v1 + QQ Gateway；签名中继 + 原生 TLS（默认关）（`electron/channel/`）；**缺**：用户侧公网部署零配置化、移动伴侣、设备节点、多人 | 显著落后（出站/回调工程持平，远程产品层缺失） |
| 11 | 定时任务与主动性 | WorkBuddy：自动化产品化（有效期/工作空间/运行历史）〔仓内 12-09 §4.2〕；Hermes：服务端 cron〔仓内 §4.3〕 | 应用内持久化 Cron：5 种规则、真实调度、启动补跑一次、同任务去重、失败重试、IANA 时区/DST（`electron/task/`、`electron/automation/`）；**缺**：OS 服务级执行（关闭应用不执行）、多实例选主、运行历史产品化 | 落后 |
| 12 | 技能生态与分发 | WorkBuddy/Claude：公开技能市场 + 审核 + 签名〔知识库〕；Claude：Agent Skills 规范（SKILL.md 渐进披露）〔知识库，NW 已采纳〕 | 渐进披露 L1/L2/L3 已按 Anthropic 规范落地（README + `docs/memory/progressive-disclosure.md`）；ClawHub 私有 registry：Ed25519 签名强制验签、安全扫描（danger/warn）、权限预览、高风险默认门（inc-83）、上架审核门（inc-86）、撤销机制（inc-85）、内置开源源（anthropics/skills + Skill-Shelf）（`electron/skill/`）；**缺**：公开市场层、来源声誉、独立评测 | 私有链路持平 / 公开生态缺失 |
| 13 | UI/UX | WorkBuddy/Claude：产品化打磨、引导、多语言〔知识库〕 | 命令面板 v2 跨域检索（页面/会话/技能/设置行四域，`src/components/common/CommandPalette.vue` + `src/utils/settingsCatalog.ts`，inc-408/410/411）；深链可分享 + 落点脉冲高亮；快捷键体系（e2e KS1-KS12）；深浅主题；真启动日志流；**缺**：i18n 迁移未竟（目录/面板硬编码中文，inc-410/411 诚实残余）、新手引导已整体删除但无替代 onboarding、移动端缺席 | 功能齐全度持平 / 产品化打磨落后 |
| 14 | 可靠性工程 | Codex/WorkBuddy：分发成熟度 + 签名更新〔知识库〕 | 8 小时长稳通过（28,802s / 480 采样 / 0 错误，`.tmp-build-logs/soak-8h.json`）；NSIS 全链演练（A→B 覆盖、三轮升降级、下载更新崩溃回滚、跨 schema、默认目录迁移、官方 v4.3.0 覆盖）；安全模式 + 崩溃循环检测 + 更新前快照；`scripts/` 52 个门禁脚本 | 单机工程证据领先 / 分发信任落后（未签名、单平台） |
| 15 | 可观测性与审计 | 竞品团队级审计导出/管理后台〔知识库，未验证〕 | Agent 运行指标账本（成功/失败/取消/审批/token/成本/路由，不存提示词与截图）；观测看板（窗口摘要/周期对比/每日趋势/异常下钻/失败归因/导出）；趋势告警六规则 + 自定义阈值 v2；多维下钻 v1（模型/来源/技能/工具/时段）；统一审计 jsonl + 记忆编辑快照回滚（`electron/insight/`） | 持平偏上（单机基础设施领先，真实样本量与团队面缺失） |
| 16 | 生态与社区 | Hermes 268k / OpenClaw 395k / Codex 137k stars（12-05 GitHub API 口径，仓内文档）；WorkBuddy 商业闭源 | NW 1 star / 0 fork；MIT 开源但用户要求暂不推送 GitHub；无社区渠道、无贡献者体系 | 显著落后（数量级差距，非短期可追） |
| 17 | 发布工程 | Codex/WorkBuddy：签名 + 多平台 + 公开更新通道〔知识库〕 | GitHub Actions 三平台矩阵构建；electron-updater（latest.yml + blockmap 增量）；SHA256SUMS 校验；npm audit 生产面 0 漏洞门禁 + 作用域 overrides 钉扎（inc-409 semver 热修）；CSP 指令级门禁（inc-404）；**缺**：代码签名、更新包签名、macOS/Linux 通道、公开分发 | 落后 |

## 3. 差距清单（按严重度排序）

### P0 —— 阻塞「集大成者」叙事与公开 beta

**G1 学习闭环证据断档（对标 Hermes）**
- 差距：自学习是 NW 第一差异化叙事，但受控基准在当前构建不可复现——历史 8/12（p=0.0078）之后，钉版复跑 4/12（p=0.125）、3/12（p=0.25）、repeats=2 聚合 0/12（neutral），仅「综合分差五次运行一致为正（+34.7%~+47.2%）」站得住。
- 竞品参照：Hermes 的经验→技能→使用中自改进闭环有长期社区使用背书〔仓内 12-09 §4.3 + 知识库〕。
- NW 证据：12-09 版 §2.17.1；`benchmarks/learning-benefit/v1/tasks.json`；`electron/learning/LongCycleAcceptance.ts`（四维三值规则化判定已就绪）；`docs/release/learning-long-cycle-acceptance.json`（真向量检索 D1 正向证据）。
- 建议动作：钉死 ollama 引擎版本重跑 learning-benefit 与 long-cycle 验收，产出**当前构建**证据；若仍不显著，对外口径降级为「分数级正向差值 + 检索层证据」，禁止引用 8/12。
- 预期收益：旗舰差异化从「不可辩护」变「可辩护」，避免公测宣传反噬。

**G2 分发与信任（对标 WorkBuddy / Codex）**
- 差距：未签名（SmartScreen 警告 + 人工 SHA256 校验）、仅 Windows x64、GitHub 暂不推送、无公开更新通道。
- 竞品参照：WorkBuddy 商业签名分发 + 客服体系；Codex 多端公开分发〔仓内 12-09 §4.1/4.2〕。
- NW 证据：README「关于代码签名」节（用户明确暂不买证书，SignPath 申请中）；`electron-builder.json5`；12-09 §8 P0-10。
- 建议动作：签名作为公测硬门禁排期（不因延期从验收标准删除）；评估 macOS 最小支持（渲染端已跨平台，主进程沙箱需等价方案或显式降级声明）；恢复 GitHub 公开仓库节奏（社区体量是生态差距的前置变量）。
- 预期收益：解除试点用户与公测的最硬信任障碍。

**G3 生态面三件套：hooks + 公开技能层 + MCP server 暴露（对标 Claude / WorkBuddy）**
- 差距：NW 是「规范采纳者」但停在采纳——无用户级生命周期 hooks（Claude Code PreToolUse/PostToolUse 式拦截〔知识库〕）、ClawHub 仅私有 registry 无公开市场层、NW 不作为 MCP server 把自身工具暴露给其他 agent（Claude Code `claude mcp serve`〔知识库〕）、插件 SDK 无市场与细粒度权限。
- 竞品参照：Claude 以 MCP + Agent Skills + 插件市场 + Agent SDK 占住标准制定权；WorkBuddy 技能市场 + 连接器生态〔仓内 12-09 §4.2〕。
- NW 证据：`electron/plugin/PluginSdk.ts`（definePlugin/createPluginContext，薄）；`electron/mcp/McpServerRequestHandler.ts`（仅处理 server→client 请求，NW 自身不是 server）；`docs/memory/progressive-disclosure.md`（SKILL.md 规范已对齐）；inc-85/86 签名 + 审核门已就绪（公开市场的审核基础设施其实已经有了）。
- 建议动作：① Plugin SDK v2 增加 PreToolUse/PostToolUse 风格 hooks，复用 ToolGate 审计链（每个 hook 有权限边界 + 失败路径）；② ClawHub 开公开层，复用 Ed25519 签名 + 安全扫描 + 审核门；③ 以 filesystem-server.mjs 同模式暴露核心工具为 MCP server（默认关闭 + 令牌鉴权，参照 OpenClaw gateway 的 operation 白名单纪律）。
- 预期收益：从「应用」到「平台」的最短路径；三项都复用已有安全基础设施，边际成本低。

**G4 独立安全审查与攻击面收口（对标 Codex / 企业级）**
- 差距：全部安全证据为自测 + 对抗矩阵，无独立第三方评审；攻击面目录留有 14 项缺口总账，web_fetch 主机级 SSRF 边界待产品决策。
- 竞品参照：Codex 沙箱经多年外部使用检验〔知识库〕；企业采购普遍要求第三方审计。
- NW 证据：`docs/release/attack-surface-catalog-2026-12-10.md`（16 攻击面 × 五字段 + 38 工具 1:1 + 守卫测试）；12-09 §8 P0-6。
- 建议动作：公测前完成一次独立红队/代码审计；web_fetch 内网放行开关的产品决策落锤（当前有开关 + 逐次确认，需明确默认值语义）。
- 预期收益：公测信任门禁；「审计透明」差异化的外部背书。

### P1 —— 形成可用差异化

**G5 远程触达与移动伴侣（对标 WorkBuddy 远程助理 / Hermes IM 网关）**
- 差距：离开电脑即失联；IM 入站需用户自行公网暴露 + 证书；无移动查看/审批端。
- 竞品参照：WorkBuddy 远程助理覆盖微信/企微/钉钉/Slack/Telegram/Discord〔仓内 12-09 §4.2〕；Codex 云任务〔知识库〕。
- NW 证据：签名中继 + 原生 TLS + 4 免公网入站已落地（`electron/channel/`、12-09 §2.16/2.23）；MEMORY.md 明示 WhatsApp/公众号等只能 HTTP 回调需公网 + 备案，「不得声称已连通」。
- 建议动作：把已有签名中继产品化为「零配置托管入口」（解决公网暴露依赖）；轻量 Web/PWA 伴侣做会话查看 + 审批推送（审批是 Agent 产品最高频移动需求）；真实公网 IM 部署验收一轮。
- 预期收益：补齐「远程可控」这一 Agent 产品核心场景短板，且全部构建在已有安全设施上。

**G6 真实用户证据计划（对标全部竞品）**
- 差距：完成时间 / 人工接管率 / 可信成本的采集口径已定义，真实样本为零；「当前机器一次全绿」不能外推为公测稳定性。
- 竞品参照：四竞品的可靠性叙事均有大规模真实使用背书。
- NW 证据：12-09 §8 P0-11；`electron/insight/` 账本字段齐备；`.workbuddy/memory/MEMORY.md`「尚无真实用户样本，不能据此关闭公测门禁」。
- 建议动作：招募 10-20 名 dogfood 用户（内部试点即算），用观测看板产出完成时间/接管率/成本周报；把「真实任务成功率」立为版本目标（12-09 §6.1 选择原则第 3 条已写明，缺执行）。
- 预期收益：把可观测性资产转化为产品决策数据；公测门禁的量化依据。

**G7 多 agent 编排深度（对标 Hermes / Claude Code 子代理）**
- 差距：`parallel_subtasks` 仅 2~5 并发的扁平扇出，无子代理独立上下文/预算/回报协议，父子轨迹在 UI 不合并展示。
- 竞品参照：Hermes 多子代理编排〔仓内 12-09 §4.3〕；Claude Code Task 子代理〔知识库〕。
- NW 证据：`electron/agent/tools/ParallelSubtasksTool.ts`；MEMORY.md「SubtaskOrchestrator.spawn() 只造实例不执行」的既有语义。
- 建议动作：子代理上下文隔离 + 独立 token 预算 + 结构化回报；聊天流内父子轨迹折叠展示；并发上限可配置。
- 预期收益：复杂办公任务（多文档/多通道调研汇总类）的吞吐与可解释性。

**G8 调度产品化（对标 WorkBuddy 自动化）**
- 差距：应用内 cron 关闭应用即停；无运行历史 UI、无有效期策略、无失败通知产品化。
- 竞品参照：WorkBuddy 自动化的有效期/工作空间/运行历史〔仓内 12-09 §4.2〕。
- NW 证据：`electron/task/`、`electron/automation/`；12-09 §8 P0-8「不得把当前能力宣传成系统级调度」。
- 建议动作：可选 Windows 任务计划程序/服务化交接（明确语义与权限边界）；调度运行历史 + 失败系统通知；任务有效期。
- 预期收益：「睡前挂任务、晨起收成品」的主动性场景成立。

**G9 Office 保真与模板生态（对标 WorkBuddy / DSH）**
- 差距：2 套模板 vs DSH 16 套/192 版式；Microsoft Office 真机矩阵未验证（WPS 不能冒充）；无模板市场。
- 竞品参照：WorkBuddy/DSH Office 成品保真与模板体系〔仓内 12-09 §4.2/4.4〕。
- NW 证据：12-09 §2.13、§8 P0-3；`office:acceptance:microsoft` 因 Provider mismatch 明确失败关闭（诚实设计，保持）。
- 建议动作：补 Microsoft Office 真机回归（可借云测或合作机）；模板导入市场化（OOXML 母版导入管线已有，缺公开分发层，与 G3② 合流）。
- 预期收益：核心办公场景的交付质量与「成品可交付边界」扩张。

**G10 i18n 与多语言收口（对标 Codex / Claude）**
- 差距：zh-CN 为主且命令面板/设置目录硬编码中文（inc-410/411 诚实残余自认）；无英文界面。
- 竞品参照：Codex/Claude 多语言界面〔知识库〕。
- NW 证据：inc-410/411 提交记录「目录标题与行标题硬编码中文随面板 i18n 一并迁移」挂账。
- 建议动作：把挂账的 i18n 迁移做完（vue-i18n AST 预编译管线已就绪，`build/precompile-i18n.ts`）；英文界面作为出海/非中文团队的前置，优先级低于 G1-G9。
- 预期收益：消除最后一类已知技术债；保留中文主场的同时具备多语言能力。

### P2 —— 平台化远期

**G11 执行后端抽象（对标 Hermes 多后端，尊重用户决策）**：Hermes 支持本地/Docker/SSH/Modal/Daytona/Vercel〔仓内 12-09 §4.3〕。NW 用户已明确**不做 Docker 沙箱**；建议只做 ExecutionBackend 接口抽象，远期评估「可选远程 Windows 节点」，不引入容器后端。
**G12 成本硬闸门与团队配额**：预算守卫当前只提醒不阻断；补可选硬切断、单任务预算、团队配额（对标企业治理〔知识库〕）。
**G13 会话级回退**：Claude Code /rewind、Codex 任务分支〔知识库〕；NW run checkpoint 只覆盖副作用恢复，缺用户级「回退对话/分叉重试」UX。
**G14 Computer Use 广度**：先补高 DPI/缩放/输入法/多应用切换回归（12-09 §8 P1-13 已排序），多显示器与无人值守仅在真实收益明确后立项。
**G15 企业能力**：审计导出、SSO、管理后台、租户隔离（对标 Claude Enterprise / Codex 治理〔知识库〕），随商业化节奏启动。

## 4. 「集大成者」路线图（先做哪几件事、为什么、对标谁）

选择原则沿用 12-09 §6.1（本报告不另起炉灶）：只吸收能强化「本地、安全、中文办公、可审计」组合的能力；每个能力必须同时有权限边界、失败路径、清理路径和验收证据；不以竞品功能数量作为版本目标，以真实任务成功率、恢复能力和用户完成时间为目标。

| 序 | 动作 | 对标 | 为什么是它 | 复用已有资产 |
| --- | --- | --- | --- | --- |
| 1 | **G1 学习证据闭环**：钉版重跑 learning-benefit + long-cycle 验收，产出当前构建证据或诚实降级口径 | Hermes | 旗舰差异化当前不可辩护；管线与规则化判定已就绪，成本最低、风险最高（宣传反噬） | `benchmarks/learning-benefit/`、`LongCycleAcceptance.ts`、`npm run benchmark:learning` |
| 2 | **G6 真实用户证据**：dogfood 计划 + 看板周报（与 1 并行推进，互为证据） | 全部 | 四竞品护城河都有真实数据背书；NW 账本/看板字段齐备只缺人；同时为 G1 提供真实任务样本 | `electron/insight/` 账本、观测看板、趋势告警 |
| 3 | **G3 生态三件套**：hooks → 公开技能层 → MCP server 暴露（按此顺序，hooks 最小先行） | Claude / WorkBuddy | 从「应用」到「平台」的最短路径；审核门/签名/渐进披露基础设施全部已就绪，缺的只是「公开面」与「扩展点」 | inc-85/86 签名审核门、`PluginSdk.ts`、ToolGate 审计链、filesystem-server 模式 |
| 4 | **G5 远程触达最小闭环**：托管中继产品化 + Web/PWA 审批伴侣 | WorkBuddy / Codex 云任务 | 「离开电脑即失联」是 Agent 产品最大场景短板；签名中继 + TLS + 入站管线已落地，缺产品化包装 | 签名中继、原生 TLS、4 免公网入站、OpenClaw gateway 白名单纪律 |
| 5 | **G2+G4 分发信任并行启动**：签名排期 + 独立安全审查 + 恢复公开 GitHub 节奏 | Codex / WorkBuddy 发布工程 | 周期最长、外部依赖最重，必须与上面并行而非排队；公测硬门禁 | GitHub Actions 三平台矩阵、SHA256SUMS、攻击面目录 |

不做什么（同样明确）：不正面竞争 coding agent 维度（Codex）；不做多租户 Gateway（OpenClaw 维度，单机安全模型未稳前）；不引入 Docker 执行后端（用户决策）；不为模板数量牺牲成品检查（12-09 §6.1 DSH 行）；不继续渲染端功能堆叠（§11.4 队列耗尽的教训）。

## 5. 需要守住的既有优势（集大成 ≠ 推倒重来）

1. **证据驱动的工程文化**：inc-NNN 提交带取证/行业参照/诚实残余/调研报告四件套，205 篇 research-*.md——这本身就是对 Codex/Claude 社区贡献文化的差异化超越点，公开仓库后应作为招牌展示。
2. **失败关闭纪律**：WPS 不冒充 Microsoft、视觉失败不伪造画面、STALE_REF 不假装成功、审计不落原文——「不谎报」是安全叙事的地基，任何生态扩张不得稀释。
3. **可见浏览器 + CDP**：用户能亲眼看到并介入 Agent 的浏览器操作，这在四竞品中都是稀缺形态（多为 headless），应作为演示主线。
4. **逐动作审批 + 窗口绑定**的 Computer Use：能力面窄但安全叙事完整，优于「能点桌面」的粗放形态。
5. **确定性测试基础设施**（inc-401 waitForEvent 原语、e2e 窗口钉扎、跨平台可移植性修复）：生态扩张后回归面会暴增，这套基建是扩张的安全网。

## 6. 诚实声明

- **仓内证据可查**：所有 NW 现状引用基于当前仓库（inc-411）文件路径与 12-09 权威快照章节；本报告未重跑任何测试套件，快照中的计数（8533 单测 / 217 e2e / 60 基准 / 8h soak）以各证据文件为准。
- **知识库断言（可能过时，离线未验证）**：Claude Code hooks / 子代理 / `claude mcp serve` / /rewind / 插件市场、Codex 沙箱实现细节与云任务形态、WorkBuddy 连接器与市场细节、Hermes 执行后端清单、各竞品企业能力——基于训练知识与仓内文档转述，与 2026-12 时点实况可能存在偏差；对外引用前须重新核验。
- **离线不可验证**：GitHub star 数（12-05 口径）、竞品最新版本能力、NW 当前构建能否复现 learning-benefit（此即 G1 本身）。
- **判定口径**：「领先/持平/落后」针对「Windows 中文本地办公 Agent」目标市场加权（沿用 12-09 §4.0 口径），不是通用 Agent 平台全市场判断。
- 本报告不改变交付判断：内部 alpha / dogfood 可交付；公开 beta 与生产 GA 均不通过（12-09 §7/§9 维持）。
