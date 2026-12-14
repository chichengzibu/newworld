# 调研报告: 诊断历史来源标签面 —— source 维度贯穿 + 时间线来源标签(inc-356)

## 一 问题与动机

inc-353/354/355 建成启动诊断三部曲: 配置变更失效与复核(代际守卫 + 防抖复核)、历史持久化(AudioCliDiagnosticHistory userData 落盘)、历史对比(时间线 + 相邻差分)。但历史时间线只回答「何时跑过、结果如何」, 不回答「这条历史为何存在」—— 启动 fire-and-forget 自动记录、配置变更后防抖复核、用户按需拉取, 三种触发混在同一时间线无从区分。排障时来源决定新鲜度置信: 启动自动记录的结果可能早于最近一次配置变更, 而复核/拉取结果必然反映变更后状态。

本迭代为历史条目补全 source(触发来源)维度: startup / recheck / pull, 写入时携带, 读取零推断。用户价值: 时间线来源标签一眼区分「自动记的」与「我跑的」, 启动警示行、设置页时间线、排障附证三个口径共享同一 provenance 口径。

对标结论: 取 k8s Event 来源字段(Source/ReportingController/ReportingInstance)与 systemd journal originating-process 字段(_PID/_COMM/_EXE, the process the journal entry originates from)的同构纪律; 桌面单进程单实例, 只取单层 source, 不做分层。

## 二 取证

- k8s Event 来源三层字段(types.go 活体取证, 本地归档 .tmp-build-logs/k8s-core-types.go):
  - Source(8334 行): the component reporting this event —— 事件来源组件名;
  - ReportingController(8370 行): e.g. kubernetes.io/kubelet —— 报告控制器域名;
  - ReportingInstance(8374 行): e.g. kubelet-xyzf —— 具体报告实例。
  桌面诊断单进程单实例, 三层分层退化为单层 source(见五 偏离声明)。
- systemd journal-fields.xml(api.github.com contents 接口抓取归档 .tmp-build-logs/systemd-journal-fields.xml, 30823 bytes; freedesktop.org 与 raw.githubusercontent.com 本轮不可达, 如实声明):
  - _PID/_UID/_GID: the process the journal entry originates from —— 每条记录写入时携带来源身份;
  - _COMM/_EXE/_CMDLINE 同口径: 进程身份三件套;
  - PRIORITY(0-7, syslog 兼容)与 _BOOT_ID(boot 会话维度): 严重度与会话口径, 本轮不采纳(见五)。
  纪律提炼: provenance 写入时随记录落盘, 读取侧零推断 —— 本迭代 source 字段同构。
- Windows Event Log Source 列: 桌面平台等价物(事件来源名称列), 广为人知概念, 本轮未抓一手证据, 如实声明于三。
- 调研笔记: .tmp-build-logs/inc356-research-notes.md。

## 三 行业交叉参照

- Windows 事件查看器: Source 列是事件列表的一等公民 —— 时间线来源标签同构参照(其 Source 为发布组件名, 我们的 source 为触发口径, 维度不同而纪律相同: 每行自述出处)。
- SonarQube(inc-355 已取证): 分析本身无来源维度(分析即分析, 触发方式不记录)—— 不适用; 本迭代 source 为桌面诊断场景特有口径(启动/复核/拉取三种触发面)。
- openclaw doctor / VS Code: 均无诊断历史, 更无来源维度 —— 竞品缺口, 本迭代在 k8s/systemd 纪律本地化之上先行。
- Chrome DevTools Issues / Windows 事件查看器时间线交互: 沿用 inc-355 结论(按需加载, 时间线最新在前), 本轮无改动。

## 四 设计与实现

七决策:

1. 来源枚举 AudioCliDiagnosticHistorySource = startup | recheck | pull(AudioCliDiagnosticHistory.ts 导出): startup = 启动 fire-and-forget / recheck = 配置变更防抖复核 / pull = pull-or-run 缓存缺位补跑(缺省口径, 含渲染端保存后重拉经 IPC 触发)。
2. 条目形状: AudioCliDiagnosticHistoryEntry.source 可选字段 —— append(diagnostic, source?) 仅在提供时写入; list() 副本携带 source; 旧条目(inc-354 起既有落盘)无此字段, 读取侧不崩(向后兼容, 不迁移不回填)。
3. options 贯穿: StartupDiagnosticOptions.source 可选; 代际失配重试经原 opts 透传(递归调用共享同一 opts 对象), source 口径不随重试漂移。
4. recorder 接缝升级: setAudioCliDiagnosticHistoryRecorder 签名 (d, source) 双参; 调用点 historyRecorder(d, opts.source ?? pull) —— 未指定调用共享 pull 缺省口径。main.ts 三处接线: 启动 fire-and-forget 传 startup, 配置变更防抖复核传 recheck, IPC 拉取 handler 无 opts(缺省 pull)。
5. 渲染端镜像: AudioCliDiagnosticHistorySourceView 本地镜像类型(渲染端不 import electron 类型, inc-355 镜像纪律延续); entry/row 视图增 source; cliHistoryRows 携带; 形状防御 filter 保留整条目(source 天然贯穿, 零改动)。
6. 文案映射: formatHistorySource(source?) —— 三来源三键映射, 缺失与未知值回退 cliHistorySourceUnknown(历史记录); Settings.vue 时间线时间戳旁来源标签 span(次要色, 与状态行同层)。
7. i18n: models.cliHistorySource* 四键 zh/en 对称(启动自动诊断 / 配置变更复核 / 按需拉取补跑 / 历史记录); 无新 IPC 通道(311 不变)—— 条目形状经既有 nova:audio:cli:history 通道自动携带, channelRegistry/preload 类型零改动, 金丝雀零变更。

## 五 偏离与如实声明

- 单层 source, 不做 k8s 三层分层: ReportingController/ReportingInstance 未做 —— 桌面单进程单实例, 分层无区分度(取证见二)。
- 不做 journal 进程身份(_COMM/_EXE/_PID)与 PRIORITY 维度: 桌面诊断无多进程来源, 无 syslog 严重度兼容需求。
- 旧条目不回填 source: 读取侧回退历史记录标签, 不改写数据 —— 改写等于为历史臆造 provenance, 违背写入时携带纪律的镜像面。
- Windows Event Log Source 列为广为人知概念参照, 未抓一手证据, 如实声明。
- source 是口径标签不是信任级标签: 启动结果不附加额外新鲜度警示(启动警示行口径不变), 新鲜度判断留给用户结合时间戳与来源。

## 六 测试

- audio-cli-diagnostic-history.test.ts 新增 3 例: append 带 source 落盘往返(新实例重读携带 source)/ append 不带 source 条目无字段/ 旧格式文件(entries 无 source 字段)向后兼容读取不崩且新旧混排共存。
- audio-cli-startup-diagnostic.test.ts 新增 3 例: 显式 source 到达(recorder 收到 startup)/ 未指定缺省 pull / 代际失配重试经原 opts 贯穿 recheck 且仅记录一次(陈旧结果不记录)。
- use-audio-cli-settings.test.ts 新增 2 例: 时间线行携带 source(最新在前 recheck/startup/无 source 三行)/ formatHistorySource 三来源加缺失与未知值回退。
- 定向: 5 文件 75 例全绿(含 nova-audio-cli-history-handler 与 config-store-change 回归)。
- 门禁: eslint 改动 10 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7946 passed, 0 failed, 36 skipped, 564 文件, 时长 608.57s。

## 七 Backlog 增量

- 本轮兑现: 诊断触发来源标签面(inc-355 backlog 首项兑现)—— source 维度贯穿(options.source → recorder → append)+ 时间线来源标签 + 旧条目向后兼容。
- 新增候选(优先序): 历史行展开完整 findings 面(点击行查看当次完整诊断, 与面板折叠/展开面合流); 历史导出面(userData JSON 一键导出, 排障附证); finding 过滤面(checkId/severity, openclaw skip/only 等价)。
- 既有 backlog 如实顺延: finding CI 白名单面; docsUrl 字段面; warning 级检查面; severity 启动行为面(需产品决策); 启动诊断时间戳显示面(历史时间线已消费 recordedAt, 当次结果时间戳仍缺); 安全模式请求取消面; RecoveryBanner i18n 化面; 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面; 诊断结果面板中文化映射面; prompt 长度截断面; 模型在位检测面; 占位符模板极端形态 hazard 盘点面。