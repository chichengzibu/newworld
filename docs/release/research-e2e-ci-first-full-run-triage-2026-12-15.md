# e2e 全量首跑 20 败八类根因系统修复 —— 调研报告 (inc-405)

日期: 2026-12-15
迭代: inc-405
触发: 用户诉求 —— GitHub 仓库持续推送 run fail 邮件, 每次推送必须解决。

## 一、问题与动机

inc-404 (fda071b) 之后, CI 首次出现 macOS 全绿, 但 ubuntu 与 windows 仍失败, 且失败点都是本次迭代新暴露的:

- ubuntu 在步骤 21 "Playwright e2e - FULL suite (ubuntu, hard-fail)" 失败 —— 这是**全量 e2e 第一次真正在 CI 里跑完**(218 例), 此前只跑过子集, 大量陈旧断言从未被 CI 检验过。
- windows 在步骤 18 "Sandbox selfcheck" 失败 —— 步骤 22 的 windows e2e 因此**从未执行过**, windows 平台的 e2e 属于零覆盖。
- 用户侧表现: 每次 push 后收到 run fail 邮件。不修到绿, 诉求不算完成。

20 个失败散落在 15 个 spec 文件里, 表面症状各异(轮询超时、ReferenceError、strict mode violation、断言计数不符)。逐条盲修风险高, 本迭代的做法是: 先把全部失败按根因聚类, 再按簇修复, 每簇给出代码级证据。

## 二、取证

### 2.1 run 49454266332 (fda071b, push) 作业级事实

| 作业 | 结论 | 失败步骤 |
| --- | --- | --- |
| Build & Test (macos-latest) | success | 无 (e2e 步骤按矩阵设计在 macOS 跳过) |
| Build & Test (ubuntu-latest) | failure | 21: Playwright e2e - FULL suite (hard-fail) |
| Build & Test (windows-latest) | failure | 18: Sandbox selfcheck |
| Nightly real-LLM e2e (Ollama qwen3.5:9b) | skipped | schedule-only |

ubuntu e2e 明细: **20 failed / 22 skipped / 172 passed**, 218 例, 耗时 13.3m。
windows 步骤 18: 脚本自报 "4/7 passed" 且打印软失败回显, 但步骤退出码仍为 1 —— pwsh wrapper 以失败原生命令的 $LASTEXITCODE 退出, ``|| echo`` 不重置它。

20 条失败清单原文固化于 .tmp-build-logs/inc405-ubuntu-failed-tests.txt, 完整日志 .tmp-build-logs/ci-ubuntu-log-inc405.txt (清理前快照已存证据 JSON 引用)。

### 2.2 八类根因聚类

**C1 mock LLM 端口优先级倒置 (9 败)** —— chat-long-conversation L1 / checkpoint-restart / context-meter / goal-mode x2 / learning-loop x2 / mock-llm / verification-chat-virtual D5。
scripts/mock-llm-server.mjs 的端口解析是 `process.env.MOCK_LLM_PORT || process.argv[2]` —— **env 优先于命令行参数**。而 scripts/e2e-ci.mjs 向 Playwright 子进程注入 MOCK_LLM_PORT=11434; 各 spec 自启自己的 mock 实例时显式传 9971/9972/9974/9975/9976, 实际却监听到 11434, 与启动器 mock EADDRINUSE (spawn 用 stdio ignore, 报错静默), spec 随后轮询自己的端口永远等不到服务。9 个失败全部是轮询超时形态, 与代码逻辑无关 —— 一处修复, 九败全消。

**C2 electron-app helper 死分支 (1 败)** —— im-channel-ipc IM4。
tests/e2e/helpers/electron-app.ts:72 调用未定义的 tryGotoByMore —— v4.7 "更多"抽屉的残留: v4.8 抽屉退役时函数定义被删, 调用点漏删。只有走 config 路径的用例会踩中, 抛 ReferenceError。

**C3 strict mode 单复数误用 (1 败)** —— im-inbound-panel。
.inbound-hint 选择器在 5 张入站通道卡片下命中 6 个元素, 测试用单数 .innerText() 触发 Playwright strict mode violation。

**C4 userData 路径只猜 Windows (3 败)** —— restart-persistence RS1/RS3/RS4。
helper findUserDataPath() 只会猜 %APPDATA% 下的 Windows 路径; Linux CI 上 --user-data-dir 标志生效, userData 实际是 freshUserData fixture 目录, 于是去错误的目录找持久化文件。

**C5 keyring 缺失下 fail-open 未分支 (1 败)** —— settings-p7 embedding。
Linux CI 无系统 keyring -> Electron safeStorage 不可用 -> writeSecureJson 按产品文档 fail-open, 明文落盘到 embedding-config.json.enc; 测试无条件断言"加密文件里不含明文 secret", 在 fail-open 分支必然失败。

**C6 ledger schema 版本错配 (1 败)** —— startup-recovery。
spec 种子 startup-recovery.json 用 schemaVersion:1, 但产品 ledger (inc-203) 要求 v2; v1 会被 normalizeState 归一成干净链(崩溃计数清零), 安全模式横幅永不出现。注意 snapshot.json 的 schemaVersion:1 是**正确的**(UpdateRecoveryManager STATE_SCHEMA_VERSION=1), 不能一并改。

**C7 v4.7 IA 断言残留 (4 败)** —— ui-smoke / verification-checklist D1 / verification-checklist M1 / user-view-walkthrough U6。
v4.8 已退役"更多"抽屉, 侧边栏 rail 为 5 图标 (#/chat, #/skills, #/schedule, #/clawhub, #/settings); 旧断言仍钉 4 图标 + nav-more-trigger/panel。参照系: src/components/layout/nav-config.ts (PRIMARY_NAV=3 + BROWSE_NAV=clawhub, 抽屉退役有注释), SideNav.vue, 以及 tests/e2e/all-nav-routes.spec.ts —— 后者已编码 v4.8 且在本次 CI 中通过, 是正确的对照样本。

**C8 pwsh 退出码陷阱 (1 败)** —— ci.yml windows 步骤 18。见 2.1。

**C9 settings-config-nav 计数陈旧 (本地实跑新暴露, 不在 20 败清单内)** —— ui-smoke navigate-through-main-pages 行 72。
commit 2f9e147(12-11) 移除远程控制剧场页后 SETTINGS_LINKS 4→3(nav-config.ts,「配置中心 4→3 入口」), 该提交声称同步 e2e 三件套, 但只改了「配置页不得平铺 rail」的缺席循环, 漏改 `toHaveCount(4)`。此断言在 CI 上**从未被执行** —— 此前该测试总被上方 rail 图标断言先拦下; inc-405 修好 rail 断言后, 测试第一次跑到这行, 本地 Windows 实跑立刻暴露 Expected 4 / Received 3。U6 重写时照搬了同一错误值, 一并修复; electron-app.ts 头注释「4 个配置入口」同步为 3。修复后与 all-nav-routes.spec.ts 的 CONFIG_CENTER_ROUTES(3 项, CI 通过)对照一致。

## 三、行业交叉参照

1. **显式参数 > 环境变量 > 默认值** 的端口解析优先级, 与 12-Factor 的"显式配置优先于环境暗示"一致; Ollama 官方同样以 OLLAMA_HOST 环境变量为缺省入口、命令行/配置文件可覆盖, 本仓库修复后语义对齐: 调用方显式传参永远说了算。e2e 编排器注入的环境变量只应服务"缺省场景", 不应劫持显式场景 —— 这是 Playwright 多进程编排文档里的经典陷阱(子进程 env 继承)。
2. **能力探测式测试分支**: 对 safeStorage/keyring 这类平台能力, Web Platform Tests 与 Playwright 官方示例的通行做法是"探测 -> 分支断言", 而非假设全平台一致。本修复用 gitCredentials.status() 已有的 encryptionAvailable 探针, 不新增产品 API。
3. **种子数据必须匹配当前 schema 版本**: 数据库迁移测试的通行分层是"当前版本正常路径用 vN 种子, 旧版本归一化用 vN-1 种子单独测"。startup-recovery 把两者混在一处, 是本次错配的结构性原因; Backlog 记录补一个 v1 -> 归一化的单元测试。
4. **Windows runner 默认 pwsh 的退出码语义**: GitHub Actions 文档明确 windows 默认 shell 为 pwsh, 且 wrapper 退出码取失败原生命令的 $LASTEXITCODE; 需要 bash 语义(如 `cmd || true`)的步骤必须显式 `shell: bash`。这是 GHA 社区高频踩坑点, 官方故障排查页有专条。
5. **Electron + Playwright 官方测试形态**: 每 spec 自管 _electron.launch、fixture 注入 userData, 与官方 electron-playwright 示例一致; 本仓库 freshUserData fixture 本来就在, 问题只是 helper 没用它。

## 四、设计与实现

10 个文件, 每簇对应改动:

1. scripts/mock-llm-server.mjs (C1): 端口解析 `parseInt(process.argv[2] || process.env.MOCK_LLM_PORT || '9999', 10)`, 更新 usage 注释。已核对 tests/integration/llm-mock-server.test.ts 以 argv 传端口启动, 新旧规则下行为一致, 无回归。
2. tests/e2e/helpers/electron-app.ts (C2): 删除 tryGotoByMore 死分支, config 路径直达 gotoViaSettings; 头注释同步 v4.8。
3. tests/e2e/im-inbound-panel.spec.ts (C3): innerText() -> allInnerTexts() 循环, 每张卡片提示不得含裸 Markdown 星号, 拼接文本须含"无公网 IP"。
4. tests/e2e/restart-persistence.spec.ts (C4): 移除 findUserDataPath 与多余 os import, 4 个用例签名改 `({ window, freshUserData })`, userData 直用 fixture。
5. tests/e2e/settings-p7.spec.ts (C5): embedding .enc 断言加 encryptionAvailable 探针分支 —— 可用则断言不含明文, 不可用则断言含 embeddingConfig 键(fail-open 文档化行为); config.json 断言不变。
6. tests/e2e/startup-recovery.spec.ts (C6): startup-recovery.json 种子 schemaVersion 1 -> 2, 加注释说明; snapshot.json 保持 v1。
7. tests/e2e/ui-smoke.spec.ts / verification-checklist.spec.ts / user-view-walkthrough.spec.ts (C7): rail 图标断言 4 -> 5 且含 #/clawhub; nav-more-trigger toHaveCount(0) + #/model-compare、#/help 缺席检查; M1 clawhub 计数 0 -> 1; U6 截图块整体改写为 v4.8 rail 版(含 overflow 度量、clawhub aria-label、设置页 4 导航链接、深浅主题双截图)。
8. .github/workflows/ci.yml (C8): Sandbox selfcheck 步骤加 `shell: bash`。
9. tests/e2e/ui-smoke.spec.ts + tests/e2e/user-view-walkthrough.spec.ts + tests/e2e/helpers/electron-app.ts (C9): settings-config-nav 计数断言 4→3, 注释标明 SETTINGS_LINKS 为准与 2f9e147 来历; U6 rail 底部度量断言去掉任意 -4 容差改 `<= viewportH + 1`(rail 铺满到底部是正常形态, bottom==viewportH 被误判越界; +1 仅吸收子像素取整)。

## 五、偏离如实声明

- 本地验证在 Windows 进行: 用户机器上 11434 被真实 Ollama 占用, 验证用 MOCK_LLM_PORT=11447 走 e2e-ci.mjs 同一代码路径(mock 启动 + 环境注入), 未触碰用户 Ollama。
- settings-p7 的 fail-open 分支(无 keyring)只能在 ubuntu CI 验证; Windows 本地走的是 encryptionAvailable=true 分支。该分支差异如实声明, 以 CI 结果为准。
- windows e2e 历史上从未执行, 步骤 18 修复后步骤 22 是 windows e2e 首跑, 可能暴露新未知; 若出现, 按同法聚类迭代, 不预支结论。
- 全量 218 例不在本地全跑(时长与本机 Ollama 干扰因素), 本地只覆盖与 8 簇直接相关的 27 例; 全量以推送后的 CI 为最终裁决。
- 本地实跑还承担了「第二双眼睛」职责: 正是它暴露了 C9 这个 CI 从未执行到的陈旧断言(以及 U6 rail 度量断言自身的容差错误)。若不本地先跑, 这两处会留到推送后由 CI 再炸一轮, 与「每次推送解决 run fail」的诉求相悖。

## 六、测试

- eslint (10 个触碰文件): 通过。
- npx tsc --noEmit -p tsconfig.node.json: 通过。
- npx vue-tsc --noEmit: 通过。
- 全量 vitest (含 coverage): 全量 vitest(含 coverage): 8484 passed / 0 failed / 36 skipped(8520 例, 580 文件通过 + 2 跳过, 604.27s), 与 inc-404 基线完全一致 —— 本迭代只触碰 tests/e2e、scripts/mock-llm-server.mjs 与 ci.yml, vitest 不收录 e2e, 零回归成立。覆盖率: statements 73.22% / branches 69.6%(阈值 68) / functions 66.66%(阈值 60) / lines 74.55%, 全部达标。
- 本地 e2e (7 spec 27 例, MOCK_LLM_PORT=11447): 本地 e2e 三轮(Windows, MOCK_LLM_PORT=11447, e2e-ci.mjs 同一代码路径): 第一轮 7 spec 27 例 26 过(唯一失败 = C9 陈旧计数); 第二轮 ui-smoke 4/4 + user-view-walkthrough 9/10(唯一失败 = U6 rail 度量断言自身 -4 容差错误); 第三轮 U6 单跑 1/1。三轮合计覆盖 C1-C7、C9 全部修复点, 最终全绿。
- 推送后 CI run: 推送后 CI run: 本报告先于 run 结束提交(避免二次推送触发额外 run), 结果以推送后监控为准, 记入 .tmp-build-logs/ci-watch-inc405.log; 若 windows e2e 首跑(步骤 22)暴露新未知, 按同法聚类进入下一迭代。

## 七、Backlog 增量

1. startup-recovery ledger 补 v1 -> normalizeState 归一化的单元测试(当前只有 v2 正常路径, 版本迁移语义无钉)。
2. e2e spec 自启 mock 的端口分配收敛到统一 helper(端口段申请 + 启动失败即抛), 避免 stdio ignore 静默吞错再次发生。
3. windows e2e 首跑结果跟踪; 若窗口期不稳定, 评估 windows e2e 是否阶段性转 nightly(需用户确认, 不擅自降门禁)。
4. sandbox selfcheck 脚本自身退出码语义审计: "4/7 passed" 的 3 个失败项是什么、是否可修根因而非仅软失败。
5. CI e2e 失败时自动上传 playwright html report 作为 artifact, 缩短下轮 triage 时间。
