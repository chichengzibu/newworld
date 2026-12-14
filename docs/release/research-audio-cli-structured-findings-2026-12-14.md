# 调研报告: 结构化 finding 分级面 —— openclaw health-contract 等价(inc-349)

日期: 2026-12-14
迭代: inc-349
主题: CLI 诊断结果面从 issues/suggestions 平铺字符串升级为 openclaw health-contract 同构的结构化 findings(checkId + severity + message + path + fixHint + category), 替换而非并存(单一真源)。inc-347/348 的诊断面(Settings 结果区 / 启动警示行 / 启动日志)全部消费 findings, error = 需处理, info = 建议, 健康 = 零 finding。

## 一 问题与动机

- inc-347/348 交付的 issues/suggestions 平铺字符串语义扁平: 无严重度分级、无稳定标识、修复指引与问题陈述混排; 启动警示行只能数「问题条数」, 候选建议(info)与阻塞问题(error)混计。
- openclaw health-contract(inc-348 活体抓取)提供成熟契约: checkId(稳定 id, 供过滤与 CI 白名单) + severity(info/warning/error) + message + path + fixHint + category(操作者优先级, 独立于 severity)。分级与过滤面是诊断能力从「展示」演进到「策略」(按 severity 决定启动行为/功能降级)的前提。
- 用户价值: error 级问题 danger 红点名 + fixHint 独立行(安静 secondary); 纯建议不再污染警示行; 健康态(零 finding)语义明确 —— 已配置且在位时不再出现「检测到候选」噪音建议。

## 二 取证

- openclaw-doctor-health-contract.md(inc-348 活体抓取, 全文归档 .tmp-build-logs/openclaw-doctor-health-contract.md): finding 字段表(checkId/severity/message/path/line-column/ocPath/fixHint/category/docsUrl); checkId 例 core/doctor/project-clone-shape(域/检查名形态); category 在产出检查处设置, 不对自由文本分类; fixHint 纪律「say when no action is needed」; docsUrl 文档链接; 不可读 → skipped-inspection warning 不中止; repair 后重跑 detect 验证(本方不 repair, 不适用)。
- inc349-research-notes.md(本轮新增): 替换而非并存的取舍(双表面必然漂移; 消费方全在库内: main.ts 启动 wire / composable 视图接口与守卫 / Settings.vue 结果区与警示行 / 三个测试文件; AudioCliTranscription 不消费诊断字段, 爆炸半径盘点可控)+ severity/category 预留子集 + fixHint 纪律精化(candidates-detected 仅 !commandFound 产出)。

## 三 行业交叉参照

- openclaw health-contract ↔ 本方 AudioCliFinding: 字段同构(checkId/severity/message/path/fixHint/category 六项); docsUrl 为唯一缺项(无文档站点面, 挂账)。
- k8s liveness-readiness probe / systemd 健康检查: severity 分级决定 supervisor 行为(failure 重启 vs warning 记录) —— 与本方 error/info 分级同构(error → 警示行 + warn 日志, info → 仅呈现); 本方不自动阻断(诚实声明: 启动行为策略面需产品决策, 挂账)。
- Django system check 稳定规则 id(models.E001 等) / terraform validate 规则码 —— 与 checkId 纪律同构, 支撑未来过滤/白名单面。

## 四 设计与实现

1. 类型面(electron/llm/AudioCliDetection.ts): AudioCliFindingSeverity('info'|'warning'|'error', warning 预留) + AudioCliFindingCategory('fix-now'|'recommended'|'historical', historical 预留) + AudioCliFinding(checkId/severity/message/path/fixHint/category); AudioCliDiagnostic.issues/suggestions 替换为 findings(替换而非并存, 单一真源)。
2. 构造面(diagnoseAudioCli): 命令缺位 → error finding audio-cli/command-not-found(path nova.audio.cli.command, fixHint 指 PATH/完整路径配置); wavRequired 且 ffmpeg 缺位 → error finding audio-cli/ffmpeg-not-found(path nova.audio.cli.wavRequired); !commandFound 且有候选 → info finding audio-cli/candidates-detected(category recommended)。fixHint 纪律精化: 命令已在位时不产出候选建议(无需动作不发 finding) —— 健康 = findings 为空。
3. message 不再内嵌配置路径串(path 独立字段承载); doctor 点名问题纪律保持(message 仍含命令名/ffmpeg 事实)。
4. main.ts 启动 wire: attention = findings.filter(severity === 'error'); 非空 log.warn(checkId: message 拼接), 健康 log.info。
5. composable(useAudioCliSettings): AudioCliFindingSeverityView / AudioCliFindingView 镜像类型 + AudioCliDiagnosticView.findings; 启动加载守卫 Array.isArray(res.data.findings)。
6. Settings.vue: 结果区 findings 渲染(template v-for; message error → var(--el-color-danger) / info → var(--el-text-color-regular), fixHint → var(--el-text-color-secondary)); 就绪态条件 findings.length === 0; 启动警示行改 cliStartupAttentionCount computed(仅计 error 级); 注释更新。
7. IPC 面不变: response 类型名不变(形状域内演进), schema/handler/preload/守卫计数全部不变; d.ts 不动; 通道登记七点不触发。
8. i18n 不变(cliStartupIssues {count} 语义精化为 error 级计数, 文案不变)。

## 五 偏离与如实声明

- docsUrl 未做(openclaw 有文档站; 本方无 docs 站点面; 挂账)。
- warning/historical 预留未用(契约完整性优先; 产出面如实只用子集)。
- 替换而非并存移除旧字段(issues/suggestions): 消费方全在库内且守卫 + vue-tsc 保护; 无外部消费者。
- Settings finding 行渲染无直接单测(composable 数据面覆盖 + vue-tsc + 人工验收, 与 inc-347/348 同状态)。
- 无新 IPC 通道, 守卫计数不变(response 形状域内演进)。
- severity 启动行为面不自动阻断(error 仅警示, 不降级功能 —— 需产品决策, 挂账)。

## 六 测试

- audio-cli-detection.test.ts 五例断言从 issues/suggestions 迁移到 findings: 未配置 → 1 条 info(candidates-detected, message 含候选路径, fixHint 含 never changes configuration automatically); 已配置在位 → 零 finding(健康); 命令缺位 → 2 条(command-not-found error 点名 nova.audio.cli.command + candidates-detected info); ffmpeg 缺位 → 1 条(ffmpeg-not-found error 点名 nova.audio.cli.wavRequired, 候选因 commandFound 抑制); ffmpeg 在位 → 零 finding。
- audio-cli-startup-diagnostic.test.ts makeDiagnostic fixture 迁移 findings; use-audio-cli-settings.test.ts inc-347/348 fixture 与断言迁移(缺位诊断 → findings 呈现 checkId; data 缺 findings → 保持 null)。
- 定向: IPC 四守卫 194/194(通道面不变复核); 功能定向 78/78(detection + startup + composable + Settings 视图 + audio-cli-settings); 门禁: eslint 改动 7 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7881 passed, 0 failed, 36 skipped, 560 文件, 时长 602.85s。

## 七 Backlog 增量

- 本轮兑现: 结构化 finding 分级面(openclaw health-contract 等价)—— inc-347/348 诊断面语义升级。
- 继续挂账: 启动诊断结果面板复用面; 恢复模式路径接线评估; 启动诊断配置变更失效面; 启动诊断历史持久化面; provider 转写面时长限制面; language 提示配置化; echoTranscript 出站回显面; {{Language}}/{{Prompt}} 占位符面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面; 诊断结果面板中文化映射面; 诊断历史对比面。
- 本轮新增挂账: finding 过滤面(checkId/severity 过滤, openclaw skip/only 等价); finding CI 白名单面(openclaw CI allowlist 等价); docsUrl 字段面(需文档站点); warning 级检查面(旧配置格式/废弃键检查); severity 启动行为面(按 severity 决定功能降级, 需产品决策, 不自动阻断)。