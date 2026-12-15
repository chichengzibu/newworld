# M4-N 初次缩放静默丢弃(窄屏溢出) + im 全往返台账竞态 —— 调研报告 (inc-406)

日期: 2026-12-15
迭代: inc-406
触发: inc-405 推送后 run 49460944913 —— ubuntu 败在 vitest RT-1, windows 首次 e2e 全量跑暴露 5 败。用户诉求不变: 推送即修, run 不再 fail。

## 一、问题与动机

inc-405 (5715196) 的 CI 结果把问题推进到了新阶段:

- **macOS: success**(全绿)。
- **ubuntu**: 败在步骤 13 vitest —— 仅 1 例失败: tests/integration/im-full-roundtrip.test.ts RT-1「一条 Telegram 文本消息走完全链路」, toHaveLength(2) 实测拿到 1(8389 passed/1 failed/130 skipped)。e2e 因 vitest 失败未执行, inc-405 的 e2e 修复在 ubuntu 上还没得到验证机会。
- **windows**: 步骤 18 Sandbox selfcheck **通过**(inc-405 的 shell: bash 修复生效, 5/7 软失败语义正常), 一路走到步骤 22 —— **windows e2e 史上首跑**: 5 failed / 21 skipped / 192 passed(15.6m)。inc-405 修复的九类根因全部通过(无一到败), 新暴露 5 败: screenshot-qna D1 ×1 + verification-pages 四页渲染 ×4。

5 个新失败表面症状不同(命中测试、右缘越界), 但数值指纹一致: 视口 innerWidth=1024, 内容右缘 ≈1268 —— 指向同一个布局/缩放问题。

## 二、取证

### 2.1 run 49460944913 (5715196) 事实

| 作业 | 结论 | 失败点 |
| --- | --- | --- |
| macos-latest | success | 无 |
| ubuntu-latest | failure | 步骤 13 vitest: im-full-roundtrip RT-1 (im-full-roundtrip.test.ts:207) |
| windows-latest | failure | 步骤 22 e2e 全量: 5 败(screenshot-qna D1 + verification-pages 技能/模型/IM/定时) |

windows 失败明细:
- screenshot-qna D1: expect(sendButtonIsTopmost, '悬浮控件不应遮挡发送按钮').toBe(true) 收到 false —— elementFromPoint 在按钮中心点返回的不是按钮。
- verification-pages 技能管理页: .skills-dir-card 右缘 Expected <= 1025, Received 1268; 模型/IM/定时三页同型(「添加提供商」按钮等超出视口右边缘)。设置页通过(其内容布局未超出)。

### 2.2 W1 根因: M4-N 初次缩放静默丢弃

应用布局按 1280px 铺开(#app { min-width: 1280px }), WindowManager 的设计是「窗口窄于设计宽度时 setZoomFactor(contentWidth/1280) 整体等比缩小」(M4-N, 为 1366×768 开 125% 缩放的窄屏用户而做)。

窗口尺寸: defaultWidth = min(1280, workAreaSize.width)。ubuntu runner 虚拟屏 1280 宽 → 窗口 1280 → scale=1, 问题不可见; 本机 1920 宽同理。**windows runner 虚拟屏 1024 宽** → 窗口 1024 → 需要 scale=0.8 —— 但 CI 实测 innerWidth=1024(zoom 仍为 1), #app 被 min-width 撑到 1280, 向右溢出, 卡片右缘 1268。

为什么缩放丢了? createMainWindow 里 new BrowserWindow() 之后立即调 applyContentScale(), 但**此刻 webContents 尚未加载任何文档**。最小复现实验(.tmp-build-logs/inc406-zoom-repro.mjs, 结果 inc406-zoom-result.json):

- setZoomFactor(0.78125) 调用后 getZoomFactor() 立即读回 **1** —— 对空白文档的缩放设置被静默丢弃;
- loadFile 加载完成后 innerWidth=984(物理宽, zoom=1);
- 加载完成后再施加 setZoomFactor(0.78125) → getZoomFactor=0.78125, innerWidth=**1259** —— 生效。

反证链: verification-small-screen(小屏等比缩放 spec)在 windows CI 一直通过 —— 它走**运行时 resize** 路径(setSize → resize 事件 → scheduleContentScale), resize 发生在文档加载之后, 缩放正常。这精确把故障隔离到「初次加载路径」。

下游放大: screenshot-qna D1 的发送按钮按 1280 布局排在 x≈1240, 视口只有 1024 → elementFromPoint(1240, y) 越界返回 null → hit===button 为 false → 断言消息误报「悬浮控件遮挡」, 实际是视口越界。**5 个 windows 失败同根因(W1)**。

### 2.3 W2 根因: im 全往返台账竞态

RT-1 的等待条件是 mock server 记录到 /sendMessage(HTTP 代理信号), 但 out 台账写入发生在 ChannelRouter.send **成功之后**(ChannelRouter.ts:171「send 成功后把消息记入 IMMessageStore('out')」)。mock 记录请求 → 响应返回 → await 恢复 → 台账写入, 这条链与 waitFor 轮询并发; ubuntu runner 高负载下 waitFor 先于台账写入返回, toHaveLength(2) 拿到 1。该测试在 fda071b 的 ubuntu 上通过(竞态窗口未命中), 与 inc-405 改动无关(inc-405 零触碰 src/electron)。

## 三、行业交叉参照

1. **Electron 缩放的正确挂接点**: 社区通行做法是把 setZoomFactor/setZoomLevel 挂在文档生命周期之后(did-finish-load / ready-to-show 之后的导航事件), 而不是构造时一次性调用 —— 页面缩放属 per-document/per-origin 语义, 文档未加载时的调用没有落点。Chromium 官方 zoom 文档与 Electron API 文档对「zoom 作用于当前页面」的表述一致。
2. **等比缩放 vs 流式布局**: 固定宽度桌面应用(类 Office/WPS ibbon 时代应用)普遍用 zoom/transform 等比缩放保布局; 本项目 M4-N 选型正确, 问题只在触发时机, 不在方案。
3. **测试等待「真完成条件」**: Playwright 官方 anti-pattern 清单明确「等待代理信号(网络记录/日志)而非状态本身」是 flaky 之源; 正确做法是 waitFor 到最终可观察状态(这里是台账行数)。与 inc-405 C1「显式参数优先」同属「消除隐式时序依赖」主题。
4. **CI 虚拟屏多样性即测试资产**: windows runner 的 1024 宽虚拟屏无意中成了「窄屏回归探测器」, 暴露了 M4-N 只在运行时路径生效的事实 —— 与 inc-405「全量 e2e 首跑暴露陈旧断言」同一规律: 新环境第一次真跑, 必出新知。

## 四、设计与实现

3 个文件:

1. electron/core/WindowManager.ts (W1): createMainWindow 在创建时 applyContentScale() 之后, 新增 webContents.on('did-finish-load') 与 on('did-navigate') 两个重施加挂点(带完整根因注释)。宽屏 scale=1 时 applyContentScale 早退(|getZoomFactor()-scale|<0.005), 零行为变化; 窄屏初次加载后缩放恢复生效。运行时 resize 路径不动(本就正常)。
2. tests/unit/WindowManager.test.ts (W1): 新增契约测试 —— 源码必须注册 did-finish-load/did-navigate → applyContentScale, 防回潮(与该文件既有的源码文本契约风格一致)。
3. tests/integration/im-full-roundtrip.test.ts (W2): RT-1 在 waitFor(/sendMessage) 之后增加 waitFor(IMMessageStore.query 台账 length===2), 再执行原有断言 —— 等真完成条件。

## 五、偏离如实声明

- 本机屏幕 1920 宽(@100% DPI), **无法自然复现窄屏初次加载路径**; W1 的验证依赖三层: 最小复现实验(直接证明 setZoomFactor 加载前丢弃、加载后生效)+ 契约测试(钉住挂点)+ 下一次 windows CI 实跑(1024 虚拟屏, 最终裁决)。
- W2 竞态在本地不出现(负载不同), 修复的正确性靠「等真完成条件」的语义保证, 以 CI 复跑为裁决。
- windows e2e 首跑的 21 个 skipped 未逐一审计跳过原因(与 inc-405 ubuntu 的 22 skipped 同类, 多为环境守卫), 记入 Backlog。

## 六、测试

- 定向 vitest: WindowManager.test.ts + im-full-roundtrip.test.ts 9/9 通过(含新契约测试)。
- eslint(3 触碰文件): 通过。tsc node: 通过。vue-tsc: 通过。
- 最小复现实验: .tmp-build-logs/inc406-zoom-repro.mjs → inc406-zoom-result.json(zoomBeforeLoad=1 / innerWidthAfterLoad=984 / innerWidthAfterReapply=1259)。
- 全量 vitest(含 coverage): 全量 vitest(含 coverage): 8485 passed / 0 failed / 36 skipped(8521 例, 580 文件通过 + 2 跳过, 606.26s) —— 较 inc-405 基线 +1 例即本迭代新契约测试, 零回归。覆盖率: statements 73.23% / branches 69.6%(阈值 68) / functions 66.66%(阈值 60) / lines 74.56%, 全部达标。
- 推送后 CI: 推送后 CI run 以监控日志为准(.tmp-build-logs/ci-watch-inc406.log); 关键裁决点: windows 步骤 22 在 1024 虚拟屏上是否全绿(W1 修复的最终验证), ubuntu 步骤 21 是否全绿(inc-405 e2e 修复 + W2 竞态修复的首次同场验证)。

## 七、Backlog 增量

1. e2e 启动参数增加窗口尺寸显式钉(如 --width/--height 或 NW_E2E_WINDOW_SIZE), 让 e2e 布局断言不依赖 runner 虚拟屏宽度 —— 当前 verification-pages 类断言在 <1280 屏上依赖缩放修复兜底, 显式钉更稳。
2. 窄屏真实设备路径补一条集成测试: 以 1000 宽窗口**初次加载**(而非运行时 resize)断言 innerWidth>=1280 —— 当前只有运行时路径有钉。
3. screenshot-qna D1 的失败消息「悬浮控件不应遮挡发送按钮」在视口越界时误导 triage, 建议先断言按钮中心点在视口内再断言 topmost。
4. e2e skipped 用例审计(ubuntu 22 / windows 21), 确认每条跳过都是环境守卫而非断言失活。
5. WindowManager 缩放逻辑补真机行为测试(mock electron 的 webContents 生命周期), 替代纯源码文本契约。
