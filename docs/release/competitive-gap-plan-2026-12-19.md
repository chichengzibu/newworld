# NW 竞品差距定位与批次计划（2026-12-19）

> 基线：`competitive-gap-audit-2026-12-17.md`（inc-411 口径）+ 当前仓库复核（inc-422，HEAD=ddf2434，origin/master 已同步）。
> 本报告只更新「差距现状与行动顺序」，不改变任何交付判断（内部 alpha / dogfood 可交付；公开 beta 与 GA 不通过，沿用 12-09 §7/§9 与 12-17 §0）。
> 复核方法：12-17 审计清单逐条 grep/读码核实现状，标注「已闭合 / 收窄 / 维持」；仓内证据可查，竞品断言沿用 12-17 §6 诚实分级（知识库可能过时）。

## 0. 与 12-17 审计的差异（inc-412~422 闭合了什么）

| 12-17 判定 | 现状 | 证据 |
| --- | --- | --- |
| 维度 13 UI/UX「产品化打磨落后」 | **基本闭合**（渲染端） | inc-412~422：流式三态 / 单行 composer / 气泡贴合 / 模型合并选择 / 信息条上移 / 像素地球 / 空态像素品牌族（PixelGlyph）/ 语音页 band 化 / 模型操作图标化 / toast 中性浮面 / 多分辨率排布治理 / 语义 token 收敛 |
| G8「无运行历史 UI」 | **收窄** | `src/views/Schedule.vue:71` 已挂 `TaskHistoryPanel`（统计 + 过滤 + 清理）；剩余缺口改为失败通知产品化、任务有效期、OS 级交接 |
| G2「GitHub 暂不推送」 | **节奏恢复** | inc-415 起每批推送 origin/master（当前 ddf2434）；仓库公开性仍未决策 |
| G10 i18n | **部分迁移** | 主视图 8/18 已接 vue-i18n（Voice/Settings/Permissions/Search/Schedule/ImAccounts/Chat/Models）；设置目录 / 命令面板 / 其余视图与组件硬编码挂账未清 |

其余缺口维持 12-17 判定（hooks、MCP server 暴露、/rewind、onboarding、成本硬闸门均经 grep 复核确认仍空白）。

## 1. 剩余差距清单（现状排序）

### P0-A 仓内可做（不依赖外部）

| 编号 | 差距 | 竞品参照 | 仓内证据 | 判定 |
| --- | --- | --- | --- | --- |
| G3 | 生态三件套：用户级 hooks / 公开技能层 / 自身 MCP server 暴露 | Claude（hooks、`claude mcp serve`、插件市场）/ WorkBuddy 市场 | hooks 已交付：inc-413 用户级 + inc-428 插件清单 hooks v2（执行边界 + 统一审计账本）；`electron/mcp/` 仅 client；ClawHub 私有 registry | 部分 |
| G13 | 会话级回退 UX（回退到某一步 / 分叉重试） | Claude Code /rewind、Codex 任务分支 | run checkpoint 只覆盖副作用恢复；grep 无用户级 rewind | 缺失 |
| G10 | i18n 收口 | Codex/Claude 多语言界面 | 8/18 视图已迁移；目录/面板挂账 | 部分 |

### P0-B 外部依赖或用户决策

| 编号 | 差距 | 竞品参照 | 状态 |
| --- | --- | --- | --- |
| G1 | 学习闭环证据断档 | Hermes 自学习背书 | 管线就绪（`benchmarks/learning-benefit/`、`LongCycleAcceptance.ts`）；重跑需钉版模型引擎（本地 Ollama 可用性待确认） |
| G2 | 分发信任：签名 / 多平台 / 公开渠道 | WorkBuddy 签名分发 / Codex 多端 | 推送节奏已恢复；签名证书与公开性待决策 |
| G4 | 独立安全审查 | Codex 沙箱外部检验 | 自测 + 对抗矩阵齐备，缺第三方 |
| G6 | 真实用户样本为零 | 四竞品均有使用数据背书 | 账本/看板字段齐备，缺人；周报脚本可仓内先行 |

### P1（差异化与产品化）

| 编号 | 差距 | 竞品参照 | 仓内证据 | 判定 |
| --- | --- | --- | --- | --- |
| G7 | 子代理独立上下文/预算/回报 + 父子轨迹合并 | Hermes 多子代理 / Claude Code Task | `SubtaskPanel.vue` 为扁平列表（状态/耗时/tokens），无合并轨迹与预算隔离 | 落后 |
| G8 余 | 失败系统通知 / 任务有效期 / OS 级执行交接 | WorkBuddy 自动化产品化 | 运行历史 UI 已有；通知与有效期空白 | 部分 |
| G5 | 远程触达产品化（托管中继 + Web/PWA 审批伴侣） | WorkBuddy 远程助理 / Codex 云任务 | 签名中继 + TLS + 4 免公网入站已落地，缺产品包装 | 显著落后 |
| G9 | Office 模板生态 / MS 真机矩阵 | WorkBuddy/DSH 模板体系 | OOXML 保真 + WPS 真机已有；模板 2 套 vs 对手 16 套 | 落后 |

### P2（远期）

G12 成本硬闸门（现状只提醒不阻断，grep 复核）；G14 Computer Use 广度（多显示器/无人值守）；G15 企业能力（SSO/租户/管理后台）。

## 2. 仓内批次计划（沿用 inc-NNN 纪律：取证→实现→测试→推送；UI 批先出效果图呈审）

| 批次 | 范围 | 验证 | 备注 |
| --- | --- | --- | --- |
| inc-423 ✅已交付 | G10 i18n 收口一期：设置目录 + 命令面板 + chat-top 状态条 + 路由标题全量接 vue-i18n；UI 微残余（语音页外层页面面移除、toast 契约静态钉扎）；新增 i18n 覆盖门禁 | i18n:coverage 门禁 + typecheck/eslint/build + 全量单测 + walkthrough 深浅两态 | 可见 CJK 实测（目录 47 / 面板 71 / Skills 250 / ClawHub 43 / ImManagement 523 行）决定分批；面板测试空 messages 挂载一并接真语言包 |
| inc-424 ✅已交付 | G10 i18n 收口二期：SkillsView + ClawHub 迁移（门禁 SCOPE 追加） | 同 inc-423 + 门禁扩范围 | 纯清债；语言包新增 skillsView(~200 键)+clawhub(~35 键) 双命名空间，门禁追加两视图可见 CJK 清零扫描 + 路由 titleKey 多行形态识别；代价为 locale AST 增大（zh +~98.5KB 内嵌 / en +~108KB 懒加载），性能预算 3 项展示告警如实记录 |
| inc-425 ✅已交付 | G10 i18n 收口三期（拆分收窄）：设置子面板集群全量迁移 —— Settings.vue 残余 + ShortcutRecorder + PluginPanel + McpServerCard + NwMcpServerPanel + McpToolsDialog + McpServerFormDialog + OfficeTemplatePanel + HookPanel + InsightsDashboard（门禁 SCOPE 追加 12 文件） | 同 inc-423 + 门禁扩范围 | 纯清债；语言包新增 settingsPanels 顶层命名空间（10 子块，zh/en 双包键路径 parity 钉扎）；InsightsDashboard 测试接真语言包；代价为 locale AST 进一步增大（性能预算 3 项展示告警如实记录）；原计划所含 ImManagement 拆出顺延 inc-426 |
| inc-426 ✅已交付 | G10 i18n 收口三期（余）：IM 全视图 —— ImManagement（481 行可见中文）+ ImAccounts（13）+ IMWebhookPanel（64）清零（门禁 SCOPE 15 文件）；同批清 inc-425 挂账两项残余：性能预算 3 项展示告警（AST 元数据剥离）+ 英文态截图（walkthrough U7） | 同 inc-423 + 门禁扩范围 + e2e 英文态走查 | 最大单文件债务；语言包新增 imManagement 顶层命名空间（425 叶子键 × 2 语言，含 kinds/mechanisms/quickReply 动态键组）；vue-i18n 转义 {'|'} {'@'} {'{}'} 等按位处理；AST 管线写出前剥离 loc/start/end（运行时不读，4628 叶子消息平价验证零差异，zh 1115→247KB / en 1137→254KB，index 1314→445KB / en-US.ast 1131→245KB，预算门禁三项转绿）；全局壳同批收口（TitleBar 12 行 + App 截图 toast 1 行 → 门禁 17 文件）；U7 首跑暴露聊天面新债务并实测挂账（见 inc-427） |
| inc-427 ✅已交付 | G10 i18n 收口四期：聊天面 + 剩余组件 —— U7 英文态走查实测挂账 415 行/30 文件（生产 323 行/24 文件；devOnly 演示 88 行 + DevPanel 4 行有意保留）：Chat.vue 53 / FeedbackModal 37 / ChatSidebar 28 / SkillEvolutionDialog 23 / ChatInput 20 / SkillImportDialog 20 / BrowserPanel 17 / Models 16 / SkillCard 15 / ArtifactPanel 12 / HermesMemoryDrawer 12 / CommandConfirmDialog 11 / UpdateBanner 10 / ToolCallCard 9 / ContextMeter 8 / TaskResultCard 8 / McpElicitationDialog 7 / SubtaskPanel 6 / ExecutionModeSwitch 3 / ThinkingBlock 2 / NovaOrb 2 / Permissions 2 / FilePreview 1 / Skeleton 1；.ts 层(composables/stores/utils)另实测 323 行/37 文件 —— toast/对话框/错误人性化/权限标签等,modelRouting 中文分类正则为功能性输入匹配须保留,useSandboxApproval 10 行已随本批 U7 /settings 收口提前交付 | 同 inc-423 + 门禁 SCOPE 扩 + U7 全页 cjkStrict 置回 true | U7 已提供英文态走查基建与 /chat 例外注释；收口后删例外、全页严格断言。已交付: 55 文件收口 —— 47 全净入门禁 SCOPE(17→64 文件) + 7 文件 keep 登记(含登记过期检测) + router devOnly 3 行经既有豁免; 语言包 zh/en 各 +486 叶子键(17 新命名空间 226 键 + 既有命名空间扩展 260 键)严格 1:1; 撞键 2 处(common.loading 死键删除 / chat.pinned→pinSuccess 改名)与 5 测试文件断言口径同批对齐; U7 五页全严格 |
| inc-428 ✅已交付 | G3① Plugin hooks v2：PreToolUse/PostToolUse 风格拦截，复用 ToolGate 审计链，每 hook 权限边界 + 失败路径 | 单测 + e2e（hook 拒绝路径 / 超时路径 / 审计落盘） | 生态三件套最小先行项。已交付：清单 contributes.hooks（fail-closed 校验复用用户 hooks 归一口径 normalizeHookRuleInput，单插件 ≤32 条，原型污染键拒绝）→ PluginManager 激活/停用/崩溃/目录消失生命周期经 HookRuleRegistry 注册/注销（逐提供者失败隔离 + rules() 活性检查双保险）→ 引擎合并生效（用户规则在前、插件规则在后，串行 first-block-wins 不变；总开关关 = 全停）。每 hook 权限边界：插件 hook 进程宿主 env 白名单过滤（密钥/代理变量零透传；经 shell 执行时 cmd.exe 自派生标准会话变量为实测口径，见 e2e PH3）+ cwd 收敛插件目录 + NW_PLUGIN_ID/NW_PLUGIN_DIR 身份注入；用户规则维持全量继承（信任等价于本人 shell）。审计链复用：hook 行并入统一账本 openclaw.audit.jsonl（kind:'hook'，信封与 commandDecide.writeDenyRow/mcpCallAudit/网络归因同构：denied/denialReason/phase/confirmChannel/hookSource 出处），旧 hooks.audit.jsonl 退役（存量不迁移原地静置）；HookPanel 说明与 e2e 断言同批更新。失败路径形式化：拒绝（exit 2/decision=block→deny 行）、超时（taskkill 进程树→timedOut 非阻断）、插件目录被删（spawn ENOENT→结构化 error 永不 throw）、提供者 throw（隔离跳过）、清单非法 hooks（整包拒绝、插件 error 态无法启用）。代价与诚实边界：插件 hooks 仍无网络/文件 ACL（与插件沙箱 v1 信任模型一致，不对外夸大）；HookPanel 不展示插件来源规则（插件面板可见激活态）；存量 hooks.audit.jsonl 文件原地不迁移。测试：typecheck/eslint/build 全绿；定向单测 hooks×plugin×守卫 8 文件全绿（新增 registry 8 例 + engine×plugin 14 例 + manifest 5 例 + manager 6 例含沙箱崩溃注销真实子进程 + store 2 例）；e2e plugin-hooks PH1-PH4（拒绝/超时/边界 env+cwd/审计落盘+旧账本退役/停用注销）+ settings-hooks HK1-HK4 + learning-loop + mock-llm 全 passed；全量 vitest 8678 passed｜3 failed｜36 skipped（594 文件）——3 失败全部位于 windows-job-object.test.ts（AppContainer profile 名 50 字符上限 E_INVALIDARG，测试 staleName 53 字符；干净 HEAD stash 对照复现一致、无更新同启动、store 475 条 profile 全部 ≤50 字符——机制未完全归因，与本批 diff 无关，单独立案处置）|
| inc-429 | G8 余：调度失败系统通知 + 任务有效期 + 运行历史下钻（复用 TaskHistoryPanel） | e2e 调度 spec 扩展；通知用 e2e 断言而非真弹窗 | 小 UI 批，先效果图 |
| inc-430 | G13 会话回退 UX：checkpoint → 用户可见「回退到此步 / 从此分叉重试」 | e2e 矩形/状态探针 + 截图；副作用安全沿用 RunRecoveryCoordinator | 中批，先效果图 |
| inc-431 | G3③ 自身 MCP server 暴露：默认关 + 令牌鉴权 + operation 白名单（filesystem-server.mjs 同模式） | e2e 握手 + 鉴权拒绝路径；攻击面目录同步更新 | 暴露面扩张需守卫测试 |
| inc-432 | G7 子代理深度：独立上下文 + token 预算 + 结构化回报；聊天流父子轨迹折叠 | 单测 + e2e 并发/预算断言 | 并发上限可配置 |

> 批次重排说明（第一次，12-19）：复核实测可见中文体量后，i18n 二期/三期插入为 inc-424/425，
> 原排程（hooks/调度/回退/MCP server/子代理）顺延为 inc-426~430；模型 chip「能力后缀」
> 经代码核实当前标签构造仅「供应商 · 模型」无后缀，残余所指为 chat-top 硬编码中文，已随 inc-423 收口。
>
> 批次重排说明（第二次，12-20）：inc-425 执行时实测可见 CJK 总债务 1028 行 —— 设置子面板集群
> 10 文件约 470 行、IM 全视图三文件约 558 行（ImManagement 481 为最大单文件）。为控制单批
> 体量与验证面，inc-425 拆分为「设置子面板集群」（已交付）+「IM 全视图」（顺延为 inc-426）；
> 原排程（hooks/调度/回退/MCP server/子代理）相应顺延为 inc-427~431。
>
> 批次重排说明（第三次，12-21）：inc-426 交付时 U7 英文态走查实测暴露聊天面/组件层新债务
> 415 行/30 文件（此前 G10 审计未覆盖聊天面），按「清债优先」插入 inc-427（i18n 收口四期），
> 原排程（hooks/调度/回退/MCP server/子代理）相应顺延为 inc-428~432。

## 3. 外部并行轨道（需用户决策，不排队）

1. **G1 重跑**：确认本地 Ollama 引擎可用性（或指定 agreed 云端模型）→ 钉版重跑 learning-benefit + long-cycle；不显著则对外口径降级，禁止引用 8/12。
2. **G2 决策**：签名证书（SignPath/商业）与仓库公开性排期；多平台（macOS 最小支持）评估。
3. **G4 红队**：公测前独立审查排期；web_fetch 内网放行默认值语义落锤。
4. **G6 dogfood**：招募 10-20 人；仓内先行观测看板周报脚本，人到位即出数。

## 4. 不做（沿用 12-17 §4）

不正面竞争 coding agent 维度；不做多租户 Gateway；不引入 Docker 执行后端（用户决策）；不为模板数量牺牲成品检查；不继续渲染端功能堆叠（边际收益递减教训）。
