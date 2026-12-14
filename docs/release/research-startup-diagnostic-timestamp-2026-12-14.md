# 调研报告: 启动诊断时间戳显示面 —— 缓存新鲜度维度(inc-369)

## 一 问题与动机

启动自动诊断结果在面板以「启动自动诊断」来源标签呈现(inc-351 面板复用 + inc-356 来源标签), 但用户无法得知该结果何时产生 —— 缓存产生于进程启动时, 用户稍后打开设置页看到的仍是旧结果, 新鲜度不可感知。Settings.vue L508 注释早已声明「启动来源标签声明缓存新鲜度」的意图, 本面补齐该意图: 来源标签伴随诊断产生时刻。

历史条目 recordedAt(inc-354)已有同语义时刻维度, 本面把该语义延伸到进程级缓存 —— 诊断数据的时间维度与内容维度同等重要, 新鲜度披露是信任前提。checkId 身份键面已闭环(inc-359/361/366/368)—— ranAt 为信封伴随字段不触碰任何既有轴, 旧信封无字段即不渲染, 前向兼容零结构变更。

## 二 取证

- 外部证据(GitHub 代码搜索 + contents 接口, 2026-12-14, 令牌认证):
  - openclaw/openclaw extensions/knowledge/src/scan-result.ts(sha=877fa8e, 归档 .tmp-build-logs/openclaw-scan-result-inc369.ts 406 bytes): ScanResult 契约携 `checkedAt: string` —— 扫描/健康检查结果契约自带「检查时刻」维度, 直接类比本面;
  - openclaw/openclaw packages/gateway-protocol/src/schema/cron.types.ts(sha=526b5af, 归档 .tmp-build-logs/openclaw-cron-types-inc369.ts 2993 bytes): CronJob state 携 `lastRunAt: string | null` + `lastRunAtMs: number | null` 双表示 —— 最近运行时刻为既定投影维度(可空如实);
  - 代码搜索 repo:openclaw/openclaw: checkedAt 92 命中 / ranAt 0 / lastRunAt 195 —— 时间戳维度在 openclaw 结果契约中普及。
- 本地证据(行号为改动前基线):
  - AudioCliStartupDiagnostic.ts: 进程级缓存 stored 无时间戳维度; 提交处 `stored = d` 是唯一时刻锚点; reset 清缓存无时刻;
  - nova.ts L156-162: audioCliStartup handler 信封 { success, data }, data 为 AudioCliDiagnostic(诊断/历史/导出三面共享契约);
  - useAudioCliSettings.ts: load 直接赋值 res.data(无逐字段拷贝); save 清空流程 L153; IpcNovaAudioCliApi 本地镜像契约;
  - Settings.vue L510 来源标签行; L566 历史行 formatHistoryTimestamp(row.recordedAt) 同口径先例; L508 注释意图声明;
  - channelRegistry audioCliStartup response: AudioCliDiagnostic —— registry schema 描述 data 载荷, 信封伴随字段不触碰该契约(纯类型级文档, 无运行时校验层)。

## 三 行业交叉参照

- openclaw ScanResult.checkedAt: 结果契约自带检查时刻 —— 本面 ranAt 同构(差异: openclaw 为 string ISO 形态, 本仓循 recordedAt 先例用 epoch ms 单表示)。
- openclaw CronJob.lastRunAt/lastRunAtMs: 最近运行时刻为可空投影维度 —— 可空如实(未提交为 null), 与本面诚实重试语义一致。
- k8s Event eventTime/lastTransitionTime(inc-354/356 已引 k8s Event provenance 词汇): 事件时刻是 provenance 既定维度; 历史条目 recordedAt 即其等价物, 本面延伸至缓存信封。
- SonarQube 分析时间戳语义(inc-355 分析间语义先例): 诊断数据的时间维度价值 —— 新鲜度披露是信任前提。
- 学术侧无直接对应: 诊断新鲜度显示属工程实践(如实声明)。

## 四 设计与实现

1. 打点: storedAt 模块状态(epoch ms | null); 缓存提交时 `storedAt = Date.now()`(诊断完成时刻; 失败/代际作废不打点, 诚实重试语义不变)。
2. 暴露: peekStartupAudioCliDiagnosticAt() 只读查询(不触发运行, 循 peek 纪律)。
3. 传递: IPC 信封级 ranAt 伴随字段(data 契约 AudioCliDiagnostic 不变; 旧渲染端忽略新字段, 前向兼容 —— 循 inc-356 source / inc-368 docsUrl 附加字段纪律); 无新 IPC 通道(312 不变)。
4. composable: cliStartupDiagnosticAt ref; load 形状防御(仅数值贯穿, 旧信封/损坏形态 → null); save 清空流程同步清空时刻(陈旧的不仅是结果); export 贯穿渲染端。
5. 渲染: 来源标签行伴随 `· <toLocaleString 时刻>`(v-if ranAt 存在; 按需诊断不显示 —— 用户刚点击, 新鲜度自明); 复用 formatHistoryTimestamp(不引第三方日期库纪律)。
6. 零 i18n 变更: 复用 cliDiagSourceStartup 标签 + 通用分隔符, 无新键。
7. BUILTIN_TOOLS 42 不变; 无新配置键(谓词不动)。
## 五 偏离与如实声明

- openclaw ScanResult.checkedAt 为 string(ISO 形态); 本仓循 recordedAt 先例用 epoch ms 单表示 + 渲染端本地化, 不采 openclaw cron 的 string + ms 双表示。
- ranAt 为信封伴随字段而非 data 字段: data 契约(AudioCliDiagnostic)被诊断/历史/导出三面共享, 时间戳属启动缓存信封独有维度, 入 data 会污染共享契约。
- 时刻为缓存提交时刻(含 spawn 检测耗时)而非运行起始时刻 —— 与 recordedAt(历史记录时刻)语义对齐。
- 缓存命中 ranAt 为原提交时刻不重打 —— pull-or-run 不改变结果产生时间, 诚实新鲜度。
- Settings.vue 无组件级测试: 本仓纪律不为单面破例; 模块层 5 新例 + composable 层 3 新例覆盖。
- 学术侧无直接对应(诊断新鲜度显示属工程实践)—— 如实声明。

## 六 测试

- audio-cli-startup-diagnostic.test.ts: 新 describe 5 例(初始 null / 提交后区间内有限数 / 缓存命中原时刻不重打 / reset 清空 / 失败不缓存无时刻)。
- use-audio-cli-settings.test.ts: 新 describe 3 例(ranAt 数值贯穿 / 旧信封无 ranAt → null / 非数值 → null 形状防御)。
- i18n parity 与 i18n-key-audit 自动覆盖(本面零新键)。
- 定向 6 文件 201 例全绿。
- vue-tsc --noEmit 通过(v-if 同元素收窄成立); eslint 改动 7 文件通过。
- 全量 Vitest 8046 passed, 0 failed, 36 skipped, 565 文件, 时长 604.55s。

## 七 Backlog 增量

- 启动诊断时间戳显示面兑现(本面)。本轮不做(backlog 如实挂账): severity 启动行为面(需产品决策); 过滤面历史应用评估; 导出信封 version 字段面(联动导入面); 诊断历史导入面; 导出路径记忆面; 安全模式请求取消面; RecoveryBanner i18n 化面; 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面。