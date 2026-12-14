# 调研报告: CLI 诊断暴露面 —— Settings 诊断按钮 / nova:audio:cli:diagnose(inc-347)

日期: 2026-12-14
迭代: inc-347
主题: 把 inc-346 的 diagnoseAudioCli(主进程纯 doctor 模块)暴露到生产 —— 设置页 CLI 配置簇加「诊断」按钮, 点击运行诊断, 结果(issues/suggestions/就绪态)内联呈现。openclaw doctor 的直接对标: 用户触发、用户决策、只报告不自动改配置。

## 一 问题与动机

- inc-346 挂账兑现: diagnoseAudioCli 已实现并测试, 但生产不可达 —— 用户无法在 UI 触发 doctor, 诊断能力沉睡。openclaw doctor 纪律要求用户能运行诊断并看到 issues + 精确配置路径建议。
- IPC 登记纪律(实地核实): 新增命名通道必须带真实渲染端消费者(ipc-contract-guard「每 handler 必有 preload 消费方」), 且 registry + schema + handler + preload + channels.ts + 守卫计数多点同步。诊断按钮即真实消费者, 符合登记纪律。
- 用户价值: CLI 配置缺位/ffmpeg 缺位时, 用户点一下即见精确问题(点名 nova.audio.cli.command / nova.audio.cli.wavRequired)与检测候选, 无需记忆配置键或翻日志。

## 二 取证

- inc346-research-notes.md / inc344-research-notes.md / inc324 doc(复用): openclaw doctor 纪律 —— 报告缺失命令/args 与精确配置路径, 不发明命令; 检测候选 best-effort; 只报告不自动改配置。
- inc347-research-notes.md(本轮新增): IPC 登记纪律实地核实(channelRegistry 单一真源 + 编译期 SchemaKeysMatchChannelKeys 断言 + 三守卫计数金丝雀 + contract-guard #4 闭环)+ 设计决策(落 nova 域 / 信封约定 / d.ts 兜底不动 / 渲染端本地接口转型)。
- 行业诊断模式交叉参照(公开常识): flutter doctor / npm doctor / brew doctor(环境自检, 报告缺失依赖与精确修复指引, 只读不改); Django system check / terraform validate(配置静态校验, 点名精确配置项)。共性: 诊断是「只报告」动作面, 结果结构化(问题列表 + 建议列表), 用户触发、用户决策。

## 三 行业交叉参照

- openclaw doctor ↔ 本方 diagnoseAudioCli(inc-346)↔ 本轮 Settings 诊断按钮: 只报告、不自动改配置(detection never changes configuration automatically)。
- flutter/npm/brew doctor: 环境自检报告缺失依赖 + 精确修复指引, 只读不改 —— 与本面「诊断只报告, 配置仍显式」一致; 不在启动时自动跑(挂账 onWarning 接线)。
- Django check / terraform validate: 配置静态校验点名精确配置项 —— 本方 issues 点名 nova.audio.cli.command / nova.audio.cli.wavRequired, suggestions 报告检测候选(detected local CLIs)。

## 四 设计与实现

1. 新通道 nova:audio:cli:diagnose(落 nova 域 —— nova.ts 承载启动握手/联网搜索/语音, 音频 CLI 诊断属语音主题)。wire 形态: invoke, request never, response AudioCliDiagnostic。
2. channelRegistry.ts: novaChannels.audioCliDiagnose 常量 + NovaChannelSchemas.audioCliDiagnose schema; 编译期断言 NovaSchemaKeysMatchChannelKeys 强制 schema 与通道键一致(加通道必须同步加 schema, 正确性由类型系统保障)。
3. nova.ts handler: { success: true, data: await diagnoseAudioCli() } / catch { success: false, error }; diagnoseAudioCli 永不抛, 此处仍防御性信封包裹与域内其余 handler 口径一致。
4. preload: channels.ts NOVA_AUDIO_CLI_DIAGNOSE 常量 + system.ts diagnoseAudioCli(): Promise<IpcResponse<AudioCliDiagnostic>> => ipcRenderer.invoke(...)。
5. d.ts 不动: nova 命名空间在 electron-api.d.ts 属「渐进迁移兜底」([key: string]: unknown), 渲染端经本地接口 + window as unknown 转型访问(voice.ts IpcVoiceApi 惯例), 不为单方法收编整个 nova(避免触碰既有 nova 消费方 voice.ts/main.ts/ChatInput.vue 的类型面)。
6. 渲染端: useAudioCliSettings 加 AudioCliDiagnosticView 视图接口 + cliDiagnostic/cliDiagnosing ref + runAudioCliDiagnostic(成功填充 / 失败响应 ElMessage.error(error) / 无通道 cliDiagFail / 异常携带错误信息); Settings.vue CLI 簇保存按钮旁加「诊断」按钮(:loading 绑定 cliDiagnosing)+ 下方内联结果区(未配置态 secondary / 就绪态 success 绿 / issues warning 橙 / suggestions secondary, 均用 Element Plus CSS 变量色, 安静 utilitarian 贴合设置页)。
7. i18n: zh/en 各 4 键(cliDiagnose / cliDiagNotConfigured / cliDiagOk / cliDiagFail), 无双花括号字面量(inc-344 vue-i18n 占位符编译教训)。

## 五 偏离与如实声明

- 新增 1 条 IPC 通道(打破 inc-343~346 零新通道记录): 诊断是真实新能力且带真实渲染端消费者, 符合登记纪律(contract-guard #4 强制闭环防死通道); 非配置类面, 通用 config IPC 无法承载动作语义。
- 诊断结果串为英文技术文案(点名配置键), 未本地化: 与 openclaw doctor 一致, 技术诊断精确性优先; 框架文案(按钮/就绪/未配置/失败)已 i18n。诊断结果面板中文化映射面另挂账。
- 不做启动自动诊断(挂账): 需 onWarning 生产接线(LogManager), 属另一 backlog; 本面为用户主动触发。
- d.ts nova 未收编(保持兜底 unknown): 渲染端经本地接口转型访问, 与既有 nova 消费方一致; 收编整个 nova 命名空间超出本迭代范围。
- Settings.vue 诊断按钮无直接单测: 与既有开关同状态(composable 覆盖成功/失败/无通道/异常四态 + vue-tsc + 人工验收)。

## 六 测试

- tests/unit/use-audio-cli-settings.test.ts +6 例(inc-347 诊断面): 初始 cliDiagnostic null / cliDiagnosing false / 成功填充诊断结果 / 缺位诊断 issues+suggestions 呈现 / 失败响应错误提示且保持 null / 无 nova 通道提示 cliDiagFail / 异常携带错误信息。
- 守卫计数同步: ipc-event-channel-guard registryWires 307→308(注释 history 续 inc-347); ipc-channel-registry nova expectedCount 6→7; ipc-split-guard nova.ts 逐文件计数 6→7。
- 定向: IPC 四守卫 194/194, composable 17/17, Settings 17/17; 门禁: eslint 改动 12 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7869 passed, 0 failed, 36 skipped, 559 文件, 时长 609.48s。

## 七 Backlog 增量

- 本轮兑现: CLI 诊断暴露面(Settings 诊断按钮 / nova:audio:cli:diagnose)—— inc-346 挂账清理(diagnoseAudioCli 生产可达)。
- 继续挂账: 启动自动诊断面(onWarning 生产接线 LogManager); provider 转写面时长限制面(API 侧限制); language 提示配置化; echoTranscript 出站回显面; {{Language}}/{{Prompt}} 占位符面; 归一产物复用面; 转写质量反馈面; 格式探测面(ffprobe 流信息 → 自动归一决策); 理解缓存面; 理解自动路由面; 视频抽帧(理解面); 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面。
- 本轮新增挂账: 诊断结果面板中文化映射面(当前英文技术串如实呈现, 若需中文需另建映射表); 诊断历史对比面(多次运行 diff 观测配置变更影响)。