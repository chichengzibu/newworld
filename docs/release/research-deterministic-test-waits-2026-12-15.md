# 调研: 确定性测试等待基础设施 —— 固定休眠事件等待的 flaky 根除 (inc-401)

> 日期: 2026-12-15 · 迭代: inc-401 · 证据档案: `.tmp-build-logs/inc401-evidence-deterministic-waits.json`

## 一、问题与动机

inc-399 全量套件首跑出现过 1 例 `mcp-lifecycle` 的 `McpResourceUpdatedEvent` 时序失败, 当时以单跑 5/5 + 全量重跑确认 flaky 并挂账。本轮定位根因: 测试以**固定 `setTimeout` 休眠等待异步事件到达** —— 三处休眠(30/80/80ms)对上 mock server 侧 10/25ms 的事件延迟, 正常路径只留 5~55ms 余量; 全量套件(578 文件, 单 worker 串行)负载下 GC/CPU 争用可任意击穿该预算。固定休眠同时拖慢正常路径(必须睡满预算才能断言)。

全套件同类模式审计(13 处候选逐一读上下文分类):

| 类别 | 处数 | 处置 |
|---|---|---|
| 固定休眠后断言事件已到达(真 flaky 模式) | 4 | 本轮转换(mcp-lifecycle×3 + chat.test×1) |
| 已具 deadline 轮询的自适应等待 | 4 | 不动(mcp-job-object/config-store-file-watch/windows-job-object/bot-identity-retry) |
| mock 内部刻意延迟(制造超时/去重/并发窗口) | 5 | 不动(inbound-video-offload×2/subtask-orchestrator/TaskExecutor/feishu-inbound-media-store) |
| 防抖语义休眠(350ms > debounce 窗口) | 1 | 挂账(skills-m4-panels, Vue flush 交互需单独验证) |
| OS 句柄释放等待 / tick flush | 1 + 9 | 不动(确定性队列冲刷, 非事件等待) |

## 二、取证

GitHub 代码/仓库检索(证据档案含完整命中数与代表仓库):

- `"flaky test" "fake timers"` **3432 命中** —— flaky 治理与时间控制是生态显学(nodejs/node 变更日志、jquery-form mutation-testing 研究、多份 AI 工程 testing rules)。
- `"waitForEventually" test` **148 命中** —— 该命名惯例跨语言真实存在, 含 infiniflow/ragflow Go 集成测试与 Sir-chawakorn/sanook-cli 的 MCP 测试(与本方场景同构)。
- `"eliminate flaky" OR "flaky-test" polling timeout` **19 命中** —— pnocera/droidpowers 有专门的 `condition-waiting-migration` 迁移计划(固定等待→条件等待), Ankit8303/distributed-payment-platform 有 ADR-015 测试策略。
- 仓库检索 `flaky tests` **1658 仓库** —— box/flaky(400★, 静态分析 flaky 归因)、ctrf-io/github-test-reporter(387★, flaky 追踪)、gradle/test-retry-gradle-plugin(268★)。

文档参照(在线验证 200):

- testing-library `waitFor` 官方文档(https://testing-library.com/docs/dom-testing-library/api-async/): 以轮询间隔反复检查条件直至满足或超时 —— 本方 `waitForEvent` 的同构先例。
- vitest mocking 文档(https://vitest.dev/guide/mocking.html): fake timers 面; 本场景等待的是真实子进程/SSE 事件而非虚拟时间, 不适用 fake timers, 轮询条件等待是正解。

## 三、行业交叉参照

- **testing-library waitFor**: 轮询 + 超时上限, 条件驱动而非时间驱动; 与本方 `waitForEvent` 语义一致(本方以谓词 + 说明消息替代其 `container` 断言形态)。
- **box/flaky 的归因视角**: flaky 的典型来源即"对时间断言"而非"对状态断言"; 重试插件(gradle/test-retry)只是缓解掩盖, 条件等待才是根除 —— 与本轮"修测试而非加重试"的路线一致。
- **droidpowers condition-waiting-migration**: 真实项目以专项迁移计划清理固定等待, 印证本方"审计分类 + 定向转换"而非全量重写的做法(只动真 flaky 模式, 不碰模拟延迟与防抖语义)。
- **竞品对标**: workbuddy/codex/openclaw 等的测试面未见公开可比的条件等待基础设施; 本面为工程可信度层(门禁全绿才有一切实证), 非功能层差距, 如实定性。

## 四、设计与实现

- **集中化**: `waitFor` 自 `tests/helpers/mcp-process-injection.ts` 迁入新文件 `tests/helpers/eventual.ts`(签名/布尔返回语义不变, mcp-matrix-soak 与 mcp-multi-server-matrix 两处 import 同步更新), 确定性等待原语单一归属, 进程注入文件回归纯故障注入职责。
- **新增 `waitForEvent(predicate, message, opts)`**: 复用同一轮询循环(先判条件 → 再判期限 → 休眠一拍), 超时抛出携带说明消息与等待上限的错误 —— 失败直接指向"哪个事件没到达", 而非下游 diff 断言的空数组对比。缺省 `timeoutMs 5s`(正常到达 10-35ms, 预算宽一个量级吸收负载)/`intervalMs 25ms`。
- **转换 4 处**: mcp-lifecycle 三处资源更新等待(stdio/Streamable HTTP/legacy SSE, 各带 server 名说明)与 chat.test.ts 的 `updateConversation` 异步动作等待。断言语义保持原样(恰好一条事件 + 字段匹配), 仅等待方式从时间驱动改为条件驱动。
- **helper 自测 7 例**: 立即成立/轮询至成立/超时返回 false/异步谓词/立即返回/事件到达场景/超时抛出消息与上限。

## 五、偏离如实声明

1. **skills-m4-panels 防抖休眠(350ms)未转换** —— 其休眠承载"等过防抖窗口"语义且涉及 Vue 组件 flush 时序, 需单独验证转换不改变被测行为, 挂账而非顺手改。
2. **轮询引入至多 25ms 检测延迟** —— 事件到达后最坏多等一个轮询间隔; 相对根除 flake 的收益可忽略, 且正常路径总时长仍低于原固定休眠。
3. **`waitForEvent` 缺省 5s 预算拉长最坏失败时间** —— 真故障时用例从"80ms 后快速失败"变为"5s 后失败"; 以失败延迟换负载鲁棒性, 与 testTimeout 15s 全局预算兼容。
4. **chat.test.ts 转换超出已记录 flake 范围** —— 属同模式预防性加固(10ms 预算同样可被击穿), 非必需但同轮完成避免二次翻修。
5. **既有缺口(非本轮引入)**: tsconfig.node.json(include: vite.config.ts + electron/**)与 tsconfig.json(include: src/**)均不含 tests/**, 两套 typecheck 门禁都不覆盖测试文件类型; 本轮测试改动靠 vitest 运行时 + eslint 兜底, 测试面类型门禁补全挂账。

## 六、测试

- 新增 7 例(eventual-helper.test.ts); 净增 8459 → **8466 passed / 0 failed / 36 skipped**(579 文件通过 + 2 跳过, 与净增精确吻合, ~610s)。
- **稳定性实证**: mcp-lifecycle 加固后 10 连跑循环 10/10 全绿(每跑 5 例, 0 失败); 定向 5 文件(eventual-helper/mcp-lifecycle/mcp-matrix-soak/mcp-multi-server-matrix/chat)97 passed / 1 skipped。
- 门禁: `tsc --noEmit -p tsconfig.node.json` + `vue-tsc --noEmit` + eslint 7 个触碰文件全绿。

## 七、Backlog 增量

1. skills-m4-panels 防抖休眠 → 条件等待转换(需先验证 Vue flush 时序)。
2. 测试面类型门禁: 为 tests/** 建独立 tsconfig 并纳入 CI typecheck 步。
3. 可选 lint 规则: 禁止测试内新增"固定休眠后断言事件"模式(自定义规则或约定审查项), 防回潮。
4. (承 inc-399/400)固定分段惰性探测、字幕产物 UX、分块翻译 >400 行、目标语言预设下拉。

---

**附注(本轮并行的 CI 修复战役, 独立提交)**: 用户报告每次推送触发 GitHub run-fail 邮件。根因链三层: (1) lockfile 由 npm 11 生成而 CI Node 20 自带 npm 10 无法解析(EUSAGE Missing minimatch@3.1.5, 本地 `npx npm@10.8.2 ci --dry-run` 逐字复现)→ 工作流三处 npm ci 前按 packageManager 声明装 npm@11.7.0; (2) lock 自身不完整(缺 electron-builder Windows 签名链 7 包)+ 148 条 resolved 指向 npmmirror 镜像 → 本机 npm 对齐 11.7.0 重新解析(+105 行纯新增)并归一官方源(抽样 3 tarball 实下载校验 sha512 一致); (3) `.gitignore` 未锚定 `dev/` 误伤 `src/components/dev/`, DevPanel.vue 从未入库, CI 干净 checkout vue-tsc 报 TS2307 → 模式锚定 `/dev/` 并补提交(用户 2026-10-08 根目录 dev/ 杂物不入仓指示原样保留)。另: CI Node 20→22 对齐依赖 engines 与本地基线; 10 个陈旧 Dependabot PR 关闭并移除 dependabot.yml(手动受控依赖治理与 audit 门禁继续), 排队 run 取消。详见提交 0e2d45d / 965deda / d0d703c / 30426b4。
