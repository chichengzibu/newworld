# 调研报告: 启动音频 CLI 自动诊断面 —— main.ts 启动 wire / nova:audio:cli:startup / Settings 启动警示行(inc-348)

日期: 2026-12-14
迭代: inc-348
主题: 补上 openclaw doctor 的另一半 —— 启动自动诊断。主进程启动 fire-and-forget 跑一次 diagnoseAudioCli 并进程级缓存; 新增拉取通道 nova:audio:cli:startup(pull-or-run); Settings CLI 簇在启动诊断有 issues 时显示一行警示。用户零操作即可见音频 CLI 健康问题(日志 + 设置页)。

## 一 问题与动机

- inc-347 挂账兑现: 按需诊断面已交付(Settings 诊断按钮), 但启动自动诊断仍未接线 —— openclaw 的 gateway doctor 在网关服务路径上跑健康检查(启动期自动检查), 本方此前只有手动面, 诊断能力仍是「工具」而非「体检」。
- 用户价值: CLI/ffmpeg 缺位时, 应用启动即见 warn 级日志与设置页一行警示, 无需主动点诊断; 缺位问题在用户发现语音转写不可用之前就被点名。
- IPC 登记纪律(inc-347 实地核实): 新通道必须带真实渲染端消费者 —— 本通道消费者 = Settings 警示行(loadAudioCliStartupDiagnostic onMounted 拉取)。

## 二 取证

- 本轮活体调研(api.github.com code search + contents API; openclaw/openclaw stars 396k+, doctor 文档树实存: docs/cli/doctor.md / docs/gateway/doctor.md / docs/cli/doctor/{lint,checks,running,recovery,health-contract}.md / src/commands/doctor.ts):
  - docs/cli/doctor/health-contract.md(全文存 .tmp-build-logs/openclaw-doctor-health-contract.md): detect(ctx) -> HealthFinding[], repair? 仅 --fix 下运行, detect/repair 严格分离; finding 字段 checkId(稳定 id 供过滤与 CI 白名单)/severity(info-warning-error)/message/path/fixHint(具体下一步; 无需动作时说明)/category(fix-now-recommended-historical)/docsUrl; 不可读的克隆/存储 → skipped-inspection warning 不中止其余检查; repair 后重跑 detect 验证, 仍存在 → repair warning 不当作已修复。
  - docs/gateway/doctor.md(全文存 .tmp-build-logs/openclaw-gateway-doctor.md): doctor 是 repair+migration+健康检查工具, 分七页文档; gateway doctor 在网关服务路径上跑健康检查(启动期自动检查面); 只读 --lint 与 --fix/--repair/--dry-run 分级; 启动检查与手动 doctor 是两个面, 同一检查内核。
- inc347-research-notes.md(复用): IPC 登记纪律(channelRegistry 单一真源 + 编译期断言 + 守卫计数金丝雀 + contract-guard 闭环)与本域设计决策。
- 行业诊断模式交叉参照(公开常识): systemd 服务健康检查 / k8s liveness-readiness probe / Windows 性能监视器 —— 启动期自动体检 + 按需复核双面, 只报告不自动动作(修复属独立显式面)。

## 三 行业交叉参照

- openclaw gateway doctor 启动检查 ↔ 本方 main.ts fire-and-forget 启动诊断: 同一检查内核(diagnoseAudioCli), 两个面(启动快照 + 按需复核), 与 openclaw 启动检查/手动 doctor 分离一致。
- openclaw detect/repair 分离 ↔ 本方只 detect 不 repair(inc-346/347 纪律延续, 自动应用挂账)。
- openclaw 单检查失败隔离(不可读 → warning 不中止) ↔ findCliOnPath 永不抛(spawn 失败吞为缺位); 启动诊断失败不影响启动链路(fire-and-forget + catch 日志)。
- k8s/systemd 健康检查: 只报告不自动重启(修复属独立策略面) —— 本方警示行 + 日志, 无自动应用。

## 四 设计与实现

1. 新模块 electron/llm/AudioCliStartupDiagnostic.ts: 进程级结果缓存(stored)+ 在飞共享(inflight 重入守卫)。成功缓存; 失败清在飞标记不缓存(可重试, 诚实重试语义, 不吞错误 —— 错误信封由 handler 承载)。runner 注入缝(默认 diagnoseAudioCli), 单测无需 vi.mock 即测重入/失败路径。
2. 新通道 nova:audio:cli:startup(pull-or-run): handler await runStartupAudioCliDiagnostic() —— 启动 wire 已跑过则回缓存; 未跑(早期拉取)补跑一次。两处调用经重入守卫共享同一结果与同一 spawn 次数。registry schema: request never, response AudioCliDiagnostic。
3. channelRegistry.ts: novaChannels.audioCliStartup 常量 + NovaChannelSchemas.audioCliStartup; 编译期断言 NovaSchemaKeysMatchChannelKeys 保持一致(加通道必须同步加 schema)。
4. nova.ts handler: { success: true, data: await runStartupAudioCliDiagnostic() } / catch { success: false, error }(防御性信封与域内一致)。
5. preload: channels.ts NOVA_AUDIO_CLI_STARTUP 常量 + system.ts getAudioCliStartupDiagnostic(): Promise<IpcResponse<AudioCliDiagnostic>>。
6. main.ts 启动 wire: CrashReportCollector.install() 之后(正常启动路径)fire-and-forget; issues → log.warn('[AudioCliStartup] ...'), 健康 → log.info。恢复模式路径(main.ts 第二处 install)不接线 —— 降级路径超出本轮范围, 如实声明挂账。
7. 渲染端: composable 加 cliStartupDiagnostic ref + loadAudioCliStartupDiagnostic()(失败/无通道/data 缺 issues 静默保持 null —— 启动警示是增强面非关键路径, 不弹错误); Settings.vue onMounted 与 loadAudioCliSettings 并列调用(void 不阻塞); CLI 簇结果区后加独立 v-if 警示行(条件含 !cliDiagnostic —— 手动诊断结果在时以手动面为准; 仅 issues 非空显示, doctor 纪律健康不报告)。named 插值 {count}(cliSaveFail {error} 先例, 安全; 裸双花括号纪律遵守)。
8. d.ts 不动(循 inc-347 决策: nova 属渐进迁移兜底, 渲染端本地接口转型)。
9. 守卫计数三处: event-guard registryWires 308→309 + history 注释续记; registry test nova expectedCount 7→8; split-guard 'nova.ts': 7→8 + 测试名 nova7→nova8。contract-guard 闭环: preload invoke ↔ nova.ts handler。

## 五 偏离与如实声明

- 新增 1 条 IPC 通道(308→309): 启动警示行是真实渲染端消费者, contract-guard #4 闭环防死通道。
- 启动即 spawn where/which(快命令, 5s 超时守卫, fire-and-forget 不阻塞启动); 未配置态仍跑候选检测(2-3 次 spawn), 成本可控。
- 结果进程级缓存: 用户改配置后启动警示行不自动刷新 —— 手动「诊断」按钮是新鲜面, 两面语义不同(启动快照 vs 按需复核), 与 openclaw 启动检查/手动 doctor 分离一致。
- 恢复模式路径不接线(降级路径, 最小范围); 挂账评估。
- 不做渲染端通知中心/toast(规避既往通知栏干扰类问题); 启动警示仅设置页一行 + 日志。
- 结构化 finding 分级(openclaw health-contract 的 severity/checkId/fixHint)未做, 挂账 —— 现 issues 串已点名精确配置路径(fixHint 纪律同构), 分级是明确演进方向。
- Settings.vue 警示行无直接单测: composable 覆盖五态 + vue-tsc + 人工验收(与 inc-347 按钮同状态)。

## 六 测试

- 新 tests/unit/audio-cli-startup-diagnostic.test.ts 7 例: peek 初始 null / 成功缓存 peek 可得 / 二次命中缓存 runner 只一次 / 并发在飞共享结果同一 runner 一次 / 失败不缓存 rejection 后重试可成功 / reset 清空 / spawnImpl+homeDir 透传 runner。
- use-audio-cli-settings.test.ts +5 例(inc-348 启动诊断拉取): 成功填充 / 失败响应保持 null 不弹错误 / data 缺 issues 保持 null / 无 nova 通道保持 null 不抛 / 通道抛异常保持 null 不抛。
- 守卫计数同步: ipc-event-channel-guard registryWires 308→309(注释 history 续 inc-348); ipc-channel-registry nova expectedCount 7→8; ipc-split-guard nova.ts 逐文件计数 7→8 + 测试名 nova8。
- 定向: IPC 四守卫 194/194, 功能定向 61/61(新模块 7 + composable 22 + 既有 audio-cli-settings + Settings 视图); 门禁: eslint 改动 15 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7881 passed, 0 failed, 36 skipped, 560 文件, 时长 599.80s。

## 七 Backlog 增量

- 本轮兑现: 启动自动诊断面(main.ts 启动 wire / nova:audio:cli:startup / Settings 启动警示行)—— inc-347 挂账清理。
- 继续挂账: provider 转写面时长限制面; language 提示配置化; echoTranscript 出站回显面; {{Language}}/{{Prompt}} 占位符面; 归一产物复用面; 转写质量反馈面; 格式探测面(ffprobe 流信息 → 自动归一决策); 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面; 诊断结果面板中文化映射面; 诊断历史对比面。
- 本轮新增挂账: 启动诊断结果面板复用面(当前仅一行警示, 完整结果复用手动诊断结果区结构); 恢复模式路径启动诊断接线评估; 启动诊断配置变更失效面(ConfigStore 变更触发重跑); 结构化 finding 分级面(severity/checkId, openclaw health-contract 等价); 启动诊断历史持久化面(跨启动对比)。