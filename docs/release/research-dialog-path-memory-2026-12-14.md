# 调研报告: 导出/导入路径记忆面 —— 对话框目录段预填(inc-371)

## 一 问题与动机

inc-370 后导出/导入对话框每次都要从零导航到历史信封所在目录 —— 用户反复导入/导出同一位置时导航成本重复发生(Fitts 定律交互成本视角: 重复遍历同一 UI 路径是纯成本)。本面记忆最近一次成功交换路径(ConfigStore 双键), 对话框预填目录段, 消除重复导航。记忆是便利性非契约: 读 fail-open(读失败回退既有默认行为), 写仅成功时(取消/失败不记忆, 诚实状态)。

## 二 取证

- 外部证据(GitHub 代码搜索 + contents 接口, 2026-12-14, 令牌认证):
  - arnauddupuis/unabara include/core/config.h(sha=5395a02): Qt Q_PROPERTY lastImportPath/lastExportPath 双配置属性 + 变更通知 —— 导入/导出记忆路径对称持久化直接先例(本面同构: 双键 ConfigStore)。
  - vshulcz/deja-vu cmd/deja/sync.go(sha=68f31ea): lastImportPath(dir) + recordLastImport(dir, records, forgotten, own) —— 原子写 + doctor 读回; 记录携计数与时刻摘要。取优: 成功才记忆(诚实状态); 差异: 本面只记路径(最小诚实状态)。
  - 代码搜索量: lastExportPath 4028 命中 / lastImportPath 916 命中 —— 成熟普及模式; repo:openclaw/openclaw defaultPath 43 命中(setup.ts / control-ui-browser-windows.ts 等, 对话框默认路径用法存在)。
- 本地证据(行号为改动前基线):
  - useAudioCliSettings.ts: 导出流 saveFile options 已有 defaultPath 形状('audio-cli-diagnostic-history.json' 固定建议); 导入流 openFile 无 defaultPath; inc-364/366 ConfigStore 持久化纪律(读逐键 typeof 防御 + fail-open; 写 fire-and-forget)。
  - dialog-backup.ts: openFile/saveFile options 原样透传 showOpenDialog/showSaveDialog —— defaultPath 为 Electron 原生支持(OpenDialogOptions.defaultPath), 主进程零改动。
  - Electron dialog 原生形状: openFile 返回 { canceled, filePaths }(数组), saveFile 返回 { canceled, filePath }(单数) —— 本面仅消费目录段, 无形状依赖。

## 三 行业交叉参照

- unabara lastExportPath/lastImportPath: 对称双键记忆 —— 本面同构(差异: unabara 持久化精确路径用于精确复用, 本面记忆完整路径但导出仅用目录段 + 默认文件名组合, 避免默认覆写旧文件)。
- deja-vu recordLastImport: 成功交换的诚实记录(携计数摘要) —— 本面取其成功才记忆纪律, 只记路径(最小诚实状态, 计数摘要非必需)。
- Electron OpenDialogOptions/SaveDialogOptions defaultPath: 平台原生预填能力 —— 本面不新造机制, 只供给 defaultPath 入参(零主进程改动)。
- 学术侧无直接对应: 对话框默认位置持久化属 HCI 工程实践(Fitts 定律交互成本视角), 如实声明。

## 四 设计与实现

1. 纯函数工具 src/utils/dialogPathMemory.ts: deriveDialogDirectory(p) —— 目录段推导, '/' 与 Windows 反斜杠双分隔符处理(Electron 返回平台原生分隔符; 反斜杠经 String.fromCharCode(92) 避免源码转义歧义); 无分隔符/非字符串/空串回 null(调用方回退默认行为, fail-open 纪律)。
2. composable 双键: nova.audio.cli.historyLastExportPath / nova.audio.cli.historyLastImportPath(记完整路径, 用目录段)。
   - readDialogMemoryPath: 对话框打开前读(fail-open: 读失败/非字符串/空串回 null);
   - writeDialogMemoryPath: 仅成功时写(取消/失败/错误信封不记忆, 诚实状态; 循 inc-364 写纪律 fire-and-forget)。
   - 导出: defaultPath = 记忆目录段 + '/audio-cli-diagnostic-history.json'(默认文件名组合, 避免默认覆写旧文件); 无记忆回退现行为。
   - 导入: defaultPath = 记忆目录段 ?? undefined(打开对话框无文件名预填概念)。
3. openFile 本地 cast options 形状加 defaultPath?: string(saveFile 已有)。
4. 零新 IPC 通道(313 不变); 零新 i18n 键; Settings.vue 不动(对话框选项是 composable 内部细节); 记忆清除面不做(backlog 如实挂账)。
5. BUILTIN_TOOLS 42 不变; 无新配置白名单(ConfigStore 通用键, 循 filter.* 先例)。

## 五 偏离与如实声明

- unabara 记忆精确路径用于精确复用; 本面记忆完整路径但导出仅用目录段 + 默认文件名组合(Electron 覆写确认虽在, 不作为默认路径 UX 依赖)。
- deja-vu 记忆携计数+时刻摘要; 本面只记路径(最小诚实状态)。
- 导入 defaultPath 用目录段而非完整路径预填(完整路径预填会预选旧文件, 非通用需求; 重导入幂等不依赖预选)。
- 记忆为单用户单窗口便利态, 无多窗口一致性契约(本应用单窗口)。
- 主进程零改动: defaultPath 为 Electron 对话框选项原生支持, 零通道零信封变化。
- 记忆清除面不做(无用户可见入口; backlog 如实挂账)。
- 学术侧无直接对应(对话框默认位置持久化属 HCI 工程实践) —— 如实声明。

## 六 测试

- 新文件 tests/unit/dialog-path-memory.test.ts 6 例(正斜杠/反斜杠/混合分隔符/无分隔符 null/空串 null/非字符串防御 null)。
- use-audio-cli-settings.test.ts 新 describe [inc-371] 8 例(导出无记忆回退/导出有记忆预填/导出成功记忆/导出取消不记忆/导入有记忆预填/导入无记忆 undefined/导入成功记忆 + 重拉/config 读抛 fail-open)。
- 定向 5 文件 152 例全绿。
- vue-tsc --noEmit 通过; eslint 改动 4 文件通过。
- 全量 Vitest 8077 passed, 0 failed, 36 skipped, 567 文件, 时长 592.61s。

## 七 Backlog 增量

- 导出/导入路径记忆面兑现(本面); inc-370 诊断历史导入面与导出信封 version 字段已兑现。本轮不做(backlog 如实挂账): 安全模式请求取消面; RecoveryBanner i18n 化面; 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; 对话框记忆清除面(新挂)。
