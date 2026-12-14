# 调研报告: 启动诊断结果面板复用面 —— 单一结果面 + 来源标签 + 健康静默(inc-351)
日期: 2026-12-14
迭代: inc-351
主题: 按需诊断与启动自动诊断的结果共用单一结果面板。composable 新增 cliActiveDiagnostic(按需优先; 启动结果仅 findings 非空时回退呈现)与 cliDiagnosticFromStartup(来源标签驱动); Settings 簇外警示行移除 —— 黑盒计数被完整明细取代; 来源标签如实声明应用启动缓存新鲜度。
## 一 问题与动机

- inc-347/348/349 的诊断面存在信息不对称: 按需诊断(点「诊断」按钮)有完整 findings 面板; 启动自动诊断只有簇外警示行(仅 error 级计数)。用户看到「启动诊断发现 N 项配置问题」却看不到明细, 除非重新运行诊断。
- 启动诊断数据(cliStartupDiagnostic)在 composable 中常驻(启动时缓存), 但其 findings 完全没有被渲染面消费 —— 数据在位而呈现缺位。
- 用户价值: 启动诊断明细直接可见(error danger 红 + info secondary); info 级问题(如 placeholder-unset)也从启动面浮出; 来源标签让用户知道该结果是启动缓存, 启动后的配置变更可能未反映。
## 二 取证

- openclaw doctor health-contract(归档 .tmp-build-logs/openclaw-doctor-health-contract.md, inc-348/349): findings 六字段契约(checkId/severity/message/path/fixHint/category); 数据面与过滤面分离 —— gateway doctor 文档明言 JSON includes every inspected store independent of the finding severity filter; read-only lint 模式(只报告不修复); repair 后重跑 detect 验证(新鲜度靠重跑, 不靠猜测)。
- openclaw-gateway-doctor.md(本轮复读): doctor 按读者任务组织七页; 「an older readable state or agent schema still reports its version and pending migrations」—— 旧状态如实呈现纪律。
- VS Code Problems 面板(本轮 GitHub 活体核实): microsoft/vscode src/vs/workbench/contrib/markers/browser/ 目录(markersView.ts / markersTable.ts / markersModel.ts / markersFileDecorations.ts 等)—— 多来源诊断聚合进单一面板, 每条诊断带来源归属, 源仍报告期间持续呈现。
- k8s conditions(lastTransitionTime / observedGeneration)与 systemctl status(since 时间戳): 缓存态诚实纪律 —— 呈现旧状态时显式声明其时刻/世代, 不冒充新鲜。
## 三 行业交叉参照

- VS Code Problems 面板 ↔ 本方 cliActiveDiagnostic 单一结果面: 多来源(按需/启动)聚合进单一面板 + 来源标签(cliDiagnosticFromStartup 驱动 cliDiagSourceStartup)同构。差异: VS Code 面板在源报告期间持续呈现; 本方启动来源循 doctor 纪律健康静默(findings 为空不被动报告)。
- k8s conditions / systemd status ↔ 本方来源标签: 缓存新鲜度诚实(标签文案明示「应用启动时缓存; 启动后的配置变更可能未反映」)。
- openclaw doctor repair-then-re-detect ↔ 本方按需优先: 新鲜度由用户触发的重跑提供(按需结果覆盖启动回退), 系统不静默修改不猜测。
## 四 设计与实现

1. composable(src/composables/useAudioCliSettings.ts): cliActiveDiagnostic computed —— 按需(cliDiagnostic)优先(用户显式触发, 反映当前配置新鲜度); 否则回退启动结果且仅当 findings 非空(inc-348/349 健康静默纪律保持: 健康态不被动报告; 按需结果不受此限 —— 显式请求即反馈, 含 cliDiagOk)。cliDiagnosticFromStartup computed —— 按需为 null 且激活结果存在 → true。
2. Settings.vue: 结果区面板消费 cliActiveDiagnostic(原 cliDiagnostic); 启动来源时来源标签行置面板首行(secondary 色); 警示行移除(黑盒计数被完整明细取代; 注意力信号由 error finding danger 红行承接, 避免重复呈现); cliStartupAttentionCount computed 随之移除; 解构移除无引用的 cliDiagnostic / cliStartupDiagnostic(cliDiagnosing 保留)。
3. i18n(src/locales/zh-CN.ts / en-US.ts): cliStartupIssues 对称移除(唯一消费方删除); cliDiagSourceStartup 新增(zh/en, 无插值 —— 规避 @intlify 裸双花括号编译陷阱, inc-344 教训)。i18n-key-audit 三检查(zh 覆盖 / en 覆盖 / 两语言对称 + 审计有效性护栏)保持绿。
4. IPC 面不变: 两诊断通道形状不变; 无新通道; 守卫计数 309 不变; d.ts 不动。
5. 测试: composable 数据面 5 新例(初始 / 按需优先含健康结果 / 启动回退 / 启动健康静默 / 按需覆盖启动)。
## 五 偏离与如实声明

- 警示行移除是产品决策变更(inc-348 引入的面被复用面板取代): 信息严格增加(计数 → 全明细), 注意力信号由 danger 红 finding 行承接, 避免重复呈现。
- 启动健康(零 finding)不呈现任何东西(健康静默)—— 与 VS Code 面板持续呈现源诊断略异, 本方 doctor 纪律优先(无需动作不发 finding, inc-349)。
- 来源标签只在启动来源时出现(按需来源用户刚点击, 无需标签)—— 避免噪音, 循「无需动作不发 finding」纪律。
- Settings 面板行渲染无直接单测(composable 数据面覆盖 + vue-tsc + 人工验收, 循 inc-347/349 既定状态)。
- 无新 IPC 通道, 守卫计数不变。
## 六 测试

- use-audio-cli-settings.test.ts 新 5 例: 初始 active null / fromStartup false; 按需优先(按需健康结果也呈现 —— 显式请求即反馈, 不受启动静默纪律限制); 启动回退(按需 null + 启动 findings 非空 → active = 启动结果, fromStartup true); 启动健康静默(启动 findings 空 → active 保持 null, 健康态不被动报告); 按需覆盖启动(两者并存 → active = 按需结果, fromStartup false)。
- 定向: IPC 四守卫 194/194(通道面不变复核); i18n-key-audit + i18n + Settings 视图挂载 + composable 4 文件 56 例全绿; 门禁: eslint 改动 5 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7898 passed, 0 failed, 36 skipped, 560 文件, 时长 604.32s。
## 七 Backlog 增量

- 本轮兑现: 启动诊断结果面板复用面(单一结果面 + 来源标签 + 健康静默)—— inc-350 backlog 首项兑现。
- 继续挂账: 恢复模式路径接线评估; 启动诊断配置变更失效面; 启动诊断历史持久化面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面; 诊断结果面板中文化映射面; 诊断历史对比面; finding 过滤面; finding CI 白名单面; docsUrl 字段面; warning 级检查面; severity 启动行为面; prompt 长度截断面; 模型在位检测面; 占位符模板极端形态 hazard 盘点面。
- 本轮新增挂账: 启动诊断时间戳显示面(k8s lastTransitionTime / systemd since 同构 —— 来源标签现静态文案, 真时间戳需主进程侧时间戳字段, 与配置变更失效面联动); 面板折叠/展开面(findings 条数多时折叠为摘要行, VS Code Problems 面板折叠交互等价)。
