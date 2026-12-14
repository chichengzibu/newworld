# 调研报告: 入站语音理解面 —— 音频预归一(16-bit WAV)+ 转写时长上限(inc-345)

日期: 2026-12-14
迭代: inc-345
主题: 对标 whisper.cpp 官方 16-bit WAV 输入契约与 openclaw ffmpeg 纪律(ffprobe/ffmpeg 超时 + 20 分钟音频上限 + 参数形态), 融合为预归一兼容面与时长上限面: wavRequired 开启后暂存音频先经 ffmpeg 归一为 16kHz 单声道 16-bit WAV 再交 CLI; 转写时长上限经生成器接线传入, 超限诚实拒绝不截断。

## 一 问题与动机

- inc-344 挂账兑现: whisper.cpp 官方 README 实证 "whisper-cli example currently runs only with 16-bit WAV files" —— 本方 reader 白名单 9 格式(.oga .ogg .opus .mp3 .wav .m4a .aac .flac .webm)中 8 种配 whisper-cli 必然非零退出(.wav 亦不保证 16-bit PCM), CLI 回退面对最大本地 ASR 生态形同虚设。
- 时长上限挂账: 20MB 字节上限拦不住超长时长音频(opus 高压缩, 20MB 可达数小时), whisper 面对超长音频必然磨到 60s 超时白跑 —— 需要时长面诚实拒绝。
- openclaw 交叉: CLI 面无 wav 预归一条目(其通用容器转码仅 caf 配方且 darwin 限定, inc-339 调研已证); 但其 ffmpeg 纪律(ffprobe 10s / ffmpeg 45s / 20 分钟音频上限 / 转码参数形态)是直接对标物。

## 二 取证

- inc344-whispercpp-readme.md(复用, whisper.cpp 官方 README 活体实取): 仅 16-bit WAV; 官方转换配方 ffmpeg -i input.mp3 -ar 16000 -ac 1 -c:a pcm_s16le output.wav —— 本方归一参数逐字采纳。
- inc344-openai-whisper-readme.md / inc344-whisper-ctranslate2-readme.md(复用): 另两族 CLI 接受 mp3/flac 等; 16-bit WAV 为 whisper CLI 全族公分母 —— 归一后对整族无害。
- inc339 归档(openclaw ffmpeg-limits / audio-transcode / ffmpeg-exec)与本方 FfmpegMedia.ts(inc-339 融合内核): MEDIA_FFPROBE_TIMEOUT_MS=10s / MEDIA_FFMPEG_TIMEOUT_MS=45s / MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS=20min; 转码参数形态 -hide_banner -loglevel error -y -i <in> -vn -sn -dn [-t] ... <out>; ffprobe -v error -show_entries format=duration -of csv=p=0; NaN/≤0 → 诚实缺位。
- inc345-research-notes.md(本轮新增): 决策记录(显式门控 / 诚实失败 / 超限拒绝 / 仅 CLI 面)。

## 三 行业交叉参照

- whisper.cpp 官方转换配方 = 本方 buildNormalizeArgs 参数(逐项等价: -ar 16000 -ac 1 -c:a pcm_s16le -f wav)—— 上游官方契约直接采纳, 非自创。
- openclaw ffmpeg 纪律 ↔ FfmpegMedia(inc-339 已融合)↔ 本轮探测/归一超时值等价(10s/45s); 纯模块不直接 import FfmpegMedia(不挂 LogManager 纪律), spawn 复用本模块 CliSpawnImpl 缝 —— 纪律形态等价, 耦合不增。
- 显式门控 vs 自动归一: openclaw 无可对标的预归一面; 本方选显式配置(nova.audio.cli.wavRequired 缺省 false)—— 与 hasAudioConfig / hasVisionConfig / hasAudioCliConfig 显式门控文化一致, 不新增隐式系统依赖面。
- 超限拒绝 vs -t 截断: openclaw 转码面以 -t 截断防超长拖死发送; 本方转写面超限诚实拒绝不截断 —— 转写面静默截断用户内容不诚实, 截断属出站发送面语义(如实声明)。

## 四 设计与实现

1. AudioCliTranscription.ts(演进): AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS = 20 分钟; buildNormalizeArgs 纯函数(官方配方参数); defaultProbeDurationMs(ffprobe 参数与 FfmpegMedia.probeMediaDurationMs 逐项等价; 超时/缺位/非零/NaN/≤0 → undefined 诚实缺位); transcribeWithCli opts += wavRequired / maxDurationSeconds / probeImpl —— 流程为守卫 → 暂存 → 时长上限探测(接线传入时)→ 16-bit WAV 预归一(wavRequired 时)→ 占位符替换({{AudioPath}} 指向归一产物)→ spawn → 结果分支 → 尽力清理。缺省行为与 inc-344 完全一致(不探测不归一)。
2. audioCliSettings.ts: 第三键 nova.audio.cli.wavRequired; getAudioCliWavRequired 严格 === true; setAudioCliWavRequired 非 true 一律存 false(严格布尔不猜测)。
3. 生成器接线: audioCliWavRequired 读取 + opts 透传(wavRequired + maxDurationSeconds: AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS)。
4. useAudioCliSettings: cliWavRequired ref + 三键保存(保存前 args 校验纪律不变); Settings.vue CLI 行内开关(inline-flex 行内 el-switch + 标签)+ 独立说明行(如实声明需 PATH 有 ffmpeg 与关闭时原样直传)。
5. zh/en locale 各 2 键(cliWavRequired / cliWavRequiredDesc)—— 无双花括号字面量(inc-344 vue-i18n 占位符编译教训, probe344-i18n 纪律)。

## 五 偏离与如实声明

- 非 openclaw 直接移植: openclaw 无 wav 预归一面, 本方为 whisper.cpp 官方契约的融合等价实现。
- 显式门控非自动: 无自动归一、无 ffmpeg 在位探测(自动检测面另挂账); wavRequired 开启而 ffmpeg 缺位 → ENOENT 诚实点名, 不静默回退原样直传(静默回退会让 whisper.cpp 面失败以难懂的下游错误暴露)。
- 超限拒绝不截断: 偏离 openclaw -t 截断形态(第三节已声明语义差异)。
- 时长上限仅 CLI 面: provider 转写面(inc-343)不受影响(API 侧限制面另挂账)。
- 探测失败即继续: ffprobe 缺位不阻塞转写(诚实缺位); 此时超长音频不保证被拒 —— CLI 自身 60s 超时兜底。
- 归一不检查原容器: whisper.cpp 要求 16-bit WAV, ffmpeg 归一对白名单全格式覆盖(含非 16-bit 的 .wav)—— 归一幂等安全, 无需前置嗅探。
- Settings.vue 开关无直接单测: 与 inc-344 同状态(composable 覆盖 + vue-tsc + 人工验收)。
- onWarning 生产接线面仍挂账(inc-344 沿用)。

## 六 测试

- tests/unit/audio-cli-transcription.test.ts +12 例: wavRequired 面 6(buildNormalizeArgs 参数逐项等价 / ffmpeg 先行成功 / CLI 占位符收到 audio-0.wav / 非零退出点名且 CLI 不调 / ENOENT 点名 / off 保留 inc-344 行为)+ 时长上限面 6(常量 20 分钟 / 超限拒绝不截断且 CLI 不调暂存清理 / 上限内正常 / 探测 undefined 继续 / 未设不探测 / 探测收到暂存原始路径)。
- tests/unit/audio-cli-settings.test.ts +4 例: wavRequired 未配置 / set true 往返 / 非 true 归一 false / 抛错防御。
- tests/unit/use-audio-cli-settings.test.ts +3 例: load 布尔填充 / 非布尔回退 false / 保存三键(含 wavRequired)。
- llm-reply-generator.test.ts +1 例(LG-9 例 E): wavRequired on → opts.wavRequired true + maxDurationSeconds 透传。
- 定向 8 文件 133/133 通过(含 Settings.test.ts 17 例回归 —— 新 locale 键无双花括号字面量, vue-i18n 编译安全); 门禁: eslint 改动 11 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7841 passed, 0 failed, 36 skipped, 558 文件, 时长 597.25s。

## 七 Backlog 增量

- 本轮兑现: wav 转码兼容面(ffmpeg 预归一)+ 时长上限 —— inc-344 挂账清理。
- 继续挂账: provider 转写面时长限制面(API 侧限制); language 提示配置化; echoTranscript 出站回显面; CLI 自动检测面(openclaw doctor/best-effort 等价); {{Language}}/{{Prompt}} 占位符面; onWarning 生产接线面(LogManager); 理解缓存面; 理解自动路由面; 视频抽帧(理解面); 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面。
- 本轮新增挂账: 归一产物复用面(多条语音共享归一); 转写质量反馈面(用户纠错闭环); whisper.cpp 16-bit WAV 面之外的格式探测面(ffprobe 流信息 → 自动归一决策, 属自动检测面族)。