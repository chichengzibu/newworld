# 调研报告: 对话框记忆清除面 —— MRU 显式清除入口(inc-374)

## 一 问题与动机

inc-371 对话框路径记忆面(双键 ConfigStore 记忆 + defaultPath 预填)后, 记忆只有「写 → 消费」生命周期, 无显式清除入口: 用户无法主动遗忘路径记忆(隐私/共享环境场景), 记忆成为静默累积的持久状态。MRU 路径记忆普遍需要清除面 —— 这是对话框相关状态的成熟工程惯例(Tools3000 PathMemoryManager clearRecentPaths / Electron app.clearRecentDocuments 原生 API / 仓内 inc-63 revoke 面)。本面补清除面: 专用 IPC 通道 + composable 入口 + 设置页按钮, 诚实返回双键清除状态, 与 inc-371 记忆面成对闭环(记忆 + 遗忘)。

## 二 取证

- 外部证据(GitHub api.github.com 代码搜索 + contents 接口, 2026-12-14, 令牌认证):
  - clearRecentDocuments 30272 命中 —— Electron 原生 API(nwutils/nw-electron-adapter src/api/clearRecentDocuments.js 为官方适配; NativePHP/desktop src/App.php 等) —— 对话框相关记忆有原生清除先例。
  - clearRecentFiles 10928 命中 —— grafana/k6-studio src/utils/recentFiles.ts / mb21/panwriter electron/recentFiles.ts / smourier/Doxie Doxie/RecentFile.cs —— MRU 清除普及模式。
  - clearRecentPaths 130 命中 —— yuan278501381/Tools3000 src/dialog/PathMemoryManager.h(sha=f0919252e017cef987982785f007390072e5617b): 「全局最近使用文件夹 (MRU)」recordRecentPath/getRecentPaths(maxCount)/clearRecentPaths() + 按应用 removeAppMemory/clearAppMemories + Favorites 增删对称 —— 对话框路径记忆管理器 + 专用清除面直接先例。
- 本地证据(行号为改动前基线):
  - src/composables/useAudioCliSettings.ts: inc-371 readDialogMemoryPath/writeDialogMemoryPath 经 window.electronAPI.config.get/set(fail-open); 记忆键 nova.audio.cli.historyLastExportPath / historyLastImportPath。
  - electron/core/ConfigStore.ts: delete(key) 模块级存在(「用于敏感数据迁出后清除旧明文」)但未 IPC 暴露; configChannels 仅 get/set/getAll。
  - 仓内 revoke 先例(inc-63): connector 域 revoke 通道「主动清除凭据的唯一入口, 与 save 的『留空保留』语义相反」—— 专用清除通道命名与信封先例。

## 三 行业交叉参照

- Tools3000 PathMemoryManager: 对话框路径 MRU + 专用 clearRecentPaths —— 本面同构(差异: 本面双键为语义固定键而非动态 MRU 列表; 清除按键诚实报告而非整表清空)。
- Electron app.clearRecentDocuments: 原生清除 OS 最近文档 —— 仅证「对话框记忆应可清除」的文化先例(清的是 OS 列表而非应用内记忆)。
- 仓内 inc-63 revoke 面: 专用清除通道 + 「唯一入口」语义 —— 本面循其命名与诚实响应口径。
- 学术侧无直接对应(MRU 清除属 HCI 工程实践/隐私控制惯例) —— 如实声明。

## 四 设计与实现

1. 通道 config:clearDialogMemory(314->315; config 域 3->4): 专用清除入口而非通用 config:delete(避免 config:* 任意键破坏面扩张; 命名自描述); 响应 data.cleared { exportPath, importPath } 诚实返回双键各自清除前是否有记忆。
2. handler(app-config.ts config 域): ConfigStore.get !== undefined 判定键存在后 delete(delete 不返回存在性, 先查后删诚实计数); 失败关闭 try/catch(循 config 域口径)。
3. preload: channels 常量 CONFIG_CLEAR_DIALOG_MEMORY + configBackup config 对象方法(类型化响应, 循 revoke 面形状)。
4. 类型: electron-api.d.ts config 命名空间(无分号口径) + api.d.ts 内联投影(有分号口径)同步; channelRegistry ConfigChannelSchemas 条目同步(类型级键匹配检查自动覆盖)。
5. composable: cliDialogMemoryClearing + clearAudioCliDialogMemory —— 诚实反馈三分支(N 项清除 success {count} 插值 / 0 项 info / 信封失败原样透出 error 循既有失败面惯例 / 异常 error 拼入)。
6. Settings.vue: 导入按钮后清除按钮(历史块按钮组) + 解构接线。
7. i18n 三键 zh/en: cliHistoryMemoryClear / cliHistoryMemoryCleared({count}) / cliHistoryMemoryNone。
8. 金丝雀同步两处: ipc-event-channel-guard(314->315) / ipc-channel-registry(config expectedCount 3->4)。

## 五 偏离与如实声明

- Tools3000 PathMemoryManager 为 C++ Qt 语境同构 —— 本面取其「MRU + 专用清除」结构; 差异: 本面双键为语义固定键(导出/导入), 非动态 MRU 列表, 故按键诚实报告而非整表计数。
- Electron clearRecentDocuments 清 OS 最近文档列表而非应用内记忆 —— 仅作文化先例引用。
- 专用通道 vs 通用 config:delete: 选专用 —— 破坏面窄、命名自描述、响应诚实; 通用 delete 会扩张渲染端任意键破坏面(config:set 虽已通用, 破坏操作仍以窄面为审慎)。
- 信封失败分支原样透出 error(res?.error ?? t(...))循既有 import/export 失败面惯例而非 t 拼接 —— 测试断言曾按 t 拼接写错, 已按仓内惯例修正(如实记录)。
- Settings.vue 无组件级测试(本仓纪律); composable + handler 两层覆盖。
- 学术侧无直接对应(MRU 清除属 HCI 工程实践/隐私控制惯例) —— 如实声明。

## 六 测试

- use-audio-cli-settings.test.ts 追加 [inc-374] describe 3 例(双键清除 success 计数 + loading 复位 / 无记忆 info 诚实状态 / 信封失败原样透出); ElMessage 桩补 info + ui.infos, configApi 补 clearDialogMemory。
- 新文件 tests/unit/app-config-clear-dialog-memory-handler.test.ts 3 例(双键存在 cleared true+true 且持久化清除 / 无记忆 false+false / 单键 true+false 按键诚实)。
- 定向 11 文件 319 例全绿(含 cancel/visibility 回归 + ipc 双金丝雀 + i18n 审计 + preload 三守卫)。
- vue-tsc --noEmit 通过; eslint 改动 14 文件通过。
- 全量 Vitest 8095 passed, 0 failed, 36 skipped, 570 文件, 时长 590.24s。

## 七 Backlog 增量

- 对话框记忆清除面兑现(本面; 与 inc-371 记忆面成对闭环)。本轮不做(backlog 如实挂账): RecoveryBanner i18n 化面; 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。
