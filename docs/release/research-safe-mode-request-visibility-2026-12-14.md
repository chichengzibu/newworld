# 调研报告: 安全模式请求状态可见面 —— 挂起态可观测(inc-373)

## 一 问题与动机

inc-372 交付取消面后,挂起窗口仍不可观测: requestSafeMode 落盘后若 relaunch 失败(开发环境可执行路径缺失)或退出被延迟, 一次性标志滞留持久态, 设置页无任何「请求已挂起」信号 —— 用户不知道下次启动会进入安全模式, 也不知道可以取消。持久化意图必须可观测, 否则「可撤销」只是隐藏能力。本面补可见面: getRuntimeInfo 透出 safeModeRequested + safeModeRequestReason, 设置页挂起提示行(含原因), 与 inc-372 取消面成对(可见 + 可撤销), 闭合「持久化意图的生命周期可观测性」。

## 二 取证

- 外部证据(GitHub api.github.com 代码搜索 + contents 接口, 2026-12-14, 令牌认证):
  - safeModeRequested 395 命中 —— 广泛使用的状态名: glanderness/BeefTV backend/internal/bootstrap/diagnostics.go / Javis603/token-monitor src/electron/plugins/runtime.js / XRC111/dsh-desktop src/main/safe-mode.ts(sha=3230799) / DevDominic/StackDock electron/launchSupport.ts(sha=dca877b) / ling-kong-ran/pisper src/features/custom-ui/native/safe-mode.ts(sha=446b02a) 等; 语义多为启动检测(env/argv)或 bootstrap 诊断。
  - StackDock getLaunchInfo(): 向渲染端透出 safeMode: isSafeModeActive() —— runtime-info 式状态透出直接先例(本面同构: app:runtime-info 既有通道扩展字段)。
  - pisper SafeModeController.staleSentinel(): 上次启动留下的哨兵(mode='pending')供询问界面显示 + resolve(choice) 解决 —— 「挂起态必须可见且可解决」直接先例(本面取可见性; 解决路径即 inc-372 取消面)。
  - safeModeRequestReason 全网 1 命中(无关 RTOS 语境); cancelSafeModeRequest 0 命中 —— 请求原因透出无外部先例(自有设计, 如实声明)。
- 本地证据(行号为改动前基线):
  - electron/core/StartupRecovery.ts: StartupRecoveryRuntimeInfo extends StartupRecoveryDecision(无挂起字段); getRuntimeInfo() 返回 decision + lastHealthyAt/lastFailureAt/lastFailureReason; PersistedState 已有 safeModeRequested/safeModeRequestReason(inc-352 起)。
  - electron/ipc/app-config.ts: runtime-info handler 展开 getActive()?.getRuntimeInfo(), 缺位时同形默认值兜底(8 字段)。
  - src/types/electron-api.d.ts: StartupRecoveryRuntimeInfo 为手写投影接口; AppRuntimeInfo extends 之; api.d.ts 有内联 getRuntimeInfo 投影。
  - src/views/Settings.vue: 零 runtimeInfo 消费者(取数一律经 store, 无 window.electronAPI 直用)。

## 三 行业交叉参照

- StackDock getLaunchInfo: 启动恢复状态向渲染端透出 —— 本面同构(runtime-info 通道扩展字段, 零新通道)。
- pisper staleSentinel + resolve: 挂起哨兵可见且可解决 —— 本面取可见性(挂起提示行), 解决路径复用 inc-372 取消面(两者成对)。
- 仓内一次性标志生命周期(inc-203/inc-352/inc-372): 落盘 → 消费 → 清除/取消为既定纪律; 本面补「挂起中可观测」一环。
- 学术侧无直接对应(挂起态可观测属状态机 UI 工程实践) —— 如实声明。

## 四 设计与实现

1. 模块: StartupRecoveryRuntimeInfo 加 safeModeRequested: boolean + safeModeRequestReason: string | null; getRuntimeInfo() 透出(PersistedState 既有字段, 零新状态)。
2. handler: runtime-info 缺位同形默认值补两字段(safeModeRequested false / safeModeRequestReason null), 与活动账本展开同形。
3. 类型: electron-api.d.ts 接口加字段(无分号口径) + api.d.ts 内联投影加字段(有分号口径); AppRuntimeInfo extends 继承面自动传播。
4. store: fetchSafeModeRequestState() —— fail-open(无 API/失败回 null, 可见面是建议态不破坏其他设置加载), 归一为 { requested, reason }。
5. Settings.vue: 安全模式行前挂起提示行(label + desc + 原因行, 原因 null 时不渲染) + 三时刻刷新(onMounted / 重启请求后 / 取消后)。
6. i18n 三键 zh/en: safeModeRequestPendingLabel / PendingDesc / PendingReason({reason} named 插值)。
7. 零新 IPC 通道(314 不变); 金丝雀不动; BUILTIN_TOOLS 42 不变。

## 五 偏离与如实声明

- 「挂起一次性请求的 UI 可见性」无完全同名先例(pisper 哨兵是崩溃悬挂检测语义, StackDock 是激活态透出) —— 设计出自两者先例融合 + 仓内账本纪律。
- 提示行由 runtimeInfo 拉取时刻驱动(mount/动作后), 无轮询成本; 挂起窗口内状态变化(如另一处取消)不即时反映 —— 本应用单窗口, 动作后刷新已覆盖全部路径。
- 原因行防御: safeModeRequestReason null 时不渲染(requestSafeMode 是唯一置位者, 挂起时必有原因, 但防御性不渲染空原因)。
- store 取数 fail-open 而非失败关闭: 可见面是建议态(读失败不显示提示, 不误导), 与 inc-371 记忆读纪律同构。
- Settings.vue 无组件级测试(本仓纪律); 模块 + handler 两层覆盖。
- 学术侧无直接对应(挂起态可观测属状态机 UI 工程实践) —— 如实声明。

## 六 测试

- startup-recovery.test.ts 追加 [inc-373] describe 3 例(请求后透出挂起态 + 原因 / 取消后透出清空 / 干净账本无挂起)。
- 新文件 tests/unit/app-config-runtime-info-safe-mode-visibility.test.ts 2 例(活动账本透出挂起态 / 缺位同形默认值兜底)。
- 定向 9 文件 53 例全绿(含 cancel-handler 回归 + ipc 金丝雀 + i18n 审计 + preload 三守卫)。
- vue-tsc --noEmit 通过; eslint 改动 10 文件通过。
- 全量 Vitest 8089 passed, 0 failed, 36 skipped, 569 文件, 时长 585.71s。

## 七 Backlog 增量

- 安全模式请求状态可见面兑现(本面; 与 inc-372 取消面成对闭环)。本轮不做(backlog 如实挂账): 对话框记忆清除面; RecoveryBanner i18n 化面; 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。
