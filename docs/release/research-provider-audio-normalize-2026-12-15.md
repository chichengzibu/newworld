# 调研报告: provider 面转写预归一 —— wav/mp3 格式兼容面(inc-383)

## 一 问题与动机

provider 转写面(inc-343)原样字节投递, 白名单 9 格式(.oga .ogg .opus .mp3 .wav .m4a .aac .flac .webm);
但 OpenAI 兼容端点常对格式挑剔, 原样投递会 400:

- whisper.cpp 官方 server 默认仅收 WAV(README 活体实取), --convert 是服务端 ffmpeg 可选开关;
- riffado#383: Ollama /v1/audio/transcriptions 仅识别 WAV(RIFF)/MP3 字节, Ogg/Opus 直接 400;
- gufo#1959: AAC/M4A(Signal/iPhone 语音笔记)需专门解码;
- Hermes#142624(竞品, open 未修): 端点 response_format 严格性导致 Desktop STT 400。

CLI 面 inc-345 已有预归一(wavRequired 16-bit WAV 官方配方); provider 面为 inc-343 挂账项
(wav 转码面挂账 ffmpeg 预归一)。本面目标: 显式门控用户可配置预归一旋钮, 让自建严格端点
(whisper.cpp server / Ollama 类)也能成功转写 ogg/opus/webm 等入站语音。

## 二 取证

(2026-12-15, GitHub API 活体/代码/issue 检索, 归档 .tmp-build-logs/inc383-*)

- inc383-wcpp-server-readme.md(6398B, ggerganov/whisper.cpp examples/server/README.md 活体):
  "Simple http server. WAV Files are passed to the inference model via http requests.";
  "--convert [false] Convert audio to WAV, requires ffmpeg on the server" → 客户端预归一免除服务端依赖。
- inc383-issue-riffado-wav-ollama.json(riffado/riffado#383, open, 直接先例):
  Ollama AudioFormat 仅识别 WAV(RIFF…WAVE)/MP3(ID3/frame sync)字节, 其余 400 "Failed to load image or audio file";
  修复 = provider 能力 acceptedAudioFormats + transcodeToWav(mono/16kHz/pcm_s16le, 真实临时文件保证 RIFF chunk size)
  + ENOENT → permanent 分类(停止自动转写不循环) + already-WAV unchanged;
  关键教训: 不对接受 Ogg 端点强制 WAV(上传膨胀约 4x 破坏压缩路径) → 显式门控而非自动。
- inc383-issue-hermes-stt-400.json(NousResearch/hermes-agent#142624, open, 竞品缺陷):
  Desktop STT 硬编码 response_format=text → OpenRouter 类网关 400 "Only json and verbose_json are supported";
  gateway/CLI 中继路径发 json 同 profile 正常 → 竞对两路径不一致未修。本方不发 response_format(缺省 json)不受影响。
- inc383-issue-gufo-aac-m4a.json(gufo-org/gufo#1959): AAC/M4A 上传需 ASR 专门解码 —— 格式挑剔普遍性。
- inc383-openclaw-openai-compatible-audio.ts(2575B, 活体): openclaw provider 面 buffer+fileName+mime 原样
  (buildAudioTranscriptionFormData 无预转码环节) → 本面超越 openclaw。
- inc383-openclaw-nodes-audio-doc.md(21770B): L114 "Use WAV, MP3, M4A, OGG, or audio WebM clips of at most 20 minutes"
  (openclaw 白名单为本方子集; 20min 与 inc-345 上限同口径)。
- inc383-search-openai-format-list.json: 官方格式列表 "flac, mp3, mp4, mpeg, mpga, m4a, ogg, opus, wav, webm"
  社区镜像 total=85(zeroclaw transcription.rs 等) → OpenAI 本体全收, 挑剔集中于自建/兼容端点。
- platform.openai.com 403(inc-380/381/382 已如实记录); whisperX pcm_s16le total=1(弱证据, 如实);
  laravel-ai-assistant 无直接预归一先例(如实)。

## 三 行业交叉参照

- openclaw: provider 面原样直传, 无预归一 → 本面有用户可配置预归一, 超越。
- Hermes: 竞品格式严格性缺陷未修(#142624 open) → 本方不发 response_format + 预归一覆盖端点严格性。
- riffado: 硬编码 per-preset acceptedAudioFormats(仅 Ollama 设 wav) → 本方更进一步: 用户旋钮(off/wav/mp3)
  + 归一后大小复检 + 注入缝 + 诚实失败。
- whisper.cpp server: --convert 服务端可选 → 客户端预归一免除服务端依赖。
- codex / deepseek harness: 无公开转写预归一面证据(如实)。

## 四 设计与实现

- 旋钮 nova.audio.providerNormalizeFormat: ''(缺省, 原样直传, 零回归) | 'wav' | 'mp3';
  显式门控(wavRequired inc-345 同族, explicit-gating 文化); 不做自动检测/自动转码(另挂账)。
- 归一参数(两者均 16kHz 单声道, 转码不改变时长语义, inc-380 时长守卫结果仍有效):
  - wav: -ar 16000 -ac 1 -c:a pcm_s16le -f wav(whisper.cpp 官方配方 = inc-345 buildNormalizeArgs 同参数
    = riffado transcodeToWav 同参数);
  - mp3: -ar 16000 -ac 1 -c:a libmp3lame -b:a 64k -f mp3(最小通用容器; riffado 证据 MP3 过 Ollama 嗅探);
  - 公共: -hide_banner -loglevel error -y -i <in> -vn -sn -dn(openclaw 转码参数形态, inc-339 融合内核)。
- FfmpegMedia.normalizeAudioForProvider: 路径版(输出路径必给, 调用方管理暂存清理),
  inc-339 runner/超时纪律(MEDIA_FFMPEG_TIMEOUT_MS 45s), ENOENT/超时/非零退出 → throw(stderr 截断 300)。
- AudioTranscription.normalizeProviderAudioBytes: 暂存(mkdtemp, STAGING_PREFIX 复用) → 归一 → 读回产物
  → finally await rm 确定性清理; 守卫序: 大小守卫(inc-381 原始字节) → 时长探测(inc-380 原始字节)
  → 归一 → 归一后大小复检(归一可能膨胀: ogg 2MB → wav 10MB+; riffado 4x 证据; 超限诚实拒绝不截断) → 上传;
  归一失败诚实 ok:false(不静默回退原样); fileName/mime 改写(sanitize 纪律不变, .wav → audio/wav,
  .mp3 → audio/mpeg); 注入缝 normalizeImpl?/normalizeStagingRoot?(probeImpl/stagingRoot inc-380 同构)。
- 链路接线: LlmReplyGenerator(audio.providerNormalizeFormat) → LlmClient.transcribeAudio 透传
  → transcribeAudioWithConfig opts; LlmClient 顺带清理一行重复的 inc-380 docstring(同一编辑块, 如实声明)。
- 配置面: audioSettings get 诚实归一(仅 'wav'/'mp3' 透传, 其余 undefined) + set ?? '' 持久化;
  渲染端 useAudioSettings 六键 load/save; Settings.vue el-select 三选(关闭/wav/mp3) + hint 行;
  i18n 五键 zh/en(audioNormalizeFormat/Off/Wav/Mp3/Hint)。

## 五 偏离与如实声明

- openclaw 无 provider 面预归一先例 —— 本面为原创设计(取证源: 端点格式严格性案例 + riffado per-preset
  先例), 非 openclaw 直接移植。
- riffado 用硬编码 per-preset acceptedAudioFormats(仅 Ollama 设 wav); 本面用用户旋钮 —— 偏离理由:
  preset 能力表是 riffado 内部抽象, 本面无 preset 概念, 用户显式选择最诚实; 且规避 blanket WAV 4x 膨胀
  问题(riffado 自身教训)。
- 不做自动检测/自动转码(自动检测面另挂账): 静默转码增加隐式系统依赖面与不可预期性。
- 归一失败不静默回退原样: 用户显式声明原格式不受支持, 静默回退会掩盖环境故障并以下游难懂的 400 暴露;
  riffado permanent 分类纪律等价(错误点名 ffmpeg, 用户可修环境或关旋钮)。
- 归一后大小复检为本面新增(riffado 无此检查): 归一膨胀是真实边界, 诚实拒绝不截断(时长面同纪律)。
- libmp3lame 缺位(极端 ffmpeg 构建) → ffmpeg 非零退出 Unknown encoder → 诚实点名(无预探测, 错误消息即证据)。
- LlmClient 一行重复 inc-380 docstring 清理 —— 同一编辑块 in-scope 清理。

## 六 测试

- 新测试文件 tests/unit/audio-provider-normalize.test.ts 净 10 例: transcribeAudioWithConfig 面 7 例
  (wav 归一 → fetch 收归一字节 + .wav 文件名 + audio/wav; mp3 归一; 归一失败 → ok:false 点名且 fetch 不调;
  空输出防御; 归一后大小复检 normalized size 点名; 未设 → 原样直传零回归; 暂存清理无残留)
  + audioSettings 旋钮面 3 例(未配置 undefined / wav mp3 透传与大小写垃圾归一 / set 持久化与空串标记)。
- tests/unit/ffmpeg-media.test.ts 新 describe 4 例: wav 参数钉死(whisper.cpp 官方配方逐项) /
  mp3 参数钉死(libmp3lame 64k mp3 容器) / 超时 throw / 非零退出 throw(stderr 截断)。
- tests/unit/llm-reply-generator.test.ts 新 describe 'LG-11: provider 面预归一透传(inc-383)' 2 例:
  配置 → transcribeAudio 收 normalizeFormat 'wav'; 未配置 → undefined(原样直传零回归)。
- 既有 inc-343 渲染端 composable 测试(audio-settings.test.ts)在六键 load/save 下继续全绿
  (无整对象断言, mock 对未知键返回 'whisper-1' → 归一为空串)。
- 定向回归: 8 文件 158/158 全绿(audio-provider-normalize + ffmpeg-media + llm-reply-generator +
  audio-settings + audio-settings-limits + audio-transcription + inbound-audio-offload + audio-cli-transcription)。
- vue-tsc --noEmit 0 错; eslint 改动 12 文件 0 错 0 警。
- 全量 Vitest 8165 passed, 0 failed, 36 skipped, 575 文件, 时长 600.32s。

## 七 Backlog 增量

- 本面兑现: wav 转码兼容面(provider 面 ffmpeg 预归一 off/wav/mp3; whisper.cpp server WAV-only +
  riffado#383 Ollama WAV/MP3 字节取证)。
- 新挂账(优先序): 端点格式严格性分类面(provider 400 错误分类 → 提示用户开启归一旋钮, riffado permanent
  分类方向); 多段语音分块上传面(VAD 分段/prism 大文件建议方向)。
- 既有挂账(不变): echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面;
  理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理;
  extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对;
  listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展;
  置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览;
  EventBus 历史面持久化可选面; fsync 可选面。
