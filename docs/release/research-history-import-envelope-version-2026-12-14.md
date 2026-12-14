# 调研报告: 诊断历史导入面 —— 导出对称面生命周期闭环 + 导出信封 version 字段(inc-370)

## 一 问题与动机

诊断历史经 inc-354 至 inc-358 逐面建成: 持久化(FIFO 封顶 20) -> 对比面(时间线 + 相邻条目差分) -> 来源标签 -> 行展开 -> 导出面(自描述信封 k8s EventList metadata 等价)。生命周期止步于导出: 用户换机/重装/多实例时历史无法迁移, 对比时间线断裂, 导出成单向尽头。本面补上最后一环 import, 完成 record -> compare -> export -> import 闭环; 同时给导出信封加 version: 1 字段 —— 信封 schema 版本化为未来信封演进提供锚点, 导入面校验接受(未知版本诚实拒绝不猜语义)。

导入为合并语义非替换语义: 用户本地历史不被破坏(recordedAt 身份键去重保重复导入幂等); 导入条目保留原 recordedAt 时间线(对比面相邻条目语义不因合并破坏)。

## 二 取证

- 外部证据(GitHub 代码搜索 + contents 接口, 2026-12-14, 令牌认证):
  - openclaw/openclaw src/infra/dedupe.ts(sha=084b7d8, 归档 .tmp-build-logs/openclaw-dedupe-inc370.ts 3823 bytes): DedupeCache 身份键去重 + recordedAt 跟踪 + TTL/maxSize 修剪; rememberBoundedKey 已存在键返回 false —— 身份键去重 + 有界保留纪律。
  - openclaw/openclaw extensions/memory-core/src/migration/doctor-host-events.ts(sha=5ab1a7c, 归档 .tmp-build-logs/openclaw-doctor-host-events-inc370.ts 23698 bytes): 导入/迁移逐条 Skipped malformed/invalid/oversized 诚实跳过纪律 + 容量感知计数(room for X of Y)+ left source in place; importEntries L395 先例。
  - 代码搜索 repo:openclaw/openclaw: health import report 1272 命中; importEntries 4 命中(doctor-host-events / state-migrations.plugin-state 等) —— importEntries 命名有先例。
- 本地证据(行号为改动前基线):
  - AudioCliDiagnosticHistory.ts: MAX_ENTRIES=20 FIFO 封顶; load 懒加载损坏吞; flush 写失败吞; entry = { recordedAt, diagnostic, source? }; list() 副本最旧 -> 最新。
  - nova.ts L177-193: 导出 handler 信封 { exportedAt, entryCount, entries }(L187); path trim 校验; 分离模式注释先例。
  - dialog-backup.ts L25-33: openFile handler 返回 Electron 原形状 { canceled, filePaths }(数组!), 异常兜底 { canceled: true, filePaths: [] }; saveFile 返回单数 filePath —— 两面形状不同。
  - channelRegistry: openFile/saveFile 为不走信封通道(options 原样透传 showOpenDialog)。
  - useAudioCliSettings.ts L428-462: 导出流(本地 cast / 取消静默 / ElMessage / finally 复位); IpcNovaAudioCliApi L90-96。
  - Settings.vue L556-562 历史块按钮簇; L1536 解构。
  - 金丝雀取证补遗: ipc-event-channel-guard registryWires 312 为总数金丝雀; 另有 ipc-channel-registry nova expectedCount 10 与 ipc-split-guard nova.ts 10 两处 nova 域计数金丝雀(交接摘要漏记, 本轮取证补上并同步)。

## 三 行业交叉参照

- openclaw DedupeCache.rememberBoundedKey: 身份键去重 + 有界保留 —— 本面以 recordedAt 为身份键(历史条目天然时间戳身份键), 去重 + FIFO 封顶与其去重 + maxSize 修剪同构(差异: openclaw 为 TTL 缓存, 本面持久历史无 TTL 必要)。
- openclaw doctor-host-events 逐条诚实跳过 + 容量感知计数: 本面逐条形状防御跳过 + imported 只计封顶后实际保留候选(诚实计数不虚报)。
- k8s EventList metadata(inc-358 先例): 自描述信封 —— version 字段为该信封的 schema 版本化延伸(类比 k8s API 版本化纪律, 如实声明为类比参照)。
- officeTemplate import-master 分离模式(仓内先例): 渲染端先经 dialog:openFile 选文件再传路径, 与 dialog 通道同级信任 —— 本面 handler 同构。

## 四 设计与实现

1. 模块面 AudioCliDiagnosticHistory.importEntries(entries: unknown[]): { imported, skipped }:
   - 形状防御: 非对象 / recordedAt 非有限数 / diagnostic 非对象 / findings 非数组 -> skipped(openclaw 逐条诚实跳过纪律);
   - 身份键去重: recordedAt 已存在 -> skipped(重复导入幂等, rememberBoundedKey 纪律);
   - source 仅保留 startup/recheck/pull, 非法值剥离(条目仍有效 —— provenance 为可选维度, inc-356 纪律);
   - 合并后按 recordedAt 排序(导入条目保留原时间线), FIFO MAX_ENTRIES=20 封顶;
   - 诚实计数: imported 只计封顶后实际保留的候选(concat/sort/slice 不克隆元素, 引用恒等可判);
   - 永不抛(load/flush 吞错纪律不变); 空/非数组输入幂等无操作。
2. IPC 通道 nova:audio:cli:history:import(312->313; nova 域 10->11): channelRegistry novaChannels + NovaChannelSchemas(request { path } / response { imported, skipped }); nova.ts handler: path trim 校验 -> JSON.parse(throw 转错误信封) -> 信封形状校验(entries 须数组) -> version 校验(仅接受 v1 与无字段旧信封, 未知版本拒绝不猜语义) -> importEntries 合并。
3. 导出信封 version: 1(联动导入面): 无字段旧导出按 v1 形状(当前形状), 前向兼容零破坏。
4. preload: channels.ts NOVA_AUDIO_CLI_HISTORY_IMPORT + api/system.ts importAudioCliDiagnosticHistory 方法(IpcResponse<{ imported, skipped }>)。
5. composable: importAudioCliDiagnosticHistory —— dialog.openFile 分离模式(返回 Electron 原形状 filePaths 数组, 与 saveFile 单数 filePath 形状归一); 取消静默循备份面纪律; 成功计数提示 + 重拉历史(时间线刷新 + 展开集清空循加载纪律); 失败 ElMessage 错误。
6. 渲染: Settings.vue 历史块导入按钮(导出按钮旁同款样式) + i18n 三键(zh/en: cliHistoryImport/Imported/ImportFail; named 插值 {imported}/{skipped})。
7. 金丝雀同步三处: ipc-event-channel-guard(312->313 + 注释链) / ipc-channel-registry(nova expectedCount 10->11) / ipc-split-guard(nova.ts 10->11 + 标题 nova11 + 注释)。
8. BUILTIN_TOOLS 42 不变; main.ts 不动; 无新配置键。

## 五 偏离与如实声明

- openclaw dedupe 为 TTL+maxSize 缓存纪律; 本面用 recordedAt 身份键 + FIFO 封顶(历史文件自身有界保留, 无 TTL 必要)。
- 封顶裁切的候选不计入 imported(诚实计数, openclaw room-for-X-of-Y 先例) —— 用户看到的是实际保留数而非投递数。
- version 未知值拒绝而非猜测(前向兼容诚实); 无字段旧信封按 v1(当前导出形状)。
- source 非法值剥离而非整条拒绝(source 为可选 provenance 维度, 缺省即合法形状 —— inc-356 纪律)。
- dialog.openFile 返回 filePaths 数组(Electron 原形状不走信封) —— 与 saveFile 单数 filePath 不同, composable 端形状归一。
- 导入为合并语义非替换语义(历史累积, 用户本地历史不被破坏); 合并排序保留导入条目原时间线。
- Settings.vue 无组件级测试: 本仓纪律不为单面破例; 模块 + handler + composable 三层覆盖。
- k8s API 版本化为类比参照(信封 version 字段), 非直接先例 —— 如实声明。

## 六 测试

- audio-cli-diagnostic-history.test.ts: 新 describe [inc-370] 6 例(有效条目合并时间线 + 持久化 / recordedAt 身份键去重幂等 / 非法条目逐条跳过 / source 非法值剥离 / FIFO 封顶 + 诚实计数 / 空非数组输入幂等)。
- 新文件 nova-audio-cli-history-import-handler.test.ts 6 例(v1 信封成功 / 旧信封无 version 接受 / 未知 version 拒绝 / 非法形状拒绝 / 非法路径 / 文件缺失损坏 JSON)。
- nova-audio-cli-history-export-handler.test.ts: 首测加 version: 1 断言。
- use-audio-cli-settings.test.ts: dialogApi 加 openFile mock; 新 describe 5 例(取消静默 / filePaths 空静默 / 成功计数 + 重拉 / 失败响应 / 异常拼接)。
- 定向 12 文件 350 例全绿(含三金丝雀 + i18n parity + i18n-key-audit + preload 三守卫)。
- vue-tsc --noEmit 通过; eslint 改动 17 文件通过。
- 全量 Vitest 8063 passed, 0 failed, 36 skipped, 566 文件, 时长 612.44s。

## 七 Backlog 增量

- 诊断历史导入面兑现(本面); 导出信封 version 字段面随本面提前兑现(inc-369 backlog 声明联动)。本轮不做(backlog 如实挂账): 导出路径记忆面; 安全模式请求取消面; RecoveryBanner i18n 化面; 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。
