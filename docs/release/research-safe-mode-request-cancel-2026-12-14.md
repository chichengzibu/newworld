# 调研报告: 安全模式请求取消面 —— 一次性请求可逆性(inc-372)

## 一 问题与动机

inc-352 安全模式请求流: 确认框 → requestSafeMode 一次性标志落盘 → setImmediate relaunch/exit → 下次启动 beginBoot 消费 reason='requested'。缺口: 请求落盘后若 relaunch 失败(开发环境可执行路径缺失/退出被挂起操作延迟), 标志滞留持久态, 用户无反馈无撤销路径 —— 下次正常启动会意外进入安全模式。持久化意图在被消费前不可撤销 = 用户行为被静默改变。本面补取消面: 模块级幂等取消 + IPC 通道诚实返回 data.canceled + 设置页取消按钮, 完成「意图持久化 + 消费前可逆」的生命周期缺口。

## 二 取证

- 外部证据(GitHub api.github.com 代码搜索 + contents 接口, 2026-12-14, 令牌认证):
  - openclaw safeMode 6 命中: src/commands/triage.ts(sha=eb430ff2ca0a8de50cae8973d397f856fbc35e6a)为 CLI 能力检测(--safe-mode 支持探测), 非持久化请求模式; failover-observation/proxy 等为观测/代理语境 —— openclaw 无可取消持久安全模式请求先例(如实声明)。
  - openclaw startup recovery 1612 命中(server-worker-startup-recovery.ts / cli/gateway-cli/startup-recovery.ts): 启动恢复为成熟模式, 但恢复决策面与请求取消面正交。
  - cancelSafeModeRequest 全网 0 命中 —— 本面方法命名无外部同名先例(自有设计)。
- 本地证据(行号为改动前基线):
  - electron/ipc/app-config.ts L126-140: request-safe-mode handler —— requestSafeMode 标志落盘 + setImmediate relaunch/exit + 返回 { success: true }; 账本缺位失败关闭('启动恢复账本未初始化')。
  - electron/core/StartupRecovery.ts: 一次性标志纪律 —— beginBoot 消费 reason='requested'(L169-172); markHealthy 清除(L197-198); resetForNormalBoot 清除; inc-203 schema v2 迁移先例。
  - 恢复正常启动入口(inc-352 横幅)在消费之后; 本面是消费之前的可逆性, 两者互补。

## 三 行业交叉参照

- openclaw startup recovery(server-worker-startup-recovery.ts / gateway-cli): 启动恢复决策成熟模式 —— 本面不动决策面, 只补请求面的可撤销性(两者正交)。
- openclaw triage --safe-mode: 能力检测语义(是否支持安全模式)而非请求语义(请进入安全模式) —— 无直接先例, 如实声明。
- 仓内一次性标志生命周期(inc-203/inc-352): 落盘 → 消费 → 清除为既定纪律; 本面在消费前插入「撤销」分支, 与 markHealthy/resetForNormalBoot 清除路径同构。
- 学术侧无直接对应(可撤销持久意图属事务性工程实践/用户意图持久化的 undo 原则), 如实声明。

## 四 设计与实现

1. 模块: StartupRecoveryLedger.cancelSafeModeRequest(): boolean —— 非挂起 no-op 回 false(幂等, 不误导写); 挂起清 safeModeRequested/safeModeRequestReason 并落盘, 回 true(诚实返回)。
2. IPC 通道 app:recovery:cancel-safe-mode(313->314; app 域 7->8): 账本缺位失败关闭(循 request 面口径); 无 relaunch/exit 副作用, 响应 data 为 { canceled: boolean }(与 request 面副作用通道本质不同 —— 响应可携载荷)。
3. preload: channels 常量 APP_RECOVERY_CANCEL_SAFE_MODE + appShell 方法 cancelSafeModeRequest + 双 d.ts(electron-api.d.ts 无分号口径 / api.d.ts 有分号口径)。
4. store: app.ts cancelSafeModeRequest 透传(循 requestSafeMode 形状, IpcResponse<{ canceled: boolean }>), Electron API 不可用回错误信封。
5. Settings.vue: 安全模式行重启按钮旁取消按钮(flex gap 8 分组包裹), handler 诚实反馈(canceled true → 已取消 / false → 无待处理 / 异常 → 失败拼 error)。按钮常显而非挂起时条件显示 —— 挂起窗口不可观测(relaunch 失败无信号), 条件显示需 runtimeInfo 重拉接线(过度工程)。
6. i18n 四键 zh/en: safeModeCancelAction/Canceled/CancelNone/CancelFail。
7. 金丝雀同步两处: ipc-event-channel-guard(313->314) / ipc-channel-registry(app expectedCount 7->8)。
8. BUILTIN_TOOLS 42 不变; 无新配置白名单; 挂起状态可见性(runtimeInfo 扩展)不在本面(零消费者纪律, backlog 如实挂账)。

## 五 偏离与如实声明

- 外部无可取消持久安全模式请求直接先例(openclaw safeMode 为能力检测) —— 设计出自仓内账本纪律 + 第一性原理(持久化意图在被消费前必须可逆, 否则用户行为被静默改变)。
- 取消按钮常显而非挂起时条件显示: 挂起窗口不可观测(relaunch 失败无信号), 条件显示需 runtimeInfo 重拉接线(过度工程); 诚实消息(canceled true/false)覆盖语义。
- 取消无 relaunch 副作用(与 request 面本质区别) —— 响应可携载荷, 口径同普通通道。
- Settings.vue 无组件级测试(本仓纪律); 模块 + handler 两层覆盖。
- 学术侧无直接对应(可撤销持久意图属事务性工程实践) —— 如实声明。
- 挂起状态可见面(runtimeInfo safeModeRequested 扩展 + 条件显示)不在本面 —— backlog 如实挂账。

## 六 测试

- startup-recovery.test.ts 追加 [inc-372] describe 4 例(取消挂起返回 true + 落盘清空 + 跨实例 false / 无挂起 no-op false 幂等 / 取消后 beginBoot 正常启动 / 未取消对照面 beginBoot 消费 requested)。
- 新文件 tests/unit/app-config-recovery-cancel-handler.test.ts 3 例(挂起 canceled true / 无挂起 canceled false / 账本缺位错误信封失败关闭)。
- 定向 9 文件 204 例全绿(含 i18n 审计 + preload 三守卫 + ipc 双金丝雀)。
- vue-tsc --noEmit 通过; eslint 改动 15 文件通过。
- 全量 Vitest 8084 passed, 0 failed, 36 skipped, 568 文件, 时长 587.88s。

## 七 Backlog 增量

- 安全模式请求取消面兑现(本面)。本轮不做(backlog 如实挂账): 安全模式请求状态可见面(runtimeInfo safeModeRequested 扩展 + 条件显示); 对话框记忆清除面; RecoveryBanner i18n 化面; 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。
