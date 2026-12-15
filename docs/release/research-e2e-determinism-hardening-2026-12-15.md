# e2e 确定性与 triage 速度硬化调研 (inc-407)

日期: 2026-12-15
主题: 窗口尺寸钉扎、mock 启动 helper 化、CI 失败工件上传、视口优先断言

## 一、问题与动机

inc-406  achieved 首个全绿 CI run (49467844392), 但用户目标不止于"这一次绿":
1. e2e 断言中大量依赖 runner 屏幕分辨率推导的窗口尺寸, 换机器/换 runner 就可能破;
2. 7 个 spec 各自内联 spawn mock-llm, 启动失败时静默 (轮询等健康检查永不抛错), 排障成本高;
3. CI 失败时 Playwright 的 trace/截图留在 runner 上, 只能靠重跑复现, triage 慢;
4. screenshot-qna 失败信息指向"悬浮控件遮挡", 实际根因可能是布局/缩放 — 断言顺序误导排障方向。

## 二、取证

- inc-406 复现脚本证明 Electron `setZoomFactor` 对未加载的 webContents 是 no-op (zoomBeforeLoad=1),
  窗口尺寸/缩放路径必须在 did-finish-load 后重放 (见 research-initial-zoom-drop-and-im-roundtrip-race-2026-12-15.md)。
- 本地验证: NW_E2E_WINDOW_SIZE=1000x700 钉扎后 ui-smoke 4/4 通过, 证明 env 经 e2e-ci.mjs -> playwright
  -> electron-app helper -> Electron 全链路生效。
- 迁移后 8 个 spec 本地 17/17 通过 (NW_E2E_WINDOW_SIZE=1280x800)。

## 三、行业交叉参照

1. Playwright 官方反模式: "等待真实完成状态而非代理信号" — inc-406 的 IM roundtrip 竞态即此类
   (等 HTTP 代理信号但存储写入滞后)。本轮继续贯彻: mock 启动等待健康检查且对早期退出 fail loud。
2. 12-Factor App 显式配置: mock 端口由 argv 显式传入 (spawnMockLlm(port)), 不依赖 env 隐式传播,
   消除 EADDRINUSE 静默失败的结构土壤。
3. CI artifact 最佳实践 (GitHub Actions 文档): 失败时上传测试工件, if-no-files-found: ignore,
   短 retention, 避免污染存储。
4. Electron 缩放语义: 缩放是 per-document 的, 初始值必须在文档生命周期事件后重放 (inc-406 结论)。
5. 测试基础设施惯例: 把易错的启动逻辑收敛为单一 helper 并附诊断输出 (ring-buffer stderr),
   是 Playwright/Jest 生态 fixture 化的标准做法。

## 四、设计与实现

1. **新 helper `tests/e2e/helpers/mock-llm-spawn.ts`**: `spawnMockLlm(port, opts?)` 返回
   `{ port, baseUrl, process, kill(), diagnostics() }`; stdio 进 200 条 ring buffer;
   健康等待期进程早退 -> 立即 fail loud (stderr 尾部 + 退出码); 超时 (默认 8s, 200ms 轮询) 同理。
   端口 argv 显式传入, 不读 env。
2. **7 个 spec 迁移**: chat-long-conversation (9972), verification-chat-virtual (9971),
   mock-llm (9974), goal-mode (9975, MOCK_GOAL_DONE_AFTER), context-meter (9976),
   learning-loop (x2), checkpoint-restart (spawn 移入 try 保 userDataDir finally 清理)。
3. **NW_E2E_WINDOW_SIZE 钉扎** (WindowManager): NW_E2E=1 且 env 匹配 /^(\d{3,4})x(\d{3,4})$/ 时
   覆盖默认宽高; 非法格式 warn 后回落屏幕推导 (fail-open)。契约测试钉住源码。
4. **CI 双钉扎**: ubuntu e2e NW_E2E_WINDOW_SIZE=1280x800 (scale=1 路径);
   windows=1000x700 (scale<1 路径, 1024 屏下持续充当 W1 缩放回归探测器)。
5. **失败工件上传**: windows e2e 后 `if: failure()` 上传 tests/e2e-report/ + test-results/ (7 天)。
6. **视口优先断言** (screenshot-qna): 先断言发送按钮完整落在视口内 (容差 1px),
   再断言 topmost — 失败信息先指向布局/缩放, 而非遮挡。

## 五、偏离如实声明

- context-meter 与 learning-loop-2 共用 9976, goal-mode 与 learning-loop-1 共用 9975:
  workers=1 下串行执行安全, 但未来若开并行 worker 需重新分配端口。
- startup-recovery v1 迁移契约测试已存在 (tests/unit/startup-recovery.test.ts:159), 无需新增。
- 本地屏幕 1920x1080, 无法自然复现窄屏路径; 1000x700 钉扎验证覆盖了该路径的机制正确性。

## 六、测试

- 门禁: eslint (11 文件) / tsc --noEmit / vue-tsc --noEmit 全过; 契约测试 WindowManager.test.ts 7/7。
- 全量 vitest: 见 .tmp-build-logs/inc407-full-coverage.log (预期 8486 passed / 0 failed / 36 skipped)。
- 本地 e2e: pin check 4/4 + 迁移 spec 17/17 全绿。

## 七、Backlog 增量

1. 若引入并行 worker: 端口分配表集中化 (单一常量模块)。
2. CI 失败工件纳入 ubuntu job (当前仅 windows), 观察存储占用后再定。
3. mock-llm 协议层可加"故障注入"开关 (500/慢响应/截断流), 服务弹性测试。
