# 调研报告: 诊断历史对比面 —— nova:audio:cli:history 七点登记 + 时间线 + 相邻条目比较(inc-355)

## 一 问题与动机

inc-354 交付了启动诊断历史的写入侧(AudioCliDiagnosticHistory, userData 落盘, FIFO 20), 但历史只写不读 —— IPC 纪律禁死通道, 读取面须与消费者一起登记。本迭代补全读取侧: IPC 通道 + 渲染端历史时间线 + 相邻条目比较。用户价值: 配置变更后复核产生的新诊断结果与历史比较, 回答 inc-353 失效面的时序追问 —— 改好了什么(修复)/ 改坏了什么(新增)。

评估结论: 对比语义取 SonarQube 分析间比较(between consecutive analyses)语义, finding 身份键取 checkId(诊断检查稳定标识, SonarQube rule 等价)。

## 二 取证

- SonarQube Clean as You Code 分析间比较(官方文档 ask 接口活体抓取, 2026-12-14, 归档 .tmp-build-logs/sonarqube-ask-answer.md; 源页 sonarqube-server/2026.6/discovering/analysis-overview/process-steps.md):
  - New issue: a current issue has no match in the previous analysis;
  - Fixed issue: a previous issue has no match in the current analysis; Fixed 状态由比较自动判定, 非用户选择;
  - Still present: 匹配保留(按 rule + 行内容或行号 + message);
  - A fixed issue can reappear in a later run and be reopened;
  - 官方对历史比较 UI 的建议: show newly detected and fixed since the previous run as run-to-run changes。
- k8s Event 时间线(inc-354 已取证, 沿用): .tmp-build-logs/k8s-core-types.go type Event struct(8314 行)FirstTimestamp/LastTimestamp/Count/EventTime/Series/Type —— recordedAt 时间线消费的时间戳先行证据。
- 调研笔记: .tmp-build-logs/inc355-research-notes.md。

## 三 行业交叉参照

- SonarQube 新代码边界(new code definition): 与基线版本/天数/参考分支的独立边界 —— 诊断历史无代码行维度, 不采纳(如实声明); 采纳的是其分析间比较语义。
- Chrome DevTools Issues 面板: 问题跨会话分组与状态追踪 —— 同向参照; 其状态机依赖问题身份哈希, 我们的 checkId 已是天然身份键, 无需哈希。
- Windows 事件查看器: 时间线 + 打开才查询 —— 历史面按需加载(按钮触发)交互与其一致。
- openclaw doctor / VS Code: 均无诊断历史比较面 —— 本迭代在竞品基线之上补全(k8s Event + SonarQube 语义融合)。
## 四 设计与实现

七点登记(channelRegistry 常量+schema / nova.ts handler / preload channels 常量 / preload api system.ts 方法 / 渲染端 composable 消费 / Settings.vue UI / 守卫计数 310→311):

1. electron/ipc/channelRegistry.ts: novaChannels.audioCliHistory = 'nova:audio:cli:history'; NovaChannelSchemas.audioCliHistory { request: never; response: AudioCliDiagnosticHistoryEntry[] }; 编译期断言 NovaSchemaKeysMatchChannelKeys 自动覆盖。
2. electron/ipc/nova.ts: handler 每请求新建 AudioCliDiagnosticHistory 实例读盘 —— 写侧每次 append 同步 flush, 磁盘即单一真源; 无单例生命周期与陈旧缓存问题(低频读取面)。信封 { success, data } 与域内口径一致。
3. electron/preload/channels.ts + preload/api/system.ts: NOVA_AUDIO_CLI_HISTORY 常量 + getAudioCliDiagnosticHistory 方法(循 audioCliStartup 同构)。
4. src/utils/audioCliHistoryDiff.ts: 纯函数 diffFindingsByCheckId(泛型保留元素类型) —— added = next 有 prev 无(新增检测), removed = prev 有 next 无(已修复); checkId 集合差, 保持输入顺序, 不改入参。SonarQube 分析间语义的本地化, 渲染端纯函数便于单测。
5. src/composables/useAudioCliSettings.ts: cliDiagnosticHistory(null = 未加载诚实态 / 空数组 = 已加载无历史) + cliHistoryLoading + loadAudioCliDiagnosticHistory(按需按钮; 条目形状防御: recordedAt 非数值或 findings 非数组剔除) + cliHistoryRows(最新在前, 每行带与上一次运行的差分; 最旧行 delta null) + formatHistoryTimestamp/toLocaleString + formatHistoryFindings。
6. src/views/Settings.vue: 诊断结果面板下方历史块 —— 查看按钮(loading 态) + 时间线(时间戳 + 状态行: 未配置/健康/N 个问题 + 差分行动新增/已修复/一致) + 空历史提示。未加载不请求(健康静默纪律延续)。
7. 金丝雀三处: tests/unit/ipc-event-channel-guard.test.ts registryWires 310→311 + tests/unit/ipc-channel-registry.test.ts nova expectedCount 8→9 + tests/unit/ipc-split-guard.test.ts nova.ts 守恒 8→9(均附如实注释)。
8. i18n: models.cliHistory* 七键(zh/en 对称): Load/Empty/Fail/Issues({count})/DeltaAdded({items})/DeltaFixed({items})/DeltaNone; 单花括号 named 插值(inc-344 vue-i18n 教训: 禁裸双花括号)。

## 五 偏离与如实声明

- 不做 finding 级持久状态机(SonarQube Fixed 状态存储): 只呈现相邻运行差分, 不记录 finding 生命周期 —— 诊断历史是观测面不是工单面, 状态机属过度设计。
- 不做 new code 边界维度(无代码行归属)。
- 不做历史过滤/搜索(finding 过滤面另属 backlog): 20 条封顶下全量时间线可扫, 过滤暂无必要。
- 时间戳格式化用 Date.toLocaleString()(桌面应用本地化口径), 不引第三方日期库。
- 差分行呈现 finding message(人类可读), checkId 仅作比较身份键不上 UI。
- 首次全量暴露事件守卫之外两处 nova 域金丝雀(ipc-channel-registry expectedCount 8→9, ipc-split-guard nova.ts 守恒 8→9): 通道登记完整性以全量为准, 定向集不可覆盖全部金丝雀; 已修正并复验。
## 六 测试

- audio-cli-history-diff.test.ts 新文件 8 例: 新增/修复/still present(同 checkId 内容变化不进入差分)/空对空/复发语义(消失后复现按新增重新计)/顺序保持/不改动入参/重复 checkId 集合语义。
- nova-audio-cli-history-handler.test.ts 新文件 3 例: 有历史信封返回条目(最旧到最新 + recordedAt 数值)/无历史文件缺失返回空数组/损坏历史文件不阻塞读取侧。registerNovaIpc 真登记 + ipcMain.handle mock 捕获, TestHost 每用例清目录。
- use-audio-cli-settings.test.ts 新 describe 6 例: 初始 null 诚实态/加载成功时间线最新在前与差分计算(新增 ffmpeg-missing + 修复 command-not-found, 最旧行 delta null)/空历史与未加载区分/损坏条目形状防御/失败响应错误直传/加载异常提示携带错误信息。
- 定向: 10 文件 103 例全绿(含 ipc-event-channel-guard 311 计数 + preload 守卫族四件 + 启动诊断回归)。门禁: eslint 改动 13 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7938 passed, 0 failed, 36 skipped, 564 文件, 时长 604.77s。

## 七 Backlog 增量

- 本轮兑现: 诊断历史对比面(inc-354 backlog 首项兑现)—— 历史读取侧就位, 时间线 + 相邻条目比较(SonarQube 分析间语义)。
- 新增候选(优先序): 历史行展开完整 findings 面(点击行查看当次完整诊断, 与面板折叠/展开面合流); 历史导出面(userData JSON 一键导出, 排障附证); 诊断触发来源标签面(启动/复核/手动入历史条目, 需 recordedAt 之外的 source 维度)。
- 既有 backlog 如实顺延: finding 过滤面(checkId/severity, openclaw skip/only 等价); finding CI 白名单面; docsUrl 字段面; warning 级检查面; severity 启动行为面(需产品决策); 启动诊断时间戳显示面(历史时间线已消费 recordedAt, 当次结果时间戳仍缺); 安全模式请求取消面; RecoveryBanner i18n 化面; 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面; 诊断结果面板中文化映射面; prompt 长度截断面; 模型在位检测面; 占位符模板极端形态 hazard 盘点面。