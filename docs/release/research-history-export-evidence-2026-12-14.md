# 调研报告: 诊断历史导出面 —— 自描述信封落盘 + dialog.saveFile 分离模式(inc-358)

## 一 问题与动机

inc-354 至 inc-357 建成诊断历史四部曲: 持久化(append 落盘) -> 对比(时间线 + 相邻条目差分) -> 来源标签(startup/recheck/pull 贯穿) -> 行展开(当次完整 findings 可见)。四步之后排障链路仍缺一环: 用户看到问题后无法把诊断现场带出应用 —— 无法附证、无法离线分析、无法跨机复现。竞品对照: openclaw doctor 只打印当前态无历史导出; codex 无诊断历史概念; workbuddy/Hermes 未见导出面。本迭代补齐排障闭环的最后一环: 设置页历史块一键导出, 把诊断历史以自描述信封 JSON 落盘, 完成「看到问题 -> 展开细节 -> 带出现场」的完整链路。

对标结论: Kubernetes EventList 信封自描述纪律(metav1.TypeMeta + ListMeta "Standard list metadata", 消费方无需带外知识即可解析); Windows 事件查看器 Save List As(事件日志整表导出附证); W3C PROV-O 导出行为 provenance(导出数据携带生成时间与上下文)。

## 二 取证

- 本地证据(行号为改动前基线):
  - 备份面分离模式模板(src/composables/useBackupManager.ts L87-115 handleBackupExport): 渲染端先经 window.electronAPI.dialog.saveFile 选路径, 用户取消即静默返回, 再走备份通道写盘 —— 导出面循同一纪律;
  - 通用保存对话框通道已存在(electron/preload/channels.ts L26 DIALOG_SAVE_FILE; electron/preload/api/appShell.ts L14 saveFile, 返回 canceled/filePath)—— 导出面直接复用, 无需新对话框通道;
  - 中文错误文案先例(electron/ipc/nova.ts voiceSetSettings handler: patch 必填 可空对象 非法入参)—— 导出面 path 校验循同口径;
  - 历史读取侧每请求新建实例纪律(nova.ts audioCliHistory handler): 磁盘即单一真源, 导出面同口径。
- 外部证据(k8s-core-types.go 本地归档 L8395, apiserver 端点不可达依归档引用如实声明): type EventList struct 含 metav1.TypeMeta 与 metav1.ListMeta, ListMeta 注释 Standard list metadata —— 列表型响应必须自带类型与元数据。
- 调研笔记: .tmp-build-logs/inc358-research-notes.md。

## 三 行业交叉参照

- Windows 事件查看器 Save List As: 事件日志可整表导出为文本/CSV 附证, 桌面平台广为人知的排障习惯; 本面为 JSON 结构化等价(机器可解析优先, 人类可读其次)。
- kubectl get events -o json 重定向: 命令行侧把诊断现场落盘的通用纪律, 与导出面同构; 信封字段对齐 Event 列表形态。
- VS Code 配置导出(设置同步/导出): 配置类导出面的成熟先例 —— 导出即文件交付, 无应用内预览; 与备份面导入导出同向。
- SonarQube 问题导出: 复核其文档形态为 CSV/HTML 报告导出, 语义为快照附证但无信封元数据概念; 故取 k8s 信封纪律而非 SonarQube 形态, 如实声明。
- openclaw doctor / codex 诊断面: 复核均无历史导出能力(openclaw doctor 仅当前态打印)—— 竞品缺口, 本迭代先行。

## 四 设计与实现

1. 分离模式(循备份面): 渲染端先经既有通用 dialog.saveFile 通道选路径(系统对话框, 用户取消静默), 再经新通道 nova:audio:cli:history:export 写盘 —— 通道语义单一(只写盘), 对话框能力复用不重复建设。
2. 自描述信封(k8s EventList metadata 对标): exportedAt(number) + entryCount(number) + entries(数组); entries 直接取 AudioCliDiagnosticHistory().list()(含 source 维度, inc-356); JSON.stringify 两空格缩进落盘 utf8。消费方无需带外知识即可解析。
3. 空信封不特判: 无历史/历史文件缺失时仍导出 entryCount 0 的空信封 —— 诚实呈现「导出了, 但没有历史」, 与读取侧空数组口径一致, 不做特殊分支。
4. path 校验: 主进程侧 req.path 非空字符串(trim 后)才写盘; 非法入参返回中文错误 path 必填(非空字符串)(循 voiceSetSettings 先例); 目录/权限等写失败经 catch 转 error 信封不抛出。
5. 渲染端信任模型: path 由用户经系统对话框选定, 与既有 dialog 通道同级信任; 主进程不做目录白名单(备份面同口径), 如实声明。
6. 七点登记(循 inc-355): channelRegistry 常量 + schema(inline request/response 循 searchSetSettings 先例, NovaSchemaKeysMatchChannelKeys 编译期断言自动覆盖) + nova.ts handler(fs import + 信封落盘) + preload channels 常量 + preload system.ts API 方法 + composable 本地接口/主体/return + Settings.vue 导出按钮(el-button size=small :loading, EP 相邻按钮自动 12px 间距)+ i18n 三键 zh/en 对称(cliHistoryExport/cliHistoryExported/cliHistoryExportFail, named 插值单花括号循 inc-344 教训)。
7. 金丝雀三处同步(311 -> 312): ipc-event-channel-guard registryWires + ipc-channel-registry nova 域 expectedCount 9 -> 10 + ipc-split-guard nova.ts 9 -> 10; 新通道有真实渲染端消费者(设置页导出按钮), 符合零消费者审计纪律。

## 五 偏离与如实声明

- 信封无 version 字段: 当前导出为只进不出的单向面(无导入消费方); 导入面出现时再补 version 字段做信封演进(联动「导出信封 version 字段面」backlog), 如实声明。
- path 无目录白名单限制: 渲染端信任模型同 dialog 通道(系统对话框已隔离用户意图), 备份面同口径; 如未来开放脚本化导出另议。
- 空信封不特判: entryCount 0 仍落盘完整信封结构, 不做「无历史则报错」的特殊分支(诚实口径)。
- 无流式/无分片: 历史封顶 20 条(AudioCliDiagnosticHistory MAX_ENTRIES), 信封为小文件, 同步写盘足够; 流式面进 backlog。
- W3C PROV-O 依知识引用(w3.org 本机不可达, 同 inc-356/357 声明口径); k8s EventList 依本地归档 .tmp-build-logs/k8s-core-types.go(apiserver 端点不可达)。
- Windows 事件查看器 Save List As 为广为人知概念声明, 未逐条核对本机事件日志导出行为。

## 六 测试

- tests/unit/nova-audio-cli-history-export-handler.test.ts 新增 4 例: 导出成功(信封落盘 exportedAt/entryCount/entries 含 source) / 无历史(文件缺失)仍导出空信封(entryCount 0 诚实不特判) / 非法路径(空对象/空白串/undefined)返回错误信封不落盘 / 写失败(目录目标)错误信封不抛出。
- tests/unit/use-audio-cli-settings.test.ts 新增 6 例: 导出成功(对话框选路径 -> 主进程写信封 -> 成功提示 + 通道入参核对) / 用户取消静默不调导出通道 / 未返回路径且非取消静默 / 写失败呈现主进程错误文案 / 对话框异常错误文案含导出失败键 / exporting 标志在飞 true 完成 false。
- 定向 10 文件 284 例全绿(含 nova-audio-cli-history-handler, audio-cli-diagnostic-history, audio-cli-startup-diagnostic, 金丝雀三处, ipc-contract-guard, config-store-change 回归)。
- 全量 Vitest 7961 passed, 0 failed, 36 skipped, 565 文件, 时长 610.27s。

## 七 Backlog 增量

- 导出信封 version 字段面(联动导入面): 信封演进契约, 导入面出现时补 version 做向前兼容。
- 诊断历史导入面: 消费导出信封回放历史(与 version 字段面联动)。
- 导出路径记忆面: defaultPath 记录上次导出目录(用户偏好持久化)。
- finding 过滤面(checkId/severity): openclaw skip/only 等价。
- 展开面 path 显示面; finding CI 白名单面; docsUrl 字段面; warning 级检查面; severity 启动行为面(需产品决策); 启动诊断时间戳显示面。