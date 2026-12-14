# 调研报告: 转写占位符 {{Language}}/{{Prompt}} 面 + 语言/提示词配置 —— openclaw local-audio omit 纪律等价(inc-350)
日期: 2026-12-14
迭代: inc-350
主题: CLI 转写参数模板新增 {{Language}} / {{Prompt}} 占位符与配置键 nova.audio.cli.language / nova.audio.cli.prompt。对标 openclaw src/media-understanding/local-audio.ts 的占位符模板纪律 + 语言归一纪律 + 未配置 omit 纪律(本轮活体抓取)。未配置时含占位符的整参数连同前导 flag 成对丢弃, 永不传空值 flag; doctor 新增 placeholder-unset 检查点名精确配置键。
## 一 问题与动机

- buildCliInvocation 此前仅支持 {{AudioPath}} / {{OutputDir}} / {{OutputBase}} 三面占位符; whisper 族 CLI 的 --language / --prompt 是转写质量关键面(语言提示提升非英语音频准确率, 初始提示词注入领域术语改善拼写与专名)。
- openclaw local-audio(本轮活体抓取)提供成熟纪律: 占位符模板({{OutputBase}} / {{AttachmentPath}} 字面替换)+ 语言归一(language?.trim().split(/[-_]/, 1)[0] 主语言子标签)+ omit 纪律(languageCode 未设置则 languageArgs 为空数组, 该参数对完全不传)。
- 用户价值: 中文/方言场景配 language 提升准确率; 领域术语经 prompt 注入; 未配置时不产生任何空值参数(命令永不因空 flag 破碎); doctor 提前点名「模板引用了占位符但配置为空」的可丢弃风险。
## 二 取证

- openclaw src/media-understanding/local-audio.ts(api.github.com contents API 本轮实抓, 全文归档 .tmp-build-logs/openclaw-local-audio.ts, 12443B): whisperArgs 占位符模板纪律({{OutputBase}} / {{AttachmentPath}}); 语言归一 languageCode = language?.trim().split(/[-_]/, 1)[0](zh-CN → zh, en_US → en, 不改大小写); languageArgs = languageCode ? ["--language", languageCode] : [](omit 纪律); 四候选检测(parakeet-mlx / whisper-cli / sherpa-onnx-offline / whisper)且 whisperReady 含模型文件在位; candidate evidence 字段(诊断证据显式化)。
- inc350-research-notes.md(本轮新增): 占位符形态 vs 固定 flag 形态取舍(openclaw --language <code> 整对追加; 本方用户模板控制参数位置, -l / --language / --prompt 皆可)+ 归一与 omit 纪律等价映射 + 模型在位检测挂账判断。
## 三 行业交叉参照

- openclaw local-audio languageArgs omit ↔ 本方成对丢弃: 未配置永不传空值 flag; 成对丢弃(占位符参数 + 前导 '-' flag 参数一并丢弃)对齐「整对 omit」语义 —— 悬挂 flag 永不出现在最终 argv。
- whisper.cpp 官方 README / OpenAI whisper 论文: --language 提示显著提升非英语识别准确率; --prompt 引导术语与拼写(domain bias)—— 两配置面语义为上游一等公民, 本方配置键与上游 CLI 语义同构。
- faster-whisper / whisper API 的 language / prompt 一等参数形态 —— 佐证配置键命名(language / prompt)与上游一致, 降低用户心智成本。
## 四 设计与实现

1. 配置面(electron/llm/audioCliSettings.ts): 新键 nova.audio.cli.language / nova.audio.cli.prompt; AudioCliEntry 加可选字段 language? / prompt?(手工构造条目仍合法, 既有测试不破); getAudioCliEntry 读取时归一 —— language 循 openclaw 纪律(trim + 主语言子标签 split(/[-_]/, 1)[0], 不改大小写), prompt 仅 trim; 非字符串/空 → 空串。
2. 替换面(electron/llm/AudioCliTranscription.ts buildCliInvocation): 已配置(非空) → 字面替换; 未配置(空) → 丢弃含占位符的整参数, 并成对丢弃其前导 '-' flag 参数(成对丢弃纪律, 永不留悬挂 flag, openclaw 整对 omit 对齐); 单参数同含两占位符且其一未配置 → 整参数丢弃; 单遍字面替换不递归(替换产物不再二次替换); 未知 token 原样保留(纪律不变)。
3. doctor 面(electron/llm/AudioCliDetection.ts diagnoseAudioCli): placeholder-unset 检查 —— args 引用 {{Language}} 但 language 空 / 引用 {{Prompt}} 但 prompt 空 → info finding(checkId audio-cli/placeholder-unset, path 点名精确配置键 nova.audio.cli.language / nova.audio.cli.prompt, fixHint 给出设置配置键或移除占位符的两选一动作, category recommended)。doctor 纪律延续: 点名问题永不发明配置。
4. 渲染端(src/composables/useAudioCliSettings.ts + src/views/Settings.vue): cliLanguage / cliPrompt ref + load(5 键) / save(trim 后写入); Settings CLI 簇第二行两输入(placeholder 文案循 cliCommand / cliArgs 惯例, 无标签)。
5. i18n(src/locales/zh-CN.ts / en-US.ts): cliLanguagePlaceholder / cliPromptPlaceholder 各 2 键(无插值 —— 规避 @intlify 裸双花括号编译陷阱, inc-344 教训)。
6. IPC 面不变: 两新键经通用 config IPC 读写, 无新通道; AudioCliDiagnostic 形状不变(findings 类型已含全部所需字段); d.ts 不动; 守卫计数不变(invoke 通道 309)。
## 五 偏离与如实声明

- openclaw 用固定 flag 形态(--language <code> 整对追加), 本方用占位符形态(用户模板控制参数位置) —— 形态偏离, 纪律(omit / 归一)等价; 占位符形态更灵活(-l / --language / --prompt 皆可, 位置自主)。
- language 归一不改大小写(与 openclaw 逐字对标; whisper.cpp 语言表小写, 用户自决)。
- 归一发生在主进程读取侧, UI 显示用户原文(如实声明: Settings 输入框显示原文, 替换产物用归一值)。
- prompt 不做长度截断(whisper --prompt 自身有上下文窗口行为, 不发明截断; 挂账)。
- 模型在位检测不做(openclaw whisperReady 含模型文件; 挂账)。
- Settings 两输入无直接单测(composable 数据面覆盖 + vue-tsc + 人工验收, 与 inc-347/348 同状态)。
- 无新 IPC 通道, 守卫计数不变。
## 六 测试

- audio-cli-transcription.test.ts: 未知 token 用例改为三参数形态(含未知占位符 + flag + AudioPath)+ 新 3 例(两占位符已配置 → 字面替换; {{Language}} 未配置 → 成对丢弃期望仅 [-f, path]; 单参数同含两占位符且其一未配置 → 整参数丢弃)。
- audio-cli-settings.test.ts: 合法配置与往返 fixture toEqual 补 language / prompt 空串; EOF 新 3 例(归一 zh-CN → zh 与 en_US → en 及 prompt trim / 缺省空串 / 非字符串兜底)。
- audio-cli-detection.test.ts: EOF 新 3 例({{Language}} 未配置 → info finding 点名 nova.audio.cli.language / language 已配置 → 零 finding / {{Prompt}} 未配置 → 点名 nova.audio.cli.prompt); mock getAudioCliEntry 补 language / prompt 读取(镜像真实契约, 修复测试替身与实现漂移)。
- use-audio-cli-settings.test.ts: EOF 新 3 例(load 填充 cliLanguage / cliPrompt / save trim 后写入 / 空值写空串)。
- 定向: IPC 四守卫 194/194(通道面不变复核); 功能定向 133/133(transcription + settings + detection + composable + startup-diagnostic + Settings 视图 + audio-transcription); 门禁: eslint 改动 11 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7893 passed, 0 failed, 36 skipped, 560 文件, 时长 608.44s。
## 七 Backlog 增量

- 本轮兑现: {{Language}} / {{Prompt}} 占位符面 + 语言/提示词配置(openclaw local-audio omit 纪律等价)—— inc-349 backlog 两项兑现(language 提示配置化; {{Language}} / {{Prompt}} 占位符面)。
- 继续挂账: 启动诊断结果面板复用面; 恢复模式路径接线评估; 启动诊断配置变更失效面; 启动诊断历史持久化面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面; 诊断结果面板中文化映射面; 诊断历史对比面; finding 过滤面; finding CI 白名单面; docsUrl 字段面; warning 级检查面; severity 启动行为面。
- 本轮新增挂账: prompt 长度截断面(whisper --prompt 上下文窗口行为显性化); 模型在位检测面(openclaw whisperReady 含模型文件); 占位符模板极端形态 hazard 盘点面(如 -{{Language}} 自引用参数形态)。
