# 调研报告: 启动诊断历史持久化面 —— AudioCliDiagnosticHistory userData 持久化 + recorder 接缝(inc-354)

## 一 问题与动机

启动音频 CLI 诊断(inc-348)的结果目前只有进程级内存缓存: 进程退出即丢。三个具体痛点:
1. 用户反馈语音转写不可用时, 开发者无法复盘当时的诊断状态 —— 排障没有历史锚点;
2. 配置变更失效面(inc-353)复核后产出新诊断结果, 但新旧结果无法比较(配置变更改好了什么、改坏了什么)—— 缺时序数据面;
3. 竞品对标: k8s Event 是对标对象中唯一完整的诊断历史 + 保留策略先例, 我们缺这个面。

评估结论: 能力缺口在历史持久化而非诊断能力。本迭代只交付写入侧(持久化面 + recorder 接缝); 读取侧(对比面 UI + IPC)属 inc-355, 遵守 IPC 纪律禁死通道。

## 二 取证

- k8s core types.go 活体抓取: .tmp-build-logs/k8s-core-types.go(master 分支 staging/src/k8s.io/api/core/v1/types.go, 493890 bytes, 2026-12-14 抓取)。type Event struct 位于 8314 行: FirstTimestamp/LastTimestamp(首次与最近发生时间)、Count(累计次数)、EventTime(微秒精度首次观测)、Series *EventSeries(序列合并: Count + LastObservedTime)、Type(Normal/Warning 严重度)、Reason/Message(机器可读 + 人类可读双描述)。
- 本地先例 ErrorLedger(electron/core/ErrorLedger.ts): 懒 load + 损坏从空 + append push + cap slice(-MAX_RECORDS=500) + flush 吞失败 + 同步写可接受。
- 本地先例 CrashReportCollector(electron/insight/CrashReport.ts): getHost().getPath('userData') 路径模式 + MAX_REPORTS=50 轮转 prune。
- openclaw doctor 归档契约(openclaw-doctor-health-contract.md / openclaw-gateway-doctor.md): repair-then-re-detect 纪律 —— 修复后必须重新检测产出新结果。
- 调研笔记: .tmp-build-logs/inc354-research-notes.md。
## 三 行业交叉参照

- k8s Event 历史: 时间戳条目(first/last/eventTime)+ TTL(--event-ttl 默认 30 天)+ 数量上限 + series 合并。我们取两点: recordedAt 时间戳 + FIFO 封顶; 不做 series 合并(诊断是时点事件, 无复发合并需求)与 TTL(本地优先桌面无守护进程, 数量封顶与 CrashReportCollector 轮转同构)。
- systemd journal: 持久状态变更史, 默认持久化(非 opt-in)+ 磁盘占用封顶(SystemMaxUse 等价)。启示: 历史面默认持久化, 且必须封顶。
- Windows 可靠性监视器 / 事件日志: 事件分类 + 时间戳 + 单日志体积上限最旧覆盖 —— 桌面等价物印证封顶策略合理性。
- VS Code Startup Performance API: 仅内存态无持久化面 —— 弱参照, 如实声明: VS Code 不做启动诊断历史持久化; openclaw doctor 亦只产出当次结果; k8s Event 是对标对象中唯一完整先例, 我们在其基线上取时间戳 + 封顶两要点。

## 四 设计与实现

- 新模块 electron/llm/AudioCliDiagnosticHistory.ts: 条目结构 { recordedAt: number; diagnostic: AudioCliDiagnostic }(完整结构化结果落盘, 含 findings, 对比面可直接消费过滤); MAX_ENTRIES=20 FIFO(slice(-20)); 懒 load(损坏/缺失 → 空数组, 永不抛); flush 吞失败; list() 返回副本(最旧 → 最新), 不暴露内部数组。
- recorder 接缝(AudioCliStartupDiagnostic.ts): 模块级 historyRecorder + setAudioCliDiagnosticHistoryRecorder(fn|null); 调用点在 run() 成功回调内 stored = d 之后 return d 之前 —— 只记录已提交结果: 代际作废结果、失败、缓存命中不记录。recorder 异常吞(尽力而为), 不影响诊断结果与缓存。
- main.ts 接线: inc-348 启动诊断块之前构造 AudioCliDiagnosticHistory 并注册 recorder(recorder 先于 fire-and-forget 运行就位); 天然覆盖全部 fresh 路径: 启动 fire-and-forget / inc-353 防抖复核 / pull-or-run 补跑 / 代际重试。
- 落盘位置: <userData>/audio-cli-diagnostic-history.json, 单文件 raw JSON({ entries: [...] })。不用 persistedJson readVersionedJson(该面面向高价值配置的 schema 版本 + 损坏保全; 历史是追加型一次性数据, ErrorLedger 式 raw parse 即可)。
- 无新 IPC 通道(310 不变), 无 i18n, 无 UI 改动。
## 五 偏离与如实声明

- series 合并与 TTL 不做(理由见三): 诊断频次极低(启动 + 配置变更复核), series 合并无消费场景; TTL 需定时器守护进程, 与本地优先极简相悖, 数量封顶足够。对比面未来若需复发检测, 可由连续条目派生。
- 不去重(ErrorLedger 有 5s 窗口去重): 每次 fresh run 都是真实观测点, 去重会丢失配置变更复核的时序语义 —— 那正是对比面的核心价值。
- 本迭代只有写入侧: 历史文件暂无读取消费者(对比面属 inc-355, IPC 通道须与消费者一起登记, 禁死通道)。在此之前历史只写不读 —— IPC 纪律的必然结果, 如实声明。
- recorder 为模块级状态: 测试隔离须显式清空(setAudioCliDiagnosticHistoryRecorder(null)), 新 describe 已内建双隔离(清 recorder + reset 缓存与代际); inc-353 曾因 describe 缺状态隔离首跑失败, 教训已吸收。

## 六 测试

- audio-cli-diagnostic-history.test.ts 新文件 6 例: append+list 往返(recordedAt 时间戳 + 新实例重读落盘)/ list 副本语义(最旧 → 最新, 外部修改不影响内部)/ FIFO 封顶 20(append 25 条保留 20 裁最旧)/ 缺失文件为空不抛 / 损坏文件为空不抛 / 损坏文件 append 可恢复正常写入。TestHost 模式 + electron-setup 每用例清目录。
- audio-cli-startup-diagnostic.test.ts 新 describe 5 例: fresh run recorder 调用一次且收到已提交结果 / 缓存命中不再调用 / 失败不调用 / 代际失配重试仅记录新提交的 fresh 结果一次(作废旧结果不记录)/ recorder 抛错 run 仍成功且入缓存(吞)。
- 回归: config-store-change.test.ts 与 use-audio-cli-settings.test.ts 原样通过。
- 定向: 4 文件 58 例全绿。门禁: eslint 改动 5 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7921 passed, 0 failed, 36 skipped, 562 文件, 时长 602.48s。

## 七 Backlog 增量

- 本轮兑现: 启动诊断历史持久化面 —— inc-352/353 backlog 首项兑现, 历史写入侧就位, 为诊断历史对比面提供数据基座。
- 新增候选(优先序): 诊断历史对比面(inc-355 候选: 历史读取 UI + IPC 七点登记 + 连续条目比较); 启动诊断时间戳显示面(历史 recordedAt 已可消费)。
- 既有 backlog 如实顺延: finding 过滤面(checkId/severity, openclaw skip/only 等价); finding CI 白名单面; docsUrl 字段面; warning 级检查面; severity 启动行为面(需产品决策); 安全模式请求取消面; RecoveryBanner i18n 化面; 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面; 诊断结果面板中文化映射面; prompt 长度截断面; 模型在位检测面; 占位符模板极端形态 hazard 盘点面。