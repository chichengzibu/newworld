# New World Release Checklist

> **强制**: v3.0.0 GA 时漏掉了 `npm run build` 这一步,导致主导航 broken 还能 release。
> 从 v3.0.1 起,**未走完本 checklist 全部步骤,不允许打 tag**。

## 适用版本

任何 `npm version [major|minor|patch]` 之前必须走完本 checklist。

## Checklist(10 步全部必过)

### 1. Lint 干净

```bash
npm run lint
```

**通过标准**: 0 errors, 0 warnings  
**当前基线**: 0 errors / 0 warnings（2026-12-05）
**失败处理**: ESLint 自带 `--fix`,部分规则可自动修。剩余手改。

### 2. TypeScript 类型干净

```bash
npx vue-tsc --noEmit
npx tsc --noEmit -p tsconfig.node.json
```

**通过标准**: 两个都 exit 0,0 errors  
**失败处理**: 不能用 `// @ts-ignore` 绕过,要真修。

### 3. 单元测试全过

```bash
npm test
```

**通过标准**: 0 failed；skip 必须是明确的环境或外部服务门禁
**当前基线**: 423 test files（421 passed + 2 skipped）/ 5030 passed / 31 skipped（环境或外部服务门禁），全量 0 failed（2026-12-10，约 438 秒，全量实测；在前次实测口径上新增 inc-110 记忆语义归并 v2 + 演化链接线 26 例（纯函数 18 + 适配器 5 + 调度器 3），更早口径含 inc-102 ErrorLedger 测试目录清理守卫、inc-103~106 Chat/Settings 视图五簇拆分聚焦单测 +58、inc-107 第三方 MCP 兼容矩阵 time-mcp 1.0.6 真实 server 8 例；在 2026-12-06 基线上追加 secureJsonStore 共享 helper 11 个直接单测、Windows 自定义 stdio MCP node entry shim 6 个单测、真实第三方 MCP server 全链路集成 4 项、MCP crash 状态上报 4 单测、shim realpath 扩展 2 单测、4 真实 server 跨 server 故障矩阵 5 项、MCP 分页发现 8 单测与 SDK fixture 分页/elicitation/sampling 真实往返 5 项、会话全文检索排序/摘要 11 单测与 chat store 防抖/过期响应守卫回归、模型路由探测回流/路由历史/确定性排除 9 单测、自动故障转移幂等重试契约与故障转移回归 10 单测、截图问答故障转移与幂等重试 4 单测、插件进程沙箱与故障隔离 46 单测/集成测试（协议 fail-closed 校验 / 真实子进程运行时全链路含 Windows Job Object 真实限额路径 / 宿主沙箱集成 / 管理器崩溃持久化与不自动复活）、观测看板与失败归因 28 个单测/组件测试、插件 SDK 74 个单测、ZIP 安装器 11 个单测与管理面板 13 个组件测试（清单校验/SDK 契约/工具适配器/宿主生命周期/管理器持久化/设置页插件面板/zip 导入安装分支）、用户 Office 模板目录 20 个单测/集成测试（清单 fail-closed/目录生命周期/统一解析/docx 真实字体落地/动态 schema）、Office 模板管理面板 10 个组件测试（三组渲染/主题预览/删除确认与取消/重新扫描/API 缺失）、OOXML 母版导入 29 个单测（纯解析映射口径/id 派生确定性/容器预算与解压炸弹拦截/目录服务全链路/真实 pptxgenjs 与 exceljs 生成物导回/清单 schema 扩展）与母版导入 UI 5 个组件测试（导入成功/取消/失败/格式徽章/删除确认口径）、观测趋势告警 26 个纯函数单测 + 11 个服务层测试（五条规则触发/抑制/冷却/禁用/新鲜度/存储 fail-closed/视图形状/start-stop）与看板告警区块 4 个组件测试、IPC channel registry v1 守卫 4 个测试（通道值唯一性/preload 字面量对应/handler 全走常量无残留/双向集合一致）；包含 Windows 单显示器前台 Computer Use、模型失败冷却/延迟反馈、本机无密钥兼容端点路由、原生 Ollama `/api/chat`、`num_ctx=8192`、关闭 thinking、上下文窗口与 UI 预算一致、真实 Agent 运行指标账本、私有技能仓库结构化失败、HTTPS/索引/相对 `zipUrl`/签名格式边界、打包态公钥失败关闭、自定义源仓库分支一致性、D5 关键帧视觉理解、真实草稿落盘与单次签名、技能签名/版本跨重启恢复、技能 ZIP 路径与资源预算、代理重定向逐跳校验、D1 结构化失败与完整截图进入聊天、录屏权限在 invoke/schedule 双路径生效、SkillRuntime 显式失败守卫、WebContainer/D2-Prime 失败关闭、D3 查询/送达分离、Agent dispatch 异常失败关闭、Jupyter 不可用失败关闭和 Docker 探测器确定性单测回归、P1-11 持久化维护性 ZIP 中央目录解析器 21 个单测（JSZip 容器 / 手工中央目录 / ZIP64 哨兵与额外字段 / 炸弹声明 / 截断损坏 / 带注释 EOCD / `../` 名对齐 / 非法输入）与旧版明文迁移统一协议 6 个单测（三态结果 / 顺序契约 / 失败保留原件；备份预算与 Office 母版导入改走纯解析器，LLM / IM 迁移胶水收敛为单一协议，既有备份 / 母版导入 / LLM / IM store 回归原样通过）、run checkpoint 更严故障矩阵与并发恢复硬化 9 个单元/集成测试（部分完成工具组复用+单次执行、混合组 started 副作用阻断、checkpoint 钩子全量异常吞噬、压缩写盘失败不截断事件流、损坏行 skippedCorrupt 计数、“至少一次”完整窗口副作用恰好一次、并发重复恢复在途锁拦截、失败重试不消耗 checkpoint、恢复成功后新 run 兜底）、Computer Use 密码框与安全桌面阻断 7 个单元/集成测试（真实 WinForms 密码框 inspect 标记 focusPasswordField、审批前拒绝 type/key-press、click 计划保留密码框警告、绕过审批直接执行时二次阻断、Winlogon 安全桌面拒绝、legacy helper 输出兼容、执行期防线透传）、Git 手工冲突解决与 merge --continue/--abort 25 个单元/集成测试（DIRC 未合并索引解析器 12 个含真实冲突仓库索引、冲突报告/状态标签/进行中守卫/continue/commit 收口/abort 与部分暂存拒绝/UD 变体/损坏状态端到端 13 个）、Git remote show/rename 6 个单元测试（show 的 URL/跟踪/upstream 形态、rename 的配置+跟踪 refs+upstream 全量迁移与无跟踪 ref 变体、非法参数与撞名拒绝、prune 显式拒绝）、preload 模块拆分守卫 5 个单元测试（入口 39 命名空间组合保原顺序/模块归属与入口引用/入口无实现/channels 唯一来源/39 类型穷尽）、remote prune 6 个单元测试（resolver 路由与其他 remote 子命令留在本地、清理过期跟踪 refs 并保留存活分支与 HEAD、dry-run 不删除、无过期项时零删除、参数校验网络前失败关闭）、ChatManager run 恢复簇拆分 RunRecoveryCoordinator 20 个单元测试（checkpoint 目录解析与降级告警/活跃 run 判定含后置注册与异常吞噬/钩子首条 sweep 与后续 append 不重复清扫/会话过滤并排除活跃与 finalized/快照四重 null 守卫/resumed 与 abandoned 写入口径）、ChatManager 学习信号簇拆分 LearningSignalCoordinator 11 个单元测试（提炼降级告警/技能反哺确定性 id 与双路失败静默/类别归一口径/轨迹观察 ok/partial/fail/无工具形态/观察端抛错吞噬红线）、ChatManager 技能对照实验簇拆分 SkillTrialCoordinator 13 个直接单测（试验模型选择四形态/变体执行全链路含 finally 清理/repeats 封顶/裁判门禁三态与无 provider 如实说明/getJudgeTrust 三形态）、Chat.vue Markdown 渲染管线 markdownRenderer 4 个单测（兜底转义/幂等加载/已注册语言 hljs 高亮/未注册语言 escape 不注入原始 HTML, 真实动态导入不联网）、Settings.vue 备份簇 useBackupManager 12 个单测（格式化边界/列表刷新三态容错/创建透传与 busy 收口/恢复确认门取消零副作用/导入导出与打开目录; 此前仅 Playwright e2e 覆盖）、Chat.vue 滚动簇 useChatScroll.ts 21 个直接单测（虚拟滚动 options 响应式源 / measureRow 收窄 / scrollToBottom 智能判断六分支 / 三个跟随 watch 口径）、SkillsView 技能库簇 useSkillHub.ts 25 个直接单测（搜索 300ms 防抖 / M4-AC 安装确认门 / 来源管理与 allSources 标记口径）、ChatManager 确认门簇 ConfirmationCoordinator.ts 13 个聚焦单测（工具级/计划确认 fail-safe 口径、共用回传回落、riskLevel 分档）、ChatManager 流式响应簇 StreamCoordinator.ts 18 个聚焦单测（真实本地 server 驱动：三 provider 路由 / system 分离 / think 开关与 thinking 广播 / 401/429 固定文案 / 缺 baseUrl 与未知 provider 失败关闭 / abort 用户停止口径 / 连接拒绝透传）；streamOllama 持久化节流缺陷（const 恒 0 + 节流变量串档）已按独立行为增量修复（内容 50ms / thinking 100ms 节流，兜底 flush 口径不变）、ChatManager agent 派发簇 AgentDispatchCoordinator.ts 17 个聚焦单测（no-agent/run-active 失败关闭、成功路径全契约、确认桥接计数、事件聚合与 artifacts、failed/stub 留痕、异常回落、checkpoint 恢复）、ChatManager 任务管道簇 TaskPipelineCoordinator.ts 11 个聚焦单测（safe 门失败关闭、未生成步骤回落、计划确认取消、执行回写与 taskResult、M4-B 学习旁路含 failure 分类、历史排除、结果格式细节、取消落空边缘）、P1-4 视觉轨迹学习 v1 AuditTimeline 动作时间线 13 个单测与 D5 融合 2 例（时间线区块进入草稿、审计读取异常 fail-soft）、记忆使用反馈闭环 v1 MemoryFeedback 6 个存储语义单测与 memory-feedback-loop 接线 12 例（boost/封顶/cool/totalEvents 护栏/core 豁免/boost 先于遗忘、recall 与 memory_read 留痕及异常不阻塞）、趋势告警自定义阈值 v2 TrendAlerts 纯函数 9 例、TrendAlertMonitor 持久化/视图/校验 6 例、看板阈值编辑区组件 3 例、多维下钻 v1 RunBreakdown 纯函数 14 例与账本委托 1 例、看板多维区块组件 3 例、批量套版 v1 batchMerge 纯函数 11 例与 create_artifact_batch 工具 11 例（占位符逐条替换/每条独立成败/同批重名序号区分/参数边界拒绝不落文件/ToolGate 确认预览如实报份数/路径穿越逃不出 workspace）、图片占位 v1 mediaAssets 纯函数 15 例与图片成品集成 9 例（PNG/JPEG 魔数识别与尺寸解析/工作区路径限制与穿越拒绝/超大与非图片拒绝/图片真实落进 docx 媒体字节一致/等比缩放/presentation 如实标注不静默/批量套版逐份嵌入）、日历订阅配置生产化 inc-38（CalendarConfigStore 加密 store 6 例、connector:calendar 脱敏读写/口令合并/连通测试 IPC 3 例、设置页日历面板组件 10 例，冒烟 IPC handler 增至 280）、邮件连接器 IMAP 只读 v1 inc-39（ImapMessage MIME 解析 31 例、ImapClient 协议客户端 21 例、EmailConfigStore 加密 store 8 例、EmailConnector 只读连接器 16 例、connector:email 脱敏读写/口令合并/连通测试 IPC 7 例，preload 入口增至 39 命名空间，冒烟 IPC handler 增至 283）、邮件设置面板与远程指令邮件意图 inc-40（EmailConfigPanel 组件 9 例、D3 邮件意图 3 例，冒烟 IPC handler 不变 283）、连接器只读能力进入 agent 主工具环 inc-41（EmailReadTool 7 例、CalendarReadTool 6 例，ToolGate 登记 read_email/read_calendar 为 auto，冒烟 IPC handler 不变 283）、邮件 SMTP 写入 v1 inc-42（SmtpMessage 14 例、SmtpClient 21 例、SendEmailTool 7 例、send_message 连接器 9 例、smtp 配置归一/IPC 3 例，agent 工具快照 18→19，ToolGate 登记 send_email 为 confirm，冒烟 IPC handler 不变 283）、邮箱面板 SMTP 发送设置 inc-43（组件 3 例，标题/边界文案同步 IMAP 只读 + SMTP 发送真实边界，冒烟 IPC handler 不变 283）、云盘连接器 WebDAV 只读 v1 inc-44（WebDavXml 10 例、WebDavClient 22 例、WebDavConfigStore 8 例、WebDavConnector 13 例，本增量无新增 IPC handler，冒烟 IPC handler 不变 283）、云盘配置生产化 inc-45（connector:webdav 脱敏 IPC 7 例、WebDavConfigPanel 组件 8 例，preload 第 40 命名空间，冒烟 IPC handler 283→286）、云盘 agent 工具环与远程指令云盘意图 inc-46（WebDavReadTool 6 例、D3 云盘意图 3 例，read_webdav_files/read_webdav_file 登记 auto 档位，agent 工具快照 19→21，本增量无新增 IPC handler）、云盘写入路径 v1 inc-47（WebDavClient putFile 6 例、WebDavConnector upload_file 5 例、WebDavWriteTool 8 例，write_webdav_file 登记 confirm 档位，agent 工具快照 21→22，本增量无新增 IPC handler）、GitHub 连接器后端 v1 inc-48（GitHubClient 20 例、GitHubConfigStore 8 例、GitHubConnector 15 例，list_repos/list_issues/get_issue 只读三 verb，本增量无新增 IPC handler）、GitHub 配置生产化 inc-49（connector:github 脱敏 IPC 7 例、GitHubConfigPanel 组件 8 例，preload 第 41 命名空间，冒烟 IPC handler 286→289）、GitHub agent 工具环与远程指令 GitHub 意图 inc-50（GitHubReadTool 8 例、D3 GitHub 意图 3 例，read_github_repos/read_github_issues/read_github_issue 登记 auto 档位，agent 工具快照 22→25，本增量无新增 IPC handler）、GitHub 写入路径 v1 inc-51（GitHubClient createIssue/createIssueComment 13 例、GitHubConnector create_issue/comment_issue 7 例、GitHubWriteTool 8 例，create_github_issue/comment_github_issue 登记 confirm 档位，agent 工具快照 25→27，本增量无新增 IPC handler）、日历时间范围查询与闲忙 v1 inc-52（freeSlots 纯函数 11 例、CalendarConnector list_range/find_free_slot 6 例、CalendarReadTool/CalendarFreeSlotsTool 8 例、D3 闲忙意图 3 例，find_calendar_free_slots 登记 auto 档位，agent 工具快照 27→28，本增量无新增 IPC handler）、邮件搜索 v1 inc-53(buildImapSearchCommand 纯函数 8 例、ImapClient searchMessages 4 例、EmailConnector search_messages 6 例、EmailReadTool search_messages 3 例,read_email action 扩 search_messages,本增量无新增工具与 IPC handler)、邮件附件读取 v1 inc-54(ImapMessage 附件收集 11 例、EmailConnector read_message 附件透出 1 例、EmailReadTool 附件清单格式化 1 例,read_email 无新增工具与 IPC handler)、GitHub PR 读取 v1 inc-55(GitHubClient listPullRequests/getPullRequest 6 例、GitHubConnector list_pulls/get_pull 6 例、read_github_pulls/read_github_pull 6 例、D3 PR 意图 3 例,工具快照 28→30,本增量无新增 IPC handler)、GitHub PR 写入路径 v1 inc-56(GitHubClient setIssueState/mergePullRequest 7 例、GitHubConnector merge_pull/close_pull/reopen_pull 6 例、merge_github_pull/close_github_pull/reopen_github_pull 8 例,工具快照 30→33,本增量无新增 IPC handler)、GitHub issue 关闭/重开 v1 inc-57(GitHubConnector close_issue/reopen_issue 3 例、close_github_issue/reopen_github_issue 4 例,工具快照 33→35,本增量无新增 IPC handler)、邮件附件下载落盘 v1 inc-58(ImapMessage extractAttachment 4 例、EmailConnector download_attachment 4 例、download_email_attachment 工具 7 例,工具快照 35→36,本增量无新增 IPC handler)、发送侧邮件附件 v1 inc-59(SmtpMessage multipart/mixed 组装 4 例、SmtpClient 附件透传 1 例、EmailConnector attachments 纪律 3 例、send_email 附件 4 例,工具快照 36 不变,本增量无新增 IPC handler)、云盘文件删除 v1 inc-60(WebDavClient statFile/deleteFile 5 例、WebDavConnector delete_file 4 例、delete_webdav_file 工具 6 例,工具快照 36→37,本增量无新增 IPC handler)、云盘目录创建 v1 inc-61(WebDavClient mkdir 3 例、WebDavConnector mkdir 3 例、create_webdav_folder 工具 6 例,工具快照 37→38,本增量无新增 IPC handler)、邮件 HTML 正文 v1 inc-62(SmtpMessage multipart/alternative 组装 3 例、SmtpClient html 透传 1 例、EmailConnector html 归一 2 例、send_email html 2 例,工具快照 38 不变,本增量无新增 IPC handler)
**依赖门禁**: 生产面 0 漏洞，完整树 high/critical 为 0；10 个 dev/build-only moderate（GHSA-c6wh-w8c3-cv3g）已于 2026-12-08 完成逐消费者可达性核查并按 ADR-0004 正式接受（glob 在全部消费者中休眠或不可达、Windows 仅 NSIS、上游修复即重评）；`npm ls --all` 必须无 invalid

### 4. 冒烟测试全过

```bash
npm run smoke
```

**通过标准**: 31/31 passed(构建产物 + IPC surface + 配置完整性 + Job Object/Input/Git 运行时探针)
**当前基线**: 31 passed / 0 failed，289 个 `ipcMain.handle` 调用点（2026-12-09 构建产物 smoke 实测）；安装包、更新清单、六资源白名单、Job Object helper、Input helper 和自包含 Git 运行时均通过

### 5. E2E 真 Electron 测试全过(关键)

```bash
npm run build   # 必须先 build
npm run test:e2e:electron
```

**通过标准**: 单 worker 完整集合 0 failed；skip 必须有明确原因(本机有 Electron 桌面环境)
**当前基线**: 217 项 / 196 passed / 21 skipped / 0 failed，耗时 11.9 分钟（2026-12-10；inc-108 将入站面板断言对齐产品现实的 5 个可入站通道——QQ 机器人 Gateway WebSocket 已入 INBOUND_CAPABLE，并把 git 凭据测试的密码框 locator 收窄到编辑器容器内，修复 Email/WebDAV/GitHub 常驻面板引起的 strict mode violation）。`test:e2e:electron` 会先验证并预热本机 `qwen3.5:9b`；模型缺失时在 Playwright 启动前失败，不会产生难以诊断的中途超时。当前候选包内真实 HTTPS 签名投递、重放拒绝、明文降级拒绝、上下文预算显示、自动模型路由、真实聊天、网络恢复、截图问答、MCP 与 checkpoint 恢复均通过。
**跳过**: `d2prime-*.spec.ts` / `d3-feishu.spec.ts` / `insight-trace.spec.ts` 是 placeholder,在 CI 上由 spec 自带的 `test.skip` 处理  
**CI 行为**: GitHub Actions 上 ubuntu-latest runner 跑(已加 hard-fail,见 `.github/workflows/ci.yml`)

### 6. **全量 Build + 产物自检**(堵 v3.0.0 的坑)

```bash
npm run build
```

**通过标准**:
- build 退出码 0
- 产物存在:
  - `dist/index.html` 包含 `unsafe-eval` CSP ← P0-T0.3 守卫
  - `dist/assets/index-*.js` 包含 `ChatDotRound` 等关键图标组件名
- `release/NewWorld-{version}-Setup.exe` 存在且 ≤ 160MB（当前 Windows x64 基线约 136.5MB）
- 当前未签名候选包为 143,140,491 bytes，SHA-256 `1354c3758221e1cbc575373b7c16d925eafafd046dcd4e7693843504ea3ad5df`；`win-input-runner.exe` 为 `b583eefe367feae67a82cb73994ed49e3c8b2bf0df4a9abb76a56f471a0d9ff2`，`win-job-runner.exe` 为 `69eaf56ed2b29f299a24b049fb22c5dd04259ee950280ee0a30e741adf318246`
- 当前最终包已重绑安装器全链：A→B 覆盖/卸载、真实下载更新崩溃回滚、跨 schema、默认目录迁移和官方 v4.3.0 覆盖均记录当前 A `1354...D5DF`；任一证据包哈希与当前安装包再次不一致时，必须重跑后才能勾选公开 beta
- 连续三轮安装升级演练已通过：`npm run release:nsis-repeat-drill`；当前 A `1354...D5DF` 与当前 B `B6CC...C64B` 完成 3 轮 / 6 次 A→B→A 切换 / 7 个数据阶段 / 0 丢失，证据 `.tmp-build-logs/nsis-repeated-upgrade.json`
- 临时目录和安装盘各至少 900 MB；静默低磁盘应返回退出码 `2`，不得留下残缺安装
- 在干净 Win10 VM 上装机,跑 5 分钟,无:
  - 启动崩溃
  - 主导航不可见(看 SideNav 14 项 + 图标)
  - Chat / Settings / Models / Skills 4 个核心页面能正常打开
  - 状态栏显示版本号 + 运行端口

**失败处理**:
- SideNav 不可见 → 检查 `src/main.ts` 是否注册了 `@element-plus/icons-vue`
- 启动崩溃 → 跑 `release/win-unpacked/New World.exe` 看 stderr
- 安装后缺少 `snapshot_blob.bin` / `v8_context_snapshot.bin` / `resources.pak` → 检查 `TEMP/TMP` 可用空间和安装器退出码，禁止只重跑 7z
- 页面空白 → 检查 `index.html` CSP
- `/d1-demo`、`/d2-prime-demo`、`/d3-demo`、`/d5-demo`、`/a5-demo` 是 devOnly 演示路由，生产构建应重定向到 `/chat`；不得把这些页面内的 stub/模拟链路计入正式能力或公测验收

### 7. Office 真实应用矩阵

```bash
npm run office:acceptance
npm run office:acceptance:wps
npm run office:acceptance:microsoft
```

**通过标准**: 6 个 DOCX/XLSX/PPTX 黄金样本全部打开、导出 PDF、逐页非空，应用读回与 PDF 提取都必须包含全部标记；证据必须记录实际 Provider，并覆盖 document / spreadsheet / presentation 三类应用
**当前基线**: WPS 严格门禁 `wps:6` 通过；当前机器没有 Microsoft Office，`office:acceptance:microsoft` 正确失败并写入 `office-render-acceptance-microsoft.json`，不得把 WPS 结果冒充 Microsoft Office
**证据**: `office-render-acceptance.json` / `office-render-acceptance-wps.json` / `office-render-acceptance-microsoft.json`
**公开 beta 门禁**: 必须在装有 Microsoft 365/Office 的真机或 VM 上让 `office:acceptance:microsoft` 通过

### 8. CHANGELOG 同步

- `CHANGELOG.md` 顶部加新版本条目
- `docs/superpowers/retros/` 写 retro(每个 phase 完成时)
- 如果有破坏性变更,`docs/site/user-guide/breaking-changes.md` 加说明

### 9. 公测固定任务基准

```bash
npm run benchmark:public-beta
```

**通过标准**: 60/60 passed，0 failed，0 skipped，0 missing；六类各 10 项
**候选解析**: 默认从 `.tmp-build-logs/build-output.json` 读取当前输出目录，并强制校验 `NewWorld-{version}-Setup.exe` 存在；未 build 时需显式传 `--installer <path>`，找不到候选包直接失败。
**当前基线**: `public-beta-capability-v1` 60/60（52 Vitest + 8 Electron E2E，2026-12-06，当前候选 `1354...D5DF`）
**证据**: `docs/release/public-beta-benchmark.json`
**边界**: 固定任务证据不等同真实用户证据。`AgentRunMetrics` 已记录成功/失败/取消、耗时、审批、工具、token、成本和模型路由，并通过 `insight:agent-runs` 聚合；当前真实完成 run 样本未达到 30 个门槛，不得用 60/60 冒充公测完成时间、人工接管率或长期稳定性

### 10. Soak 长稳

```bash
npm run soak:smoke
npm run soak -- --duration-seconds 28800 --interval-ms 60000
```

**通过标准**: 8 小时运行无 pageerror、renderer crash 或不可恢复退出，证据 `eligibleForEightHourGate=true`
**候选解析**: 默认优先读取 `.tmp-build-logs/build-output.json` 指向的当前 `win-unpacked\New World.exe`；只有该指针不存在时才回退 `release/win-unpacked`。需要测其他构建时显式传 `--executable <path>`。
**当前基线**: 8 小时长稳已通过：28,802.769 秒 / 480 次采样，0 pageerror / 0 console error / 0 renderer crash、无不可恢复退出，`passed=true`、`eligibleForEightHourGate=true`；峰值 working set 672,788 KiB、平均 580,621 KiB。证据 `.tmp-build-logs/soak-8h.json`（目标为当前候选解包程序，SHA-256 `669FA6C3CB65A6BE27163A5F370FAA5778C09C4E3B735AD68C706494DF315633`）。前两轮分别因外部关闭窗口和测试进程被回收中断，均非应用缺陷，证据保留为 `soak-8h-attempt1-*` / `soak-8h-attempt2-*`；此前的 61.232 秒 smoke 证据 `.tmp-build-logs/soak-smoke-final.json` 继续保留
**证据**: `soak-smoke.json` / `soak-samples.jsonl`，正式结果写 `soak.json`

## Tag & Push

```bash
# 1. 确认所有改动已 commit
git status  # 应该干净

# 2. 打 tag
git tag v{version}

# 3. 推送 tag + commit
git push origin master
git push origin v{version}

# 4. 触发 release workflow(自动 build + 上传 GitHub Releases)
# 见 .github/workflows/release.yml(Phase 5 P5-T5.2 待建)
```

## Rollback 流程

如果 release 后发现严重 bug:

```bash
# 1. 从 GitHub Releases 撤回该 release
#    (Settings -> [release] -> Delete this release)

# 2. 删除 tag
git tag -d v{version}
git push origin :refs/tags/v{version}

# 3. 改版本号 patch +1,重新走 checklist
npm version patch
```

## 自动化(目标)

Phase 5 计划:
- `.github/workflows/release.yml` 在 `git push --tags` 时自动跑本 checklist 全部 7 步
- 任一失败,自动在 PR 留评论说明
- 全过后自动发 GitHub Release

## 历史问题登记

| 版本 | 漏检项 | 后果 |
|---|---|---|
| v3.0.0 | `npm run build` 没跑 | 主导航 broken 还叫 GA |
| v2.0.1 | 单元测试覆盖率 0% | 大量 bug 漏到 release |
| v1.x | lint 规则过松 | 技术债堆积到 v2 重构 |

## 维护

每次 release 后:
- 任何新发现的"应该被 checklist 抓住"问题 → 补进对应步骤
- 任何步骤被证明没用 → 删掉
- 保持本文件 ≤ 100 行
