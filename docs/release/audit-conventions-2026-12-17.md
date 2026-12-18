# New World 项目规范性审计（2026-12-17）

> 审计范围：工程质量门禁、仓库卫生、代码结构、i18n、CI/CD、文档规范、依赖治理。
> 审计方式：只读实测（所有门禁命令当场重跑），不修改任何生产代码/配置。
> 审计环境：Windows 本机（Node v22.16.0），沙箱内执行 + 一次沙箱外复跑授权。
> 代码基线：master `949c8db`（inc-411，2026-12-17），工作树干净（仅 `?? .claude/` 未跟踪）。

## 1. 总体评价

**规范化程度高，门禁体系与证据文化超过多数开源项目惯例；主要短板集中在凭据管理（P0）、文档口径漂移（README/CHANGELOG）、i18n 覆盖率与两处 CI 盲区。**

评分印象：A-（8.5/10）。扣分项：remote URL 明文凭据、README 关键口径过时、CHANGELOG 双 `[Unreleased]` 且四个月未切版、web-e2e 未进 CI、i18n 迁移不完整。加分项见第 5 节。

## 2. 门禁实测结果（2026-12-17 当场重跑）

| 门禁 | 命令 | 结果 | 耗时 |
| --- | --- | --- | --- |
| ESLint 全量 | `node node_modules/eslint/bin/eslint.js .` | ✅ 0 error / 0 warning（exit 0） | ~2 min |
| 渲染端类型 | `node node_modules/vue-tsc/bin/vue-tsc.js --noEmit` | ✅ 通过（exit 0，零诊断） | 6.4 s |
| 主进程类型 | `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.node.json` | ✅ 通过（exit 0；composite 增量缓存命中，tsbuildinfo 为今日 10:40 构建产物） | 2.4 s |
| Vitest 全量（沙箱内，含 coverage） | `node node_modules/vitest/vitest.mjs run --coverage` | ⚠️ 8461 passed / **51 failed** / 58 skipped（585 文件），exit 1 | 679 s |
| 失败 20 文件沙箱内复跑（无并行负载） | 同上，仅 20 个失败文件 | ❌ 同样 51 failed → **排除负载噪音** | 81 s |
| 同 20 文件**沙箱外**复跑（经授权） | 同上 | ✅ **20/20 文件通过，191 passed / 2 skipped，exit 0** | 86 s |
| 覆盖率门禁 | `coverage/coverage-summary.json`（今日 09:30 全量 coverage run，与 inc-411 提交数字逐位一致） | ✅ statements 73.26 / branches 69.66 / functions 66.69 / lines 74.6，全过阈值（50/68/60/50）；branches 余量仅 1.66pp | — |
| 构建产物 | `dist/`、`dist-electron/`、`release/`（今日 10:40–10:41） | ✅ exe 143,983,065 B + blockmap + latest.yml + SHA256SUMS.txt（`ce65a9…4c72`）齐全 | — |

日志证据：`.tmp-build-logs/audit-eslint-2026-12-17.log`、`audit-vuetsc-2026-12-17.log`、`audit-tsc-2026-12-17.log`、`audit-vitest-2026-12-17.log`、`audit-vitest-rerun-2026-12-17.log`、`audit-vitest-rerun-escalated-2026-12-17.log`。

### 2.1 Vitest「51 失败」定性：沙箱伪象，非项目缺陷

三条独立证据链：

1. **失败域全部落在沙箱受限操作上**：20 个失败文件分三类——MCP 集成（10 文件，全部报 `AppContainer preparation failed: NW_JOB_ERROR … HRESULT:0x80070002`）、Windows 隔离/输入（5 文件，AppContainer/Job Object/前台窗口，其中 `windows-input-runner` 报 "no foreground window is available"）、需 spawn 子进程或网络的单测（5 文件 + `mcp-third-party-*` 需 npm 下载）。沙箱内 `npm` 本身即报 `EPERM: lstat C:\Users\Administrator`，网络套接字同样被拒。
2. **同代码今晨全绿**：工作树自 inc-411（今晨提交）后零改动；09:30 `coverage-summary.json` 的覆盖率四项与 inc-411 提交宣称逐位一致（statements 73.26 / branches 69.66 / functions 66.69 / lines 74.6），该提交同时宣称当晨全量 8533 passed / 1 failed（MCP legacy SSE flaky，单跑 4/4 过）/ 36 skipped。
3. **沙箱外复跑全过**：同一批 20 文件、同一命令，沙箱外 20/20 通过（191p/2s）。

结论：本机测试套件实际为绿；51 个失败是审计沙箱拦截 AppContainer/ACL/前台窗口/网络所致。**但这暴露一个真实的工程事实：这些测试离开完整权限环境即批量红，CI（三平台干净 runner）是其唯一权威口径**——与 inc-402/405 的历史结论一致。

## 3. 问题清单

### P0（立即处置）

**P0-1 git remote URL 内嵌明文 GitHub PAT（凭据泄露面）**
- 证据：`git remote -v` → `origin https://x-access-token:ghp_****@github.com/chichengzibu/newworld.git`（fetch/push 两条均含完整 36 字符 token；本报告不复现原文，见 `.git/config`）。
- 影响：任何能读到该目录 `.git/config` 的人/进程（备份、压缩分发、截图、其他工具）都可获得仓库推送凭据。token 未进 git 历史（`.git/config` 不被跟踪），泄露面限于本机与该目录的流转范围。
- 建议：① 到 GitHub → Settings → Developer settings 立即撤销/轮换该 PAT；② remote 改回干净 URL `https://github.com/chichengzibu/newworld.git`，凭据走 Git Credential Manager；③ 检查该目录是否曾被打包外发。
- 审计纪律：本审计未修改 remote（只读约束），处置需用户执行或授权。

### P1（本迭代内处置）

**P1-1 README 关键口径过时（对外信任文档）**
- 测试口径：README 宣称 Vitest「282 files / 2795 passed / 23 skipped」，实测现为 585 文件 / 8570 例（差 3 倍）。
- 包口径：README 宣称候选包 143,140,491 B / SHA-256 `1354…D5DF`（12-06 构建），今日本地 `release/` 实为 143,983,065 B / `ce65a9…4c72`（`release/SHA256SUMS.txt` 可证）。README 的「该包已重新通过…」系列结论悬挂在旧哈希上。
- 建议：README 只保留稳定口径（版本号、能力边界、签名说明），测试计数/包哈希类易变数据移入 `docs/release/` 当期评估文档并链接之。

**P1-2 CHANGELOG 结构违规 + 四个月未切版**
- 两个 `## [Unreleased]` 标题并存（`[Unreleased] - 2026-12-05` 与 `[Unreleased] - 2026-10-25`），违反 Keep a Changelog「唯一 Unreleased」惯例。
- 最新版本头 `[4.5.0-alpha]` 停在 2026-08-06；其后约四个月的迭代（仓库累计 909 commits，最新提交已到 inc-411）全部堆在 Unreleased 段（该文件已 394 KB）。
- 建议：合并双 Unreleased；按发布节奏切版（哪怕内部 alpha 也切 `4.5.0-alpha.1` 式快照节）；单条目控制在数行内，细节移交 docs/release 调研报告（仓库已有此文化，CHANGELOG 却在反向膨胀）。

**P1-3 i18n 迁移不完整，产品信号混合**
- 实测：含中文的 59 个 `.vue` 中 **40 个零 `useI18n` 调用**，包括核心组件 ChatSidebar、ToolCallCard、ThinkingBlock、ArtifactPanel、CommandPalette、AppLayout、TitleBar、BrowserPanel、McpServerCard 等；`src/router/index.ts` 的 `meta.title` 亦硬编码中文（进入 `document.title`）。
- 另一面：`src/locales/en-US.ts`（56 KB）+ 构建期 AST 预编译管线（ADR-0002）+ `i18n-switch.spec.ts` e2e 均已就位——基础设施完备但覆盖率不足一半。
- 产品定位（README：「中文桌面 Agent」）与双语基建信号冲突。建议明确决策：要么把 en-US 降为实验性并在 UI 标注，要么列迁移 backlog 按页面收敛（inc-410/411 提交已自认「目录标题硬编码中文随面板 i18n 一并迁移」，宜升格为正式排期）。

**P1-4 CI 盲区：web 渲染 e2e 三文件从未进门禁**
- `vitest.e2e.config.ts` 显式纳入 `tests/e2e/routes-render.test.ts`、`nova-search.e2e.test.ts`、`nova-voice.e2e.test.ts`（纯前端 vite + chromium），仅由本地 `npm run test:e2e` 触发。
- `scripts/e2e-ci.mjs` 只 spawn Playwright CLI（Electron 套件）；ci.yml 的 e2e 步骤不含 web e2e。三文件最近改动 2026-10-20/11-27，此后无 CI 验证。
- 建议：ci.yml 增加一步 `npm run test:e2e`（ubuntu 即可，chromium 已装），或明确宣布退役这三文件并删除。

### P2（排期处置）

**P2-1 `tsconfig.node.json` include 指向不存在的 `vite.config.ts`**（实为 `vite.config.mts`）→ tsc 静默忽略该条目，`vite.config.mts` 不被任何类型门禁覆盖（tsconfig.json 仅 include `src/**`）。改 include 为 `vite.config.*.mts` 即修复。
**P2-2 `package.json` 无 `engines` 字段**：依赖树已要求 node>=22（ci.yml inc-401 注释）、CI 钉 22，但本地旧 Node 无警告。补 `"engines": { "node": ">=22" }`。
**P2-3 死脚本**：`ohos:sync` / `ohos:build` 指向不存在的 `ohos/scripts/*.mjs`（`ohos/` 目录不存在）。删除或补目录。
**P2-4 release.yml 小毛病**：步骤名「Setup Node.js 20」与实际 `node-version: '22'` 不符；matrix 用 `macos-13` 旧标签（GitHub 已逐步退役旧标签，需核实是否仍能调度）。
**P2-5 CI lint 步骤带 `--fix` 且不校验 diff**：`npm run lint` = `eslint . --fix`，CI 中若发生自动修复会静默通过（修复内容被丢弃）。当前本地 0 问题所以是 no-op，建议 CI 用无 `--fix` 口径或 fix 后加 `git diff --exit-code`。
**P2-6 commit subject 过长**：单行 2000+ 字符（inc-411 主题即一整段），`git log --oneline` 不可读。惯例应为 ≤72 字符 subject + 正文详述。编号体系本身很好（近 40 提交 36 个带 inc-NNN，编号连续至 411）。
**P2-7 `.claude/settings.local.json` 未跟踪也未 ignore**：建议 `.gitignore` 加 `.claude/settings.local.json`（机器本地配置，含大量一次性 Bash 授权，不具团队共享价值）。
**P2-8 eslint 规则放宽面大且无补偿性强制**：`no-explicit-any: off`、`ban-ts-comment: off`、`vue/no-v-html: off`（全局）——v-html 的 XSS 防线完全依赖 DOMPurify 调用点自觉（inc-65 模式），lint 层无强制。可接受，但建议对 `v-html` 增加「必须经过 sanitize 管道」的自定义规则或至少 CODEOWNERS 级 review 约定。
**P2-9 巨型文件持续 fattening**：`src/views/ImManagement.vue` 167.5 KB、`electron/ipc/channelRegistry.ts` 121.4 KB、`src/views/Settings.vue` 91.6 KB、`src/stores/chat.ts` 63.1 KB、`electron/skill/SkillLoader.ts` 61.2 KB、`src/locales/en-US.ts` 55.4 KB。测试侧同样有 90 KB 级单文件（ImManagement.test.ts）。建议按域拆分排期（仓库已有 cluster 拆分先例：inc-93~97、inc-135~138）。
**P2-10 磁盘残留 ~2.1 GB**（全部已 ignore、不入库，仅占盘）：`release.bak-*` ×2 = 1.33 GB、`release/` 664 MB、`coverage/` 27 MB、`.tmp-mcp-matrix/` 37 MB、`.tmp-build-logs/` 15 MB、`dist*.bak-*` ×4 ≈ 13 MB。可安全清理（`.tmp-build-logs` 建议留最新证据）。本审计未删除任何文件。
**P2-11 `.gitignore`/eslint 配置重复条目**：`.tmp-nova-shots/`、`e2e-screenshots/`、`release.bak-*/` 各出现 2 次；`eslint.config.js` ignores 中 `dist.bak-*/**` 重复。纯 cosmetic。
**P2-12 `.github` 无 issue/PR 模板之外的协作配置**：无 CODEOWNERS、无 issue templates（仅 PULL_REQUEST_TEMPLATE.md）。单人团队可接受，协作扩大前补。

### 离线不可验证项（诚实声明）

- `npm audit`：沙箱无网络，未能实测。历史证据 `.tmp-build-logs/audit-prod.json`（2026-12-05）显示生产面 0 漏洞、`audit-all.json` 仅 dev/build 链 moderate，与 ADR-0004 基线一致；CI 有双门禁兜底（全树 `--audit-level=high` 硬失败 + 生产面 `--omit=dev` 零漏洞），且 inc-409 刚修过 semver ReDoS 时间炸弹，治理机制在线。
- `macos-13` 标签是否仍被 GitHub Actions 调度：离线无法核实。
- 远端 GitHub 仓库状态（branch protection、Release 页面哈希与本地是否一致）：未核实（且按用户指示暂不推送）。

## 4. 结构与卫生实测数据

- 仓库历史：909 commits（2026-05-07 → 2026-12-17，7 个月+），近 40 提交 36 个带 `(inc-NNN)` 编号，编号连续无跳号。
- 跟踪文件分布：tests 664 / electron 502 / docs 245 / src 142 / scripts 52 / resources 15。
- 源码:测试文件比 ≈ 625:664 ≈ 1:1.06；单测 534 文件 + 集成 51 + Playwright e2e 58 spec + web e2e 3。
- `electron/` 主进程按 30 个领域目录组织（agent/automation/browser/channel/chat/computeruse/connector/contracts/core/git/hermes/insight/ipc/learning/llm/mcp/models/openclaw/permissions/platform/plugin/preload/runtime/sandbox/skill/task/types/utils），职责边界清晰。
- 构建产物误跟踪：`git ls-files` 中 exe/asar/zip/blockmap = 0 ✅。`resources/git-runtime.cjs`（613 KB）为**有意**跟踪的随包运行时（build.mjs 第 313 步再生成），非违规。
- TODO/FIXME/HACK 全仓仅 6 处且全在 tests/ ✅（生产代码零残留，罕见的卫生水平）。
- `.gitignore` 治理成熟：几乎每条都有「为什么」注释（inc-401 dev/ 锚定、M3-F release.bak、M4-L scripts/.tmp 等），覆盖所有已知残留模式。
- 文档体系：ADR 0001–0005 编号连续、索引含状态/日期/superseded 规则；docs/release 222 份调研/验收文档（每迭代一调研一证据 JSON 的文化）；docs/site 有用户指南+架构文档；docs/security、docs/core、docs/memory、docs/perf 各就各位。
- 依赖治理：lockfileVersion 3 与 packageManager npm@11.7.0 一致；overrides 17 条全部可追溯到提交记录中的审计动机（semver ReDoS、minimatch、archiver 钉版等）；依赖选型均为主流包，无可疑/仿冒名称。`npm ls --all` 结构门禁在 CI。
- CI 门禁面（ci.yml）：三平台矩阵 × {npm 版本钉扎、npm ls、双 audit、tsc、vue-tsc、eslint、vitest+coverage 阈值、build、smoke、CSP 指令级语义校验、sandbox selfcheck、全量 Playwright e2e（ubuntu xvfb / windows 钉窗口尺寸）、失败工件上传} + 夜间真实模型 e2e（Ollama qwen3.5:9b final-acceptance）+ perf 基线采集。每个历史修复都在步骤旁留了根因注释——门禁演化本身被文档化。
- release.yml：SignPath 签名条件化（未配置自动跳过不阻塞）、SHA256SUMS 生成、prerelease 判定、alpha/beta/rc 不走 stable 通道——发布工程纪律好。

## 5. 亮点（值得保持，勿在重构中丢掉）

1. **证据文化**：每个结论挂测试/日志/JSON 证据路径，「诚实残余」小节主动申报未验证项——这是多数成熟开源项目都不做到的。
2. **门禁演进入可追溯**：ci.yml 内嵌根因注释（inc-401~407），失败→根因→修复→防回退测试的闭环在提交粒度上完整。
3. **对抗性测试矩阵**：prompt 注入、SSRF、zip-slip、ADS、凭据边界等安全域都有专门矩阵测试（inc-146~158、186~194 等编号可查）。
4. **测试稳定性基建**：waitForEvent 条件等待原语集中化（inc-401）、跨平台可移植性系统修复（inc-402）、CSP 语义校验替代 grep（inc-404）。
5. **ADR + 调研文档**决策留痕，防回退注释遍布关键文件（「勿回退」标记在 MEMORY 与源码中双轨）。

## 6. 建议清单（按优先级）

1. 【P0，今天】撤销并轮换 remote URL 中的 GitHub PAT，remote 改干净 URL + 凭据管理器（见 P0-1）。
2. 【P1，本迭代】README 口径瘦身：易变数据（测试计数/包哈希）移出 README，链接当期评估文档（P1-1）。
3. 【P1，本迭代】CHANGELOG 合并双 Unreleased、切版、条目限长（P1-2）。
4. 【P1】明确 i18n 产品决策并立迁移 backlog 或降级 en-US 标注（P1-3）。
5. 【P1】web e2e 三文件进 CI 或正式退役（P1-4）。
6. 【P2，顺手】tsconfig include 改 `vite.config.*.mts`；补 `engines`；删 ohos 死脚本；`.claude/settings.local.json` 进 .gitignore；修 release.yml 步骤名与 macos 标签；CI lint 去 `--fix` 或加 diff 校验。
7. 【P2，排期】ImManagement.vue / Settings.vue / channelRegistry.ts 拆分；CHANGELOG/提交 subject 长度规范写入 CONTRIBUTING（docs/site/contributing.md 已存在，可承载）。
8. 【卫生】磁盘清理 ~2.1 GB 构建残留（保留最新证据文件）。

---

*审计执行：conventions_audit 子代理（只读；唯一写入为本报告与 `.tmp-build-logs/audit-*-2026-12-17.log` 六个门禁日志）。沙箱外复跑经用户授权，仅执行项目自带 vitest。*
