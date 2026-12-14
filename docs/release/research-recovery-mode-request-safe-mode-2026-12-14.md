# 调研报告: 恢复模式路径接线 —— 用户主动安全模式请求面 + 横幅失败原因面(inc-352)
日期: 2026-12-14
迭代: inc-352
主题: 恢复模式(安全模式)全链路评估与两缺口接线 —— StartupRecoveryLedger.requestSafeMode 一次性请求语义完整但生产零调用方(用户无法从 UI 请求安全模式);lastFailureReason 已经 app:runtime-info 透出但 RecoveryBanner 不呈现。本轮新增 IPC 通道 app:recovery:request-safe-mode(七点登记)、设置页「重启到安全模式」行(ElMessageBox 确认)、横幅失败原因行,对标 VS Code 安全启动与 Chrome 崩溃恢复横幅。

## 一 问题与动机

- 全链路评估结果(本轮首任务): 启动/健康态/进程内恢复/渲染端/崩溃循环自动回滚五段接线全部在位;但发现两缺口。
- 缺口 A: StartupRecoveryLedger.requestSafeMode(reason) 一次性请求语义完整(置 safeModeRequested + reason 落盘;beginBoot 消费 reason='requested' 并清标志),测试覆盖在位(startup-recovery.test.ts),但生产代码零调用方 —— requested 因的安全模式入口休眠,用户只能经 --safe-mode CLI flag 或崩溃循环被动进入,无法在 UI 主动请求。
- 缺口 B: lastFailureReason(markFailed/enterSafeMode 落盘,经 app:runtime-info 透出,渲染端类型 AppRuntimeInfo 含该字段)不被 RecoveryBanner 呈现 —— 崩溃循环场景用户看到「检测到 N 次未完成的启动」却不知道为什么,排查无入口。
- 用户价值: 用户可主动进入安全模式排查配置或插件导致的启动问题(无需命令行);安全模式下失败原因直接可见,缩短排查路径。

## 二 取证

- VS Code 窗口状态恢复(本轮 GitHub 活体核实): microsoft/vscode src/vs/platform/windows/electron-main/ 目录含 windowsStateHandler.ts / windowsMainService.ts / windows.ts / windowImpl.ts 等 —— 窗口状态/崩溃恢复/热退出由 windows state 服务承载;用户侧体验为「窗口意外关闭后恢复」+ 主动的安全启动路径(--disable-extensions 等),主动与被动入口并存。
- openclaw doctor read-only lint 模式(归档 .tmp-build-logs/openclaw-doctor-health-contract.md, inc-348/349): 只报告不自动修复 —— 安全模式请求同为用户主动动作,系统不自动进入安全模式(崩溃循环除外)。
- Chrome 崩溃恢复横幅: 崩溃后横幅呈现「Chrome 没有正确关闭」并提供恢复/主动重启选择 —— 失败状态直接呈现且给出可行动下一步。
- k8s Pod conditions / systemd unit status: 失败原因持久化可查(lastState.terminated.reason / journal since)—— 失败原因可见纪律。
## 三 行业交叉参照

- VS Code 主动安全启动 + 被动窗口恢复 ↔ 本方 requestSafeMode 主动入口 + beginBoot 崩溃循环被动入口: 两入口并存,被动路径不受本轮改动影响。
- Chrome 崩溃恢复横幅 ↔ 本方横幅失败原因行: 失败状态 + 原因直接呈现在恢复面,用户无需翻日志即可行动。
- k8s/systemd 失败原因持久化 ↔ 本方 lastFailureReason: 原因在失败时刻落盘(saveState),重启后不丢失。

## 四 设计与实现

1. IPC 链(七点登记): channelRegistry appChannels.recoveryRequestSafeMode 常量 + schema(request: never / response: void,循 recoveryRestartNormal);app-config.ts handler —— 账本缺位失败关闭(getActive() 为 null 时 throw,不产生误导性 success),requestSafeMode 一次性请求落盘,relaunch/exit 循 recoveryRestartNormal 纪律经 setImmediate;preload channels 常量 + appShell api;api.d.ts / electron-api.d.ts 双 d.ts(IpcResponse<boolean>,与 restartNormal 对称)。
2. 渲染端: appStore.requestSafeMode 动作(Electron API 缺位失败关闭,循 restartNormal/rollbackUpdate 模式);Settings.vue 基础面板新增「重启到安全模式」行(el-button + safeModeRestarting loading 态;ElMessageBox.confirm 警示确认,循 settings 子面板惯例;失败 ElMessage.error 呈现 {error})。element-plus 导入循代码库主流深层路径惯例(message/index 与 message-box/index,main.ts 注释明示)。
3. RecoveryBanner.vue: consecutiveUncleanStarts 行后新增 lastFailureReason 行(warning 色 class="recovery-detail",循文件既有硬编码中文惯例 —— 该组件无 i18n 先例)。
4. i18n: 5 新键 safeModeRestartLabel/Desc/Action/Confirm/Fail(zh/en 对称;Fail 用 {error} 单花括号 named 插值,循 cliSaveFail 先例,规避 @intlify 裸双花括号编译陷阱);i18n-key-audit 保持绿。
5. 守卫: ipc-channel-registry app 域 expectedCount 6→7;ipc-event-channel-guard 金丝雀 309→310 + history 注释。
6. 测试: app.test.ts 2 新例(信封透传 / 无 Electron API 失败关闭);账本层 requestSafeMode 语义已由 startup-recovery.test.ts 覆盖,不重复增例。
## 五 偏离与如实声明

- ElMessageBox.confirm 确认后 relaunch 立即执行,无撤回窗口 —— 安全模式请求取消面挂账 backlog(relaunch 前倒计时取消面)。
- Settings 行渲染无直接单测(store 数据面覆盖 + vue-tsc + 人工验收,循 inc-347/349 既定状态)。
- 横幅失败原因行硬编码中文(RecoveryBanner 无 i18n 先例,循文件既有惯例;组件整体 i18n 化为 backlog 候选)。
- 成功时 loading 态不复位(进程即将 relaunch,避免状态闪烁瞬间);失败时复位并报错。
- 失败关闭: 账本缺位时请求不落盘,handler 返回 success:false 而非误导性 success —— 请求必须落盘后重启才有意义。
- 音频 CLI 启动诊断(inc-348)在安全模式路径照常运行(只读检测,不在 STARTUP_SAFE_MODE_SKIP_TARGETS 跳过清单)—— 评估为合理,不改动。

## 六 测试

- app.test.ts 2 新例: requestSafeMode 信封透传(success:true + IPC 调用断言);无 Electron API 失败关闭(success:false + error 含 Electron API)。
- 定向: 8 文件 249 例全绿(stores/app + startup-recovery + Settings 挂载 + IPC 四守卫 + i18n-key-audit;IPC 守卫 app 域 7 / 金丝雀 310 / 契约双向一致通过)。门禁: eslint 改动 14 文件 0 错 0 警;vue-tsc 0 错;tsc(node) 0 错;全量 Vitest 7900 passed, 0 failed, 36 skipped, 560 文件, 时长 606.21s。
## 七 Backlog 增量

- 本轮兑现: 恢复模式路径接线评估 + 两缺口接线(安全模式请求面 + 横幅失败原因面)—— inc-351 backlog 首项兑现。
- 继续挂账: 启动诊断配置变更失效面;启动诊断历史持久化面;finding 过滤面(checkId/severity,openclaw skip/only 等价);finding CI 白名单面;docsUrl 字段面(需文档站点);warning 级检查面(旧配置格式/废弃键);severity 启动行为面(需产品决策,不自动阻断);provider 转写面时长限制面;echoTranscript 出站回显面;归一产物复用面;转写质量反馈面;格式探测面;理解缓存面;理解自动路由面;视频抽帧;视觉张数尺寸配置化;读取超时守卫;isMentionForwardRequest 转发治理;extractMentionTargets 出站 at 渲染;TG/DC 提及归一对称盘点;多账号身份键路由;fetchMessage 作者核对;listPinnedMessages limit 契约扩展;企微 QQ 事件面取证;永久模式表通道口径扩展;断点续投声明扩展;置顶事件面板自动刷新;PinnedItem 第二时刻源;媒体逐行增量推送通道;大媒体流式预览;EventBus 历史面持久化可选面;fsync 可选面;voiceIntentDegradedToFile 结果面显性化;封面上传独立 race 超时;mediaBuffer 内存面;下载进度 onProgress 接入;重定向策略显式声明;历史面理解行覆盖;collectInboundReplyImages 生产断流清理评估;卸载封顶超时配置化;多图描述批量面;.silk/.amr 格式支持;audioSettings 主进程侧直测面;LlmClient.transcribeAudio 总线事件面评估;多段语音消息合并转写面;转写时长/字数用户可配置面;诊断结果面板中文化映射面;诊断历史对比面;prompt 长度截断面;模型在位检测面(openclaw whisperReady 含模型文件);占位符模板极端形态 hazard 盘点面;启动诊断时间戳显示面;面板折叠/展开面。
- 本轮新增挂账: 安全模式请求取消面(确认后 relaunch 立即,无撤回窗口,需 relaunch 前倒计时取消面);RecoveryBanner i18n 化面(现失败原因行硬编码中文循文件惯例,横幅组件整体 i18n 化可一并规划)。