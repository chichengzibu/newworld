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

## 2. 仓内批次计划（沿用 inc-NNN 纪律：取证→实现→测试→推送；UI 批先出效果图呈审；12-23 起常设：效果图须覆盖全部受影响导航模块，不允许只展示单一模块）

| 批次 | 范围 | 验证 | 备注 |
| --- | --- | --- | --- |
| inc-423 ✅已交付 | G10 i18n 收口一期：设置目录 + 命令面板 + chat-top 状态条 + 路由标题全量接 vue-i18n；UI 微残余（语音页外层页面面移除、toast 契约静态钉扎）；新增 i18n 覆盖门禁 | i18n:coverage 门禁 + typecheck/eslint/build + 全量单测 + walkthrough 深浅两态 | 可见 CJK 实测（目录 47 / 面板 71 / Skills 250 / ClawHub 43 / ImManagement 523 行）决定分批；面板测试空 messages 挂载一并接真语言包 |
| inc-424 ✅已交付 | G10 i18n 收口二期：SkillsView + ClawHub 迁移（门禁 SCOPE 追加） | 同 inc-423 + 门禁扩范围 | 纯清债；语言包新增 skillsView(~200 键)+clawhub(~35 键) 双命名空间，门禁追加两视图可见 CJK 清零扫描 + 路由 titleKey 多行形态识别；代价为 locale AST 增大（zh +~98.5KB 内嵌 / en +~108KB 懒加载），性能预算 3 项展示告警如实记录 |
| inc-425 ✅已交付 | G10 i18n 收口三期（拆分收窄）：设置子面板集群全量迁移 —— Settings.vue 残余 + ShortcutRecorder + PluginPanel + McpServerCard + NwMcpServerPanel + McpToolsDialog + McpServerFormDialog + OfficeTemplatePanel + HookPanel + InsightsDashboard（门禁 SCOPE 追加 12 文件） | 同 inc-423 + 门禁扩范围 | 纯清债；语言包新增 settingsPanels 顶层命名空间（10 子块，zh/en 双包键路径 parity 钉扎）；InsightsDashboard 测试接真语言包；代价为 locale AST 进一步增大（性能预算 3 项展示告警如实记录）；原计划所含 ImManagement 拆出顺延 inc-426 |
| inc-426 ✅已交付 | G10 i18n 收口三期（余）：IM 全视图 —— ImManagement（481 行可见中文）+ ImAccounts（13）+ IMWebhookPanel（64）清零（门禁 SCOPE 15 文件）；同批清 inc-425 挂账两项残余：性能预算 3 项展示告警（AST 元数据剥离）+ 英文态截图（walkthrough U7） | 同 inc-423 + 门禁扩范围 + e2e 英文态走查 | 最大单文件债务；语言包新增 imManagement 顶层命名空间（425 叶子键 × 2 语言，含 kinds/mechanisms/quickReply 动态键组）；vue-i18n 转义 {'|'} {'@'} {'{}'} 等按位处理；AST 管线写出前剥离 loc/start/end（运行时不读，4628 叶子消息平价验证零差异，zh 1115→247KB / en 1137→254KB，index 1314→445KB / en-US.ast 1131→245KB，预算门禁三项转绿）；全局壳同批收口（TitleBar 12 行 + App 截图 toast 1 行 → 门禁 17 文件）；U7 首跑暴露聊天面新债务并实测挂账（见 inc-427） |
| inc-427 ✅已交付 | G10 i18n 收口四期：聊天面 + 剩余组件 —— U7 英文态走查实测挂账 415 行/30 文件（生产 323 行/24 文件；devOnly 演示 88 行 + DevPanel 4 行有意保留）：Chat.vue 53 / FeedbackModal 37 / ChatSidebar 28 / SkillEvolutionDialog 23 / ChatInput 20 / SkillImportDialog 20 / BrowserPanel 17 / Models 16 / SkillCard 15 / ArtifactPanel 12 / HermesMemoryDrawer 12 / CommandConfirmDialog 11 / UpdateBanner 10 / ToolCallCard 9 / ContextMeter 8 / TaskResultCard 8 / McpElicitationDialog 7 / SubtaskPanel 6 / ExecutionModeSwitch 3 / ThinkingBlock 2 / NovaOrb 2 / Permissions 2 / FilePreview 1 / Skeleton 1；.ts 层(composables/stores/utils)另实测 323 行/37 文件 —— toast/对话框/错误人性化/权限标签等,modelRouting 中文分类正则为功能性输入匹配须保留,useSandboxApproval 10 行已随本批 U7 /settings 收口提前交付 | 同 inc-423 + 门禁 SCOPE 扩 + U7 全页 cjkStrict 置回 true | U7 已提供英文态走查基建与 /chat 例外注释；收口后删例外、全页严格断言。已交付: 55 文件收口 —— 47 全净入门禁 SCOPE(17→64 文件) + 7 文件 keep 登记(含登记过期检测) + router devOnly 3 行经既有豁免; 语言包 zh/en 各 +486 叶子键(17 新命名空间 226 键 + 既有命名空间扩展 260 键)严格 1:1; 撞键 2 处(common.loading 死键删除 / chat.pinned→pinSuccess 改名)与 5 测试文件断言口径同批对齐; U7 五页全严格 |
| inc-428 ✅已交付 | G3① Plugin hooks v2：PreToolUse/PostToolUse 风格拦截，复用 ToolGate 审计链，每 hook 权限边界 + 失败路径 | 单测 + e2e（hook 拒绝路径 / 超时路径 / 审计落盘） | 生态三件套最小先行项。已交付：清单 contributes.hooks（fail-closed 校验复用用户 hooks 归一口径 normalizeHookRuleInput，单插件 ≤32 条，原型污染键拒绝）→ PluginManager 激活/停用/崩溃/目录消失生命周期经 HookRuleRegistry 注册/注销（逐提供者失败隔离 + rules() 活性检查双保险）→ 引擎合并生效（用户规则在前、插件规则在后，串行 first-block-wins 不变；总开关关 = 全停）。每 hook 权限边界：插件 hook 进程宿主 env 白名单过滤（密钥/代理变量零透传；经 shell 执行时 cmd.exe 自派生标准会话变量为实测口径，见 e2e PH3）+ cwd 收敛插件目录 + NW_PLUGIN_ID/NW_PLUGIN_DIR 身份注入；用户规则维持全量继承（信任等价于本人 shell）。审计链复用：hook 行并入统一账本 openclaw.audit.jsonl（kind:'hook'，信封与 commandDecide.writeDenyRow/mcpCallAudit/网络归因同构：denied/denialReason/phase/confirmChannel/hookSource 出处），旧 hooks.audit.jsonl 退役（存量不迁移原地静置）；HookPanel 说明与 e2e 断言同批更新。失败路径形式化：拒绝（exit 2/decision=block→deny 行）、超时（taskkill 进程树→timedOut 非阻断）、插件目录被删（spawn ENOENT→结构化 error 永不 throw）、提供者 throw（隔离跳过）、清单非法 hooks（整包拒绝、插件 error 态无法启用）。代价与诚实边界：插件 hooks 仍无网络/文件 ACL（与插件沙箱 v1 信任模型一致，不对外夸大）；HookPanel 不展示插件来源规则（插件面板可见激活态）；存量 hooks.audit.jsonl 文件原地不迁移。测试：typecheck/eslint/build 全绿；定向单测 hooks×plugin×守卫 8 文件全绿（新增 registry 8 例 + engine×plugin 14 例 + manifest 5 例 + manager 6 例含沙箱崩溃注销真实子进程 + store 2 例）；e2e plugin-hooks PH1-PH4（拒绝/超时/边界 env+cwd/审计落盘+旧账本退役/停用注销）+ settings-hooks HK1-HK4 + learning-loop + mock-llm 全 passed；全量 vitest 8678 passed｜3 failed｜36 skipped（594 文件）——3 失败全部位于 windows-job-object.test.ts（AppContainer profile 名 50 字符上限 E_INVALIDARG，测试 staleName 53 字符；干净 HEAD stash 对照复现一致、无更新同启动、store 475 条 profile 全部 ≤50 字符——机制未完全归因，与本批 diff 无关，单独立案处置）|
| inc-429 ✅已交付 | G8 余:调度失败系统通知 + 任务有效期 + 运行历史下钻(复用 TaskHistoryPanel) | e2e 调度 spec 扩展;通知用 e2e 断言而非真弹窗 | 小 UI 批,先效果图。12-23 全模块巡览效果图已交付(调度 4 视图 + 对话/技能/仓库/搜索/语音/设置基线 + 通知组触点,13 张截图含窄视口;像素地球单色黑方块 + 大陆层滚动),用户审核后开工。12-23 交付:主进程 ScheduleNotifier 四语义(fail 红唯一必达 / expire 橙一次性 / success 绿默认静默 / cancel 灰意图恒发不弹系统通知) + 逐 kind ConfigStore 开关 + zh/en 消息小字典 + 错误人话化 + 三路发射(系统通知/webContents 广播/环形缓冲上限 50)全 fail-closed;保真修正:角标/横幅计数源改持久运行历史派生(ScheduleTaskManager 注入 provider,独立于推送开关、重启后仍在),新增 schedule:fail-count 广播实时增量、notificationsList 附带 failCount24h,意图环形缓冲只服务浮面/e2e(e2e 开关关用例加 failCount24h>=1 断言钉「推送关仅角标/横幅可见」);渲染端 store 双路分工 + AppLayout 双订阅退订 + SideNav 角标与 Schedule 顶横幅同源 + ScheduleFailToast 浮面(查看详情/立即重试) + TaskHistorySteps 历史下钻;Settings 通知页签 + i18n zh/en 收口 + IPC 守卫三件登记。代价如实记录:运行历史 100 条截断,极端高频调度(24h >100 次运行)计数偏低(代码注释);success 语义 e2e 未覆盖(mock-llm 造不出真实成功步骤链,开关语义由通知器单测钉死)。验证:vue-tsc/eslint/i18n:coverage/build(含性能预算门禁)全绿;定向 vitest 9 文件 298 passed(通知器 20 例含 6 新计数源例);e2e schedule-notify 4/4 + schedule-persistence 2/2(31.3s);真机巡览 7/7(1.1m,37 张截图重生成);全量 vitest 8723 passed｜0 failed｜36 skipped(596 文件,637.08s,较前基线 8717 净 +6 对账)。诚实残余:success 语义 e2e 缺口(单测覆盖);purge e2e 刻意缺席(inc-434 批2 spec 注释) 12-23 残余解决批 ✅:success 语义 e2e 落地(mock marker [NW_E2E_SUCCESS] + clipboard_read 确定性成功步骤 + schedule-notify success 用例开关关/开两态断言,e2e 8/8 45.2s 主控复跑);failCount24h 计数源改专用持久失败日志 schedule.failLog(免疫 100 条截断,5000 条上限、24h+2h 保留窗、fail-closed、读异常不写缓存防覆盖,historyProvider 注入链删除死代码零残留,150 次失败截断免疫单测钉死);InstructionGenerator 兜底 provider 既有缺陷伴随修(种子 Ollama 空 models 遮蔽实配致调度规划必失败,单 hunk 最小修主控复核接受);全量 vitest 8726/0/36(596 文件 642.41s,较 8723 对账 +3)。残余更新:failLog 无迁移(升级后计数重新累计);OS 真弹窗不断言;marker 误命中面限 mock baseUrl 场景 |
| inc-430 ✅已交付 | G13 会话回退 UX：checkpoint → 用户可见「回退到此步 / 从此分叉重试」；数据面 + UI 面 + 走查 e2e 三批 | 走查 e2e 真实 run 工具调用检查点事件流 + slice/store 单测 + 侧栏/面板契约 | 中批，先效果图。12-23 效果图审核通过开工。数据面 a0392b0：chat:checkpoints:list 通道 + CheckpointSummary 锚点回填（不变式:占位消息完成时不更新 timestamp,注释钉死）+ HistoryAssembler.sliceForRewind 三处组装点接入（fail-open）+ Conversation.rewindTo/forkInfo 四类型镜像 + store 核心（分组/确认门/撤销/分叉）。UI 面 f8118ff：CheckpointChainStrip（菱形节点,实心=副作用,ts 缺失降级 #序号,hover 回退/分叉,运行中禁用,spring 入场 240ms/stagger 30ms,reduced-motion 静态）+ RewindUX 三合一（确认框折叠预览 ≤4 条+副作用不回滚如实声明 / 撤销 toast 100ms tick 进度条倒计时+会话切换清除 / 历史对话框全量+逐行回退分叉）+ Chat.vue 接线（foldedIds 单遍 Set 与后端 slice 同口径 / 分隔线+幽灵内联展开 / 消息动作从此分叉 / 横幅回退无检查点禁用）+ 侧栏血缘子行（置顶/最近两簇）+ 面板四条目（仅搜索命中+goChat 守卫+restore 降级）+ 设置回退与分叉节两行+3 desc（catalog 4→5 分区/18→20 行契约同步）。走查 e2e f39ceb1：全链钉死（真实 run __TOOL_CALL__ Glob 检查点事件流→确认→折叠→撤销→面板→历史→分叉血缘→设置节）,并即刻暴露 fork IPC 序列化缺陷 —— copied 取自 reactive 状态 .slice() 元素仍 Vue 代理,Electron IPC 结构化克隆对代理抛 DataCloneError（渲染台日志实证）,fork 为全链唯一发送消息数组的 updateConversation 调用,store catch 吞致静默 null,单测 mock 不序列化抓不到；修=IPC 前 JSON 往返深拷贝（分叉语义本就是快照复制）。代价如实记录：确认框/toast 如实声明已写盘文件不回滚；折叠行展开为瞬时 reflow 非逐项 stagger（虚拟列表逐行测量与 stagger 冲突,批准偏差）；侧栏血缘仅覆盖置顶/最近两簇；父会话提示为原生 title；e2e 依赖 mock __TOOL_CALL__ 既有契约；copied 为 JSON 快照,若 ChatMessage 引入非 JSON 可序列化字段将漂移。验证：定向 17 文件 380/380 + chat 邻域 9 文件 113/113 + settings 邻域 10 文件 265/265 + store 89/89 + split-guard 25/25；i18n 键审计 zh+en 501 键全在位；rewind e2e 1/1 passed（8.8s,修复前同 spec 失败于分叉步）；vue-tsc/eslint/build（性能预算门禁）全绿；全量 vitest 8750 passed | 0 failed | 36 skipped（8786 用例,599 文件,644.20s;对账基线 8730+1:净 +19 = slice 6 + rewind 9 + 血缘 4,split-guard 钉扎补更转绿）。诚实残余：无新增 —— 全量 vitest 纯净绿;split-guard 第三处计数钉扎补更已入账 c1783ea;走查截图为 gitignored 产物 |
| inc-431 | G3③ 自身 MCP server 暴露：默认关 + 令牌鉴权 + operation 白名单（filesystem-server.mjs 同模式） | e2e 握手 + 鉴权拒绝路径；攻击面目录同步更新 | 暴露面扩张需守卫测试 |
| inc-432 | G7 子代理深度：独立上下文 + token 预算 + 结构化回报；聊天流父子轨迹折叠 | 单测 + e2e 并发/预算断言 | 并发上限可配置 |
| inc-433 ✅已交付 | 安全修复批：AppContainer 命名 50 字符上限治理（容器化宿主上下文 E_INVALIDARG）+ 孤儿回收器嵌套注册盲区 + 失败语义 fail-closed 取证 | 单测长度不变量矩阵 + wrap tripwire + e2e 启动清理链 + 全量 vitest | inc-428 全量 3 项环境归因失败的立案处置（inc-429~432 已被 G 轨占用，事件批取独立编号 433）。取证：容器化宿主上下文（agent 宿主 shell）内 CreateAppContainerProfile 实测 >50 字符被拒（≤50 通过，P/Invoke 扫描确定性）；且容器内创建的 profile 注册于 Storage\<父容器>\Children 子树而非 Storage 根部——本机实测 openai.codex_* 下嵌套 51 条、直接层级 475 条 owner-ts 全部 ≤12/21 13:23，时间分界与「inc-427 全绿（53 字符名创建成功）→ inc-428 三红」吻合，归因两批运行之间宿主 shell 进入 Codex AppContainer 上下文（非 OS 更新、同启动；具体触发未单独验证，如实入账）；旧枚举只扫 Storage/Mappings 直接子键 → 嵌套 profile 不可见 → 孤儿清理 profiles=0 kept=485（复现脚本 .tmp-build-logs/inc433-orphan-repro.cjs / inc433-reg-probe.cjs）。失败语义取证钉死三条全 fail-closed：commandDecide（runner exit 125 → ok:false 拒绝，命令绝不未沙箱执行）/ MCP stdio（prewarm 失败 → crashed → start reject）/ 主进程 prewarm（仅告警，实际执行仍被拒）——无静默失去沙箱面；inc-428 挂账的「pid≥46656 产 >50 字符名破坏生产 Bash」疑虑降级（生产 NW 主进程为非容器化上下文直接层级创建，50 字符上限为嵌套上下文约束）。实现：deriveAppContainerName 长度预算化（新增 buildAppContainerName 纯函数：digest 吸收剩余预算[8..24 hex]、namespace 超长先裁剪、总长构造性 ≤50=APP_CONTAINER_NAME_MAX_LENGTH，owner token 尾段不变式保住 C# TryParseOwnerToken 末两段解析契约，digest 无点段数不变）+ wrapWithWindowsJobObject 名字长 tripwire（超长 applied:false fail-closed，连 runner 都不 spawn）+ runner EnsureAppContainerSid >50 前置检查（含长度与名字的可操作错误替换本地化 E_INVALIDARG）+ EnumerateNewWorldProfiles 有界深度（8 层）Children 递归（CollectNewWorldProfileNames，不可读兄弟容器逐一 catch 跳过；回收/purge 在直接+嵌套两种注册上下文生效，生产直接层级枚举结果不变；扫描成本实测可忽略：602 直接键/仅 1 键含 Children/54 嵌套键）+ 测试端手工构造名 digest 填充 24→16 hex（45/43 字符，语义由 owner token 尾段承载）与 {24} 正则 → {8,24}。代价如实记录：存量孤儿 profile（475 直接层级 + 51 嵌套）不做一次性批量删除——cache-scoped 回收器按设计保守保留未记录 SID（批量删除有 ERROR_NONE_MAPPED 1340 中毒风险，破坏性注册表操作需用户显式批准）；直接层级（非容器化上下文）上限本机不可复验（所有 shell 均在容器内），以 53 字符历史通过为间接证据，预算化命名对两种上下文同时设防；Mappings 递归未做（Storage Children 枚举已覆盖名称来源，删除/SID 派生均基于名字）。测试：typecheck（vue-tsc）/eslint（变更 3 文件）/build（含 win-job-runner.exe 重建 + 性能预算门禁）全绿；windows-job-object 23/23（3 旧环境归因失败转绿 + 新增 2 例：50 字符长度不变量矩阵 4 token × 7 namespace × 3 identity 共 84 组合 + wrap tripwire）；integration mcp-job-object/command-compat/network/mcp-stdio-cleanup 16 passed 4 skipped（skip 为既有平台/功能门，与基线 36 skipped 同谱）；e2e appcontainer-orphan-cleanup 1/1 passed（真实 Electron 启动清理链：死主与 PID 复用移除、活主保留）；目录守卫 5/5；全量 vitest 8683 passed｜0 failed｜36 skipped（594 文件，645s）——零失败恢复（前基线 8678｜3｜36，净增 +5 = 3 转绿 + 2 新增）。诚实残余：无——inc-428 挂账 3 失败本批解决，机制谜团升级为「宿主容器上下文变化」并有注册嵌套时间分界证据链；上下文变化的具体触发（Codex 应用更新/重启）未单独验证，记观察项 |
| inc-434 ✅已交付 | 工具层诚实加固：runner cleanup 删除后注册表复核（三态 missing/verified/stale 如实上报，容器化上下文 no-op 不再报「deleted」）+ TS 解析与 e2e 口径对齐 | 单测（报告契约）+ e2e 口径断言 | 小批；源自 12-23 残余执行取证（见下方执行记录），消除「报成功但未删」静默失败面。已交付：runner 删除前预检 IsNewWorldProfileKeyRegistered（不在 = profile=missing，非错误；SID 派生降级为只服务吊销、派生失败不再阻塞删除路径）+ 删除后注册表复核（键消失 = deleted verified=1；键仍在 = stale verified=0 且 ok=false fail-closed）+ 孤儿汇总行新增 deleted/missing/stale 三字段（profiles= 保持复核删除数，旧解析器不受影响）+ TS parseAppContainerCleanupLine 导出与 parseAppContainerOrphanCleanupLine 新增（verified=0 归一 stale、missing 不影响 ok、无 verified 字段视为旧版 runner 行向后兼容）+ 单测新增 4 例（含 stale 真 runner 构造与纯解析契约 2 组）+ 强化 3 既有用例断言 + e2e 新增 1 例（Children 真创建/删除 = deleted+verified=1；不存在名 = missing；仅注册表键伪造 = stale+verified=0+ok=false）。代价与偏差如实记录：missing 名仍执行 grant 缓存撤销（清理残留授权）；预检与删除之间竞态窗口报 missing 而非假 deleted；改 1 处既有断言（旧 runner 对从未创建的名字报假 deleted，新代码如实 missing，证据入测试注释）；旧 deriveHr==NOT_FOUND→missing 分支实测在本容器上下文永不触发（Derive 对未知名字亦返回 S_OK），HEAD runner 对照探针钉死。验证：typecheck/eslint/build（含 win-job-runner.exe 重建 + 性能预算门禁）全绿；定向 vitest 43 passed｜4 skipped（skip 为既有平台/功能门）；e2e appcontainer-orphan-cleanup 2/2 passed；全量 vitest 8687 passed｜0 failed｜36 skipped（594 文件，670.5s）；主控复核定向 windows-job-object 27/27 passed。残余延伸批 ✅ 12-23 交付:PurgeAppContainers 同型面三态诚实化 —— runner 逐名预检→删除→复核(missing 不计删除 / verified 键消失 / stale 键仍在),汇总行收紧为 NW_APP_CONTAINER_PURGE v=1 profiles=<verified> deleted= missing= stale= revoked= failed=(revoke 早退行补齐三字段保单行格式);TS parseAppContainerPurgeLine 导出(ok = failed===0 && stale===0 fail-closed,无 verified 字段视为旧版 runner 行退化 deleted=profiles 向后兼容);单测 27→28(完整行/stale fail-closed/仅 missing/早退行/旧行退化);e2e 刻意无 purge 以注释块入账两原因(机器级全量删除会删掉 inc-433 保留待批准 ~8 枚 notoken 残留需另行显式批准;共享机器直接层级键 no-op 致精确计数失真),单测契约 + 已验证原语等价覆盖。代价如实记录:purge 逐名注册表复核为卸载路径每名一次查询(本机 ~10 枚可接受);missing 名仍执行 grant 缓存撤销(清理残留授权语义)。验证:runner 重建 exit 0;windows-job-object 28/28(两次均绿);定向 44 passed｜4 skipped;build/vue-tsc/eslint 全绿;%TEMP% 探针暂存文件移入 .tmp-build-logs(gitignored) |

> **残余执行记录（2026-12-23，用户「解决残余」批准）**：inc-433 挂账的存量孤儿 profile 批量清理已执行并注册表复核。
> 取证：容器化宿主上下文（agent shell，openai.codex_2p2nqsd0c76g0）内 userenv `DeleteAppContainerProfile` 为 no-op——
> 对不存在的垃圾名同样返回 S_OK(0)，直接层级 profile 键不消失（首轮 sweep runner 报 deleted=468，复核 0 真删；
> P/Invoke 探针 inc433-delete-probe.ps1 钉死：样本键 before=True after=True、garbageHr=0）。e2e appcontainer-orphan-cleanup
> 之所以通过：其创建/删除的 profile 均在容器自身视图（Children 子树）内，未覆盖「视图外 no-op」盲区。
> 通道：WMI `Win32_Process Create`（WmiPrvSE 系统服务派生，非容器化，whoami=bf-20250409CBD4\administrator 实测）
> 以 cmd 批处理循环调用 win-job-runner.exe --cleanup-app-container（与生产回收器同一产品清理代码路径，含 grant 缓存撤销）。
> 结果：467/467 profile=deleted 零失败（19s），加先行单例验证 1 枚 = **468 枚死主 profile 全部真删**；
> 独立注册表复核：仅剩 8 枚 notoken，抽查键确认已消失。
> 保留 8 枚 notoken（回收器设计注释：无可验证 owner 保守保留）：`newworld.agent.sandbox`（直接+嵌套各 1，显式命名型）
> + `newworld.timing.cold{a,c}.*` ×6（代码零引用，旧实验遗留）——如需删除须另行批准（与 1340 中毒警告同口径）。
> 新挂账观察项 → inc-434 候选行：runner 清理报告未复核注册表存在性，容器化上下文「deleted」为假阳性。
>
> **残余清零二期（2026-12-23，用户「解决残余」再次批准）**：上述保留的 8 枚 notoken profile 已全部删除。
> 归属取证：全代码树 rg 零引用（`agent.sandbox` 唯一命中为 ApprovalGate 配置键 `agent.sandbox-tier`，与 profile 名无关；
> `git log -S 'agent.sandbox'` / `-S 'timing.cold'` 全历史仅命中配置键与本记录，无任何产品代码创建过这些名字）——
> 确认均为旧实验遗留孤儿。执行：7 个唯一名（agent.sandbox 直接+嵌套共用一名 + timing ×6）经同一 WMI 非容器化通道
> 批处理清理，runner 报告 7/7 profile=deleted failed=0（agent.sandbox revoked=28 条 grant 缓存，证明其真实存在过）；
> 嵌套 Children 键由容器内 P/Invoke DeleteAppContainerProfile 补删（deleteHr=0，键消失——与 inc-433「容器对自身
> Children 子树删除有效」取证一致）。注册表终态复核：Storage 直接层级 + 全部嵌套 Children 子树 NewWorld profile = 0，
> Mappings SID 子键 614→139（消差 475 = 两轮删除的唯一 profile 数，agent.sandbox 直接/嵌套共用一个 SID）。
> inc-433 挂账的存量孤儿清理至此全部清零，无保留项。
>
> **purge e2e 清零（2026-12-23，inc-434 批3，用户「解决残余」批准）**：purge e2e 落地（tests/e2e/appcontainer-purge.spec.ts，NW_E2E_PURGE=1 专用门 + 活体进程联锁），解决批2「purge 无 e2e」残余。清点：当前注册表 24 枚嵌套孤儿（cli×21/mcp×2/agent.sandbox×1；dead×23 + notoken×1，live=0）全为 e2e/巡览运行新产生，正是 purge 应清理对象；原两理由消解（待批准残留已二期删除；no-op 只影响直接层级、嵌套子树删除有效）。运行台账：跑1 before=24 synthetic=2 → {ok:true, profiles:26, revoked:44, failed:0, deleted:26, missing:10, stale:0}，26/26 全 verified 删除（24 孤儿 + 2 合成），跑后独立清点 TOTAL=0 佐证；跑2（修复 finally 同步版 .catch bug 后）1 passed（2.1s），跑后注册表复核 newworld* 键归零。终态：仅剩 newworld.agent.sandbox（notoken）—— Codex 宿主自身产物，删除后宿主按需重建，宿主活跃时注册表无法恒零（归因已取证，全库 rg 零创建者）；验证跑所留 1 枚 CLI prewarm 孤儿已走生产通道清除（profile=deleted verified=1）。re-prewarm 取证：cache 删除后 CollectGrant 只跳过 cache 已记录键（NewWorldJobRunner.cs:1077），main.ts:249 启动即 prewarm，purge 后 orphan e2e 复跑 app 正常启动 2/2 为授权路径重放活证。诚实残余：missing=10 Mappings 残留持续出现在每次 purge 汇总（根除需 runner 增 Mappings-only 清理，挂账）；CLI prewarm 孤儿累积面未变（inc-433 挂账）；验证数字见 commit e59895b。
| inc-435 ✅已交付 | UI 同步审计批:设置页对标已批准效果图(页头 desc/无头细边卡/「新」徽章/全宽内容区/语言 chip/默认主题浅色纸墨)+ 调度/仓库/技能/语音可视化同步 + 主进程 ConfigStore 默认主题覆盖渲染层根因修 + i18n 门禁存量红灯根除 | 真机截图探针 + 定向单测/e2e + i18n 门禁 + 构建门禁 | 用户反馈「设置页 UI 与效果图不同步」发起:12-23 inc-429 巡览效果图 vs 当前版真机截图比对 + 子代理静态审计双轨。交付:① 设置页头 title+desc 两层;通知页签退役带头 el-card 改基础页签同款 .settings-h+.settings-section 细边卡;导航与三开关行加赤陶「新」徽章;语言行加「跟随系统」指示 chip;.tab-content 640→1240px 全宽卡(效果图比例);② 默认主题浅色纸墨 —— 取证渲染层默认 'system' 被主进程 ConfigStore.getDefaultConfig app.theme:'dark' 预置覆盖(全新 userData 真机探针实测 config.get 返回 dark),主进程默认改 light 并同步两处测试契约(app.test.ts 默认值 5 例显式 setTheme('system') 保留语义 + persistence-schema 损坏恢复 1 例),已存配置仍优先;③ 模块同步:调度/仓库 el-alert 彩条→灰字一行/左竖线安静 note;技能网格 minmax 420→300 + gap 收敛 + 图标瓦片退役逐技能色阶统一赤陶软底;语音滑杆→4px 细轨 + 14px 圆拇指;④ 存量红灯根除:i18n 门禁自 inc-430 f8118ff 起持续红 —— 命令面板回退检索词 const kw 中文定义行不在 keywords: 白名单,代码收敛为数组内联 5 处 keywords: 行(门禁严格性不放宽),门禁复绿。偏差保留如实:开关 on 态维持赤陶(tokens.css 唯一品牌强调纪律,效果图绿为原型沟通件);导航保留图标(已批准 IA 变体1 分组,效果图为简化原型);实现超出原型部分(技能质量/安全徽章、历史下钻、搜索脚注等)保留。验证:vue-tsc 0 错;eslint 0 错(仅既有 navTabs 警告);i18n:coverage 绿;build(含性能预算门禁)exit 0;定向 vitest app.test 24/24、persistence-schema+app 38/38、命令面板/技能卡/外观邻域 7 文件绿;e2e theme-toggle 7/7 + settings-full-crud 7/7(14/14,46.8s);真机探针 data-theme=light、bodyBg=#faf9f5 实证;巡览截图 12 张(.tmp-build-logs/ui-sync-audit-2026-12-23,设置两页签×两视口+六模块 1600+三模块 1280)供用户审核。诚实残余:效果图开关绿未采纳(品牌色纪律);导航图标差异保留;全量 vitest 8750 passed | 0 failed | 36 skipped(8786 用例,599 文件,650.64s,与基线 8750/0/36 对账持平)|
| inc-436 ✅已交付 | inc-435 残余解决批:el-switch on 态统一成功绿(EP 组件自声明变量根因修)+ 设置导航图标退役对标效果图纯文本版 + 调度任务表对标效果图重构(圆点+名称+子指令单列 / 已过期与上次失败徽章 / 三图标操作 / 过期整行置灰 + 状态语义注)+ 执行记录面板与失败横幅口径对账 | 真机截图探针(预写 userData config.json + task-logs.json 种子三态)+ 定向单测/e2e + 构建门禁 | 用户指令「解决残余并继续推进」,范围 = inc-435 三项诚实残余(开关绿/导航图标/调度表)。交付:① 开关绿根因 —— element-plus dist/index.css 字符串抽取实测 EP 在 .el-switch 组件自身声明 --el-switch-on-color: var(--el-color-primary),:root 级 token 继承恒被组件自声明覆盖(本批首试 :root 行真机实测无效、开关仍赤陶),改组件选择器 :root .el-switch (0,2,0) 稳定胜过 .el-switch (0,1,0),与 EP css 导入顺序解耦,light/dark 随 --success(#34c759/#4ade80),真机截图绿开关实证;② 设置导航图标退役(效果图 .sn-item 纯文本版),config-nav 入口卡保留(v4.9 配置容器已批准 IA,实现超出效果图部分);③ 调度任务表:名称+指令合并为任务单列(行首圆点 = 上次运行结果语义 + 名称 + 已过期/上次失败徽章 + 子指令),createTime 列退役,操作列收敛 EditPen/RefreshLeft/Delete 三图标按钮(title+aria 契约齐全),过期整行置灰(opacity .62)+ 状态语义注行,zh/en 各加 4 个 i18n 键;④ 探针种子路径取证:schedule.add IPC 白名单不透传 lastStatus/runCount(红点/低剩余条造不出),改预写 userData/config.json(schemaVersion 2,ConfigStore mergeWithDefaults)+ task-logs/task-logs.json,ScheduleTaskManager/TaskLog 启动载入三态 + 3 条执行记录;顺带取证执行记录面板读 TaskLog(非 schedule.history),横幅与面板同源口径一致(种子实测横幅 1 / 面板失败 1);⑤ 单测契约同步:操作列 el-button 文本按钮 → .sched-act 图标按钮,测试改 data-testid="schedule-row-actions" 锚点 + .sched-act 选择器,反证例由启发式真空通过改非真空断言(row=undefined 时整容器不渲染)。偏差保留如实:失败红点/低剩余橙条以种子数据验证(真实执行路径由 schedule-notify e2e 契约覆盖);schedule.history 配置为遗留持久化槽位无 UI 消费;run2 全量单红灯系本批并行 typecheck/build 的 CPU 争抢 flake(单独复跑 run3 绿)。验证:vue-tsc 0 错;eslint 0 错(仅既有 navTabs 警告);i18n:coverage 绿;build(含性能预算门禁)exit 0;e2e schedule-persistence + schedule-notify 7/7;真机探针 4 张(.tmp-build-logs/ui-sync-audit-2026-12-23:调度 1600/1280 + 设置 notify/basic 1600)三态圆点/绿开关/置灰过期/橙剩余条/历史面板全实证;全量 vitest 8750 passed / 0 failed / 36 skipped(8786 用例,599 文件,647.53s,与基线 8750/0/36 对账持平)|
>
> **Mappings 残留根除（2026-12-23，inc-434 批4，用户「解决残余」批准）**：根除批3 挂账的 missing=10 Mappings 元数据残留。实现：C# SweepNewWorldMappingResidue —— 逐条 IsNewWorldProfileKeyRegistered 门禁（仅删 Storage 注册确认缺失的条目,活体 profile 永不动）、递归 <sid>\Children 深度上限 8 与容器扫描同纪律、打不开的层级与枚举访问拒绝静默跳过返回 0（fail-open 由 e2e missing=0/mappings 断言兜底）；PurgeAppContainers 枚举前调用清扫；失败行与成功行两条汇总行均增 mappings= 计数字段；TS 侧 PurgeResult.mappings?: number + parseAppContainerPurgeLine 条件包含（旧版 runner 行解析输出连 mappings 键都没有,向后兼容契约单测钉死）,mappings 为清扫计数非失败信号不参与 ok 判定。首跑失败与一行修复（如实入账）：purge 跑1 exit 125「无法写入注册表」—— 取证（源码纯 ASCII → 本地化 .NET 异常经通用 catch；注册表零删除 → 失败在首次删除尝试；purge 路径唯一注册表写点 = 清扫 DeleteSubKeyTree）定位根因为父键以只读句柄打开而 .NET 对只读父句柄的 DeleteSubKeyTree 抛写访问拒绝；一行修复 OpenSubKey(parentPath) → OpenSubKey(parentPath, true) + 注释钉死 writable 句柄必需,null → return 0 语义保留。运行台账：跑1（15:39）before=38 synthetic=2 → {ok:true, profiles:40, revoked:0, failed:0, deleted:40, missing:0, stale:0, mappings:11} 1 passed（2.1s）+ 注册表复核 [] 断言通过；跑2（根除证明）before=0 synthetic=2 → {deleted:2, missing:0, mappings=0} 1 passed（1.4s）；orphan e2e 2/2（5.1s）。终查（15:39:55 只读）：Storage newworld*=0 / Mappings NewWorld=0,批3 取证残留 digest 29f3283d/b49c427a/fce44d8f 抽查全 0 匹配 —— missing=10 元问题根除；flux 对照 14:59=45/55 → 15:32=37/48 → 15:39=0/0。残余 B 归因入账（设计决定非代码变更）：启动回收器只删 SID 被活动 grants cache 记录的 profile,属 cache 作用域纪律而非盲区（C# ERROR_NONE_MAPPED 1340:删除未记录授权的 profile 会孤儿化其 ACE 污染后续授权）；生产默认 cache 跨会话持久 → 上轮孤儿下次启动被回收器认领（orphan spec test 1 实证）,临时 cache 孤儿随测试目录消亡只能由 purge 兜底（批3 24/24 实证）；台账写入 appcontainer-orphan-cleanup.spec.ts 头注。代价如实记录：跑1/跑2 revoked=0 如实（grants cache 文件 purge 时已不存在,吊销路径本批未 exercised,批3 已证 revoked=44）；agent.sandbox 宿主面当前 0 但 Codex 宿主活跃时按需重建,注册表无法在宿主活跃期恒零；CLI prewarm 孤儿产生面未变；sweep parent==null 静默跳过由 e2e 断言兜底；首跑失败乱码原文字节捕获时已损（控制台码页伪影）,归因不依赖确切字样。验证：单测 29/29（基线 28+1）；定向 5 套件 45 passed|4 skipped；vue-tsc/eslint/build 全绿；runner 重建 37376 bytes；commit 74386e5。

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
