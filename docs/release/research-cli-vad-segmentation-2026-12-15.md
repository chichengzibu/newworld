# 调研报告: CLI 面 VAD 静音感知分段 —— provider 面 VAD 内核复用 + 单 spawn 缝纪律(inc-394)

## 一 问题与动机

inc-393 兑现 CLI 面分块转写(固定时长分段), 但 VAD 静音感知分段(inc-387)仅 provider 面落地 —— CLI 面(whisper 族本地 CLI 回退)超限音频仍按固定时长切分, 切点可能落在语句中间, 割裂语义并削弱段间上下文条件化效果。本迭代将 provider 面 VAD 内核(静音探测 → 切点构建 → 切点分段)融合到 CLI 分块面, 两个转写面分段能力对齐, 兑现 inc-393 backlog「CLI 面 VAD 分段」。行业参照: ufal/whisper_streaming 与 juanmc2005/diart 均以 VAD 作为流式/长音频分段的第一道边界, openvpi/audio-slicer 以 silencedetect 做静音切割 —— VAD 分段为长音频转写生态的收敛形态。

## 二 取证

(2026-12-15, GitHub 代码检索 inc394-search.cjs + 学术检索归档; 复用 inc-387/393 证据)

- GitHub 代码搜索(inc394-evidence-search-vad-cli.json): silencedetect whisper total 12528(ErdemOzbaykus/lecting lib/youtube.js, lucene-nguyen/stuttercut eval/prelabel.py 等); VAD segmentation transcription total 47808(ufal/whisper_streaming README, juanmc2005/diart README, alesaccoia/VoiceStreamAI 等); silence_start silence_end total 19744(openvpi/audio-slicer slicer2.py, rosenbjerg/FFMpegCore README, renezander030/capcut-cli src/silence.ts 等)—— VAD 静音切割为多语言生态收敛形态。
- 学术锚点(inc393-evidence-arxiv-vad-longform.xml 11369B): WhisperX Time-Accurate Speech Transcription of Long-Form Audio(VAD + 强制对齐长音频经典参照)。
- 先例证据复用: inc-387(Provider VAD 内核 detectAudioSilences/sliceAudioSegments/buildSilenceAlignedCutPoints + inc387-silencedetect-doc.txt ffmpeg 官方文档)、inc-393(CLI 分块面 buildSegmentArgs + 段间上下文条件化)。
- openclaw/Hermes/codex/deepseek harness/workbuddy: 均无 CLI 面 VAD 分段公开证据(如实声明)。

## 三 行业交叉参照

- ufal/whisper_streaming / juanmc2005/diart: VAD 作为分段/流式边界的第一道处理 vs 本方 VAD 切点分段(静音中点对齐切点)—— 方向一致, 本方为 CLI 调用层零依赖形态(不引入模型层 VAD)。
- openvpi/audio-slicer: silencedetect 静音切割先例 vs 本方 buildSilenceDetectArgs(参数级交叉等价 FfmpegMedia.detectAudioSilences)+ parseSilencedetectOutput 复用 —— 解析纪律同源(宽松子串取值 + duration 反推 + NaN 守卫)。
- rosenbjerg/FFMpegCore: C# ffmpeg 封装的 silencedetect/分段先例, 印证 ffmpeg 参数形态跨语言收敛。
- 学术(WhisperX): VAD + 强制对齐为长音频主流, 需模型/对齐层改动; 本方为产品层切点分段(CLI -ss/-t 重编码), 互补不冲突。

## 四 设计与实现

- 复用纯函数(免双份维护): buildSilenceAlignedCutPoints(AudioTranscription, inc-387 已测)+ parseSilencedetectOutput 与 PROVIDER_VAD_NOISE_DB/PROVIDER_VAD_MIN_SILENCE_SECONDS(FfmpegMedia, inc-387 已测)。FfmpegMedia 本经 AudioTranscription 传递依赖在模块图内, 直接 import 纯函数不新增图依赖(无环: FfmpegMedia 仅 import node:* 与 LogManager)。
- buildSilenceDetectArgs / buildSliceArgs 纯函数(导出): FfmpegMedia.detectAudioSilences/sliceAudioSegments 参数级交叉等价(inc-393 buildSegmentArgs 先例); 检测 -af silencedetect=noise=<db>dB:d=<sec> -f null -(输出走 stderr), 切片 -ss <start> -i <in> -vn -sn -dn -ar 16000 -ac 1 [-c:a ...] -t <dur> <out>。
- 单 spawn 缝纪律: 检测/切片/分段一律经 CliSpawnImpl 缝(不 import FfmpegMedia 执行函数 —— 其走独立 MediaCommandRunner 缝, 直接复用会破坏本模块单缝可测性)。
- runChunkedCli VAD 分支(segmentMode = 'vad', provider inc-387 同构): 静音探测(失败 → silences 空)→ buildSilenceAlignedCutPoints → 有切点逐段切片(失败诚实拒绝, 段文件已写不 fallback)/无切点回退固定分段 muxer; 段发现 readdir+sort 共用。
- TranscribeWithCliOptions.segmentMode('vad' | 'time', 缺省 time = inc-393 行为零回归); LlmReplyGenerator CLI 面 segmentMode=args.audio.providerSegmentMode 透传(inc-387 旋钮对等, 生产缺省 vad)。

## 五 偏离与如实声明

- FfmpegMedia 纯函数直接 import(模块头原「不直接 import FfmpegMedia」纪律调整): inc-394 起 VAD 解析纯函数(parseSilencedetectOutput)与常量(PROVIDER_VAD_*)直接 import 自 FfmpegMedia —— 该模块本经 AudioTranscription 传递依赖在模块图内, 复用已测解析免双份维护; 模块头已同步如实声明。执行函数(detectAudioSilences/sliceAudioSegments)仍不 import, spawn 一律走 CliSpawnImpl 缝。
- 探测失败回退形态: 静音探测失败 → silences 空 → buildSilenceAlignedCutPoints 退化为精确目标切点(分块面 durationSec > segmentSeconds 恒成立)→ 仍走切片路径(精确时长切分); 与 provider inc-387 行为逐项一致(非回退固定 muxer)。
- 切片失败诚实拒绝(不 fallback): 段文件已写, 回退固定 muxer 会命名冲突 —— 与 provider inc-387 一致(如实声明)。
- segmentMode 复用 providerSegmentMode 旋钮(语义扩展: provider 上传分段 → CLI 分段模式); 与 inc-393 chunkedUpload 复用 providerChunkedUpload 同例, 专用 CLI 旋钮后续挂账。
- 生产缺省行为变化: 旋钮 providerSegmentMode 缺省 vad + chunkEnabled 缺省 true → CLI 分块面生产缺省走 VAD(能力对齐 provider); 原始 transcribeWithCli API 缺省 segmentMode 未设 = 固定分段(inc-393 行为零回归, 既有测试不改而过)。

## 六 测试

- 净增 8 例: buildSilenceDetectArgs/buildSliceArgs 参数配方 3(检测参数逐项等价 / wav pcm_s16le / mp3 libmp3lame 64k)+ CLI VAD 分段面 4(静音对齐切点切片成功且切点对齐静音中点非精确目标、探测失败精确切点诚实降级仍成功、切片失败诚实拒绝不 fallback、segmentMode time 固定 muxer 零回归)+ LlmReplyGenerator CLI segmentMode 透传 1(旋钮 vad → CLI opts.segmentMode vad)。
- 定向: tests/unit/audio-cli-transcription.test.ts 50 passed; tests/unit/llm-reply-generator.test.ts 60 passed。
- 全量: 576 文件 8350 passed | 36 skipped, 耗时 604.11s, exit 0(vue-tsc 与 eslint 门禁通过)。

## 七 Backlog 增量

- 兑现: CLI 面 VAD 分段(inc-393 独立挂账)—— 本迭代 VAD 分段面, provider / CLI 两转写面分段能力对齐(均支持静音感知切点分段 + 失败诚实回退)。
- 新挂账: VAD 切点参数可调面(noise 容差 / 最小静音时长用户可配, 现钉死 PROVIDER_VAD_* 常量); CLI 分块/VAD 专用旋钮(与 providerChunkedUpload/providerSegmentMode 解耦); CLI 面段间时间戳连续(结构化输出面); anthropic/zhipu 转写面(可行性不确定, 已降级)。
- 既有挂账不变(prompt 条件化旋钮面、CLI 面段间上下文条件化增强等)。
