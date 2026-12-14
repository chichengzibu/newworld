# 调研报告: provider 转写面时长限制面 —— transcribeAudioWithConfig 时长上限探测(inc-380)

## 一 问题与动机

inc-343 provider 转写面(transcribeAudioWithConfig)为首个转写面; LlmReplyGenerator
provider 优先 → 本地 CLI 回退。inc-345 给 CLI 面加了 20 分钟时长上限(openclaw
MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS 等价, ffprobe 探测, 超限诚实拒绝不截断,
探测失败/未知继续), 但设计决策 #5 明确「provider 转写面不受时长上限影响(API 侧
限制面另议)」—— 本面即兑现该挂账。
当前不对称: 同一段 30 分钟语音, provider 面全量上传(带宽/成本/60s 超时/供应商侧
拒绝), CLI 面 spawn 前本地诚实拒绝。两面两行为, 语义不齐。
本面: provider 面时长上限探测(契约与 CLI 面逐项同构) + 生产接线(LlmReplyGenerator
单点策略传同一上限常量)。

## 二 取证

- 外部证据(GitHub raw fetch + 代码搜索, 2026-12-15):
  - openclaw(inc-339 归档 .tmp-build-logs/inc339-openclaw-ffmpeg-limits.ts):
    MEDIA_FFPROBE_TIMEOUT_MS=10s / MEDIA_FFMPEG_TIMEOUT_MS=45s /
    MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS=20*60 —— 时长上限为 openclaw 媒体纪律。
  - prism-php/prism docs/providers/openai.md(归档 inc380-prism-openai-doc.txt,
    33185 bytes): 「Whisper has a file size limit of 25 MB」+ 客户端 size 预检示例
    —— provider API 限制 + 客户端预检先例。
  - CreativeCrafts/laravel-ai-assistant docs/audio.md(归档 inc380-laravel-audio-doc.txt,
    7411 bytes): 「25 MB max per request; configurable with
    OPENAI_AUDIO_FILE_SIZE_LIMIT_MB」—— 25MB/请求 + 限制可配置社区先例(可配置面
    另挂账)。
  - platform.openai.com/docs/api-reference/audio/createTranscription 本轮 fetch 403
    (如实记录); 25MB 数值由两个独立社区文档交叉佐证。
- 本地证据(行号为改动前基线 80a5382):
  - electron/llm/AudioTranscription.ts: transcribeAudioWithConfig 无时长/大小上限
    (仅 60s 超时 + bytes 空守卫)。
  - electron/llm/AudioCliTranscription.ts L41: AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS
    = 20*60(inc-345); L336-345 探测契约(maxDurationSeconds → 探测 → 超限 fail /
    探测失败继续)。
  - electron/channel/LlmReplyGenerator.ts L165-171: provider 优先调用无上限;
    L176-186 CLI 回退传 AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS —— 两面不对称。
  - electron/core/media/FfmpegMedia.ts L127: probeMediaDurationMs(inc-339 规范
    ffprobe 探测, NaN/<=0/超时/失败 → undefined 诚实缺位)。
  - inc-345 调研笔记(.tmp-build-logs/inc345-research-notes.md)设计决策 #5:
    「仅 CLI 面: provider 转写面(inc-343)不受时长上限影响(API 侧限制面另议)」。

## 三 行业交叉参照

- openclaw: MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS 20 分钟 —— 上限值先例(CLI 面
  inc-345 已融合; 本面融合其 provider 侧等价)。
- prism / laravel-ai-assistant: 25MB API 限制 + 客户端预检 —— provider 面预检先例;
  其 size 预检为后续独立 backlog 增量参照(本面先立时长机制)。
- inc-345 CLI 面: 超限诚实拒绝不截断(偏离 openclaw -t 截断: 转写面不静默截断用户
  内容); 探测失败/未知继续(诚实缺位不阻塞); 未设不做探测(inc-344 行为保留)——
  本面契约逐项同构。
- FfmpegMedia.probeMediaDurationMs: 规范探测复用(无循环依赖: FfmpegMedia 不引用
  llm 层)。
- 学术侧无直接对应(客户端预检限制属 API 尺寸/时长治理工程实践); 多段语音合并
  转写面(VAD 分段方向)为独立 backlog 项。

## 四 设计与实现

- opts 扩展(三项皆可选注入缝, 缺省行为零变化):
  - maxDurationSeconds?: 转写时长上限(秒); 未设不做上限探测(inc-344/345 未设行为保留)。
  - probeImpl?: (filePath) => Promise<number | undefined> 时长探测缝(单测注入确定时长, 缺省 FfmpegMedia 探测)。
  - stagingRoot?: 探测暂存根目录, 缺省 os.tmpdir()。
- probeDurationCapError(bytes, maxSeconds, opts): mkdtemp 暂存(STAGING_PREFIX = piclaw-audio-provider-) → writeFile audio-0.bin → 探测(opts.probeImpl ?? defaultProviderProbeDurationMs) → durationMs > maxSeconds*1000 → 返回 'audio duration Xs exceeds transcription cap Ys'(与 CLI 面 fail 消息同构); 探测返回 undefined/throw → undefined(诚实缺位不阻塞主流程 —— 探测机制故障不得吞掉转写本身); finally await rm(dir, recursive+force) 确定性清理无残留。
- ffprobe 按内容探测, 扩展名无关(固定 audio-0.bin): wav/mp3/m4a 等一视同仁, 无格式分支。
- defaultProviderProbeDurationMs → FfmpegMedia.probeMediaDurationMs({ filePath }): inc-339 规范 ffprobe 探测复用(NaN/<=0/超时/失败 → undefined 诚实缺位); FfmpegMedia 不引用 llm 层, 无循环依赖。
- 守卫位置: bytes 守卫之后, URL 拼接/请求之前 —— 超限零请求发出, 零浪费上传; 空 bytes 守卫优先(不暂存不探测)。
- 生产接线: LlmClient.transcribeAudio params + maxDurationSeconds 透传; LlmReplyGenerator provider 调用单点策略传 AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS(与 CLI 回退同一常量, 两面纪律同构)。
- 超限行为链: provider 面诚实拒绝(ok:false) → 通道层 CLI 回退再探测同上限亦拒 → 诚实 throw 不截断(inc-345 纪律同构: 转写面不静默截断用户内容)。
- 零新 IPC 通道 315 不变; 零 preload/渲染端改动。

## 五 偏离与如实声明

- 官方文档 403: platform.openai.com/docs/api-reference/audio/createTranscription 本轮 fetch 403(如实记录); 25MB 数值由两个独立社区文档交叉佐证(prism docs/providers/openai.md + laravel-ai-assistant docs/audio.md)。
- 大小守卫另挂账: 本面先立时长机制; 25MB 字节大小预检为后续独立增量(与 CLI 面 inc-345 时长/大小分拆同构)。
- 回退双探测成本: provider 面拒绝后 CLI 回退再探测同上限亦拒 —— 多一次本地 ffprobe 探测, 成本可忽略且行为诚实(无重复上传)。
- 暂存失败纪律: 暂存写/探测异常 → undefined → 继续请求(诚实缺位); 磁盘满等极端场景不静默吞掉用户内容; finally 清理不因失败抛出(rm catch 吞)。
- 学术侧无直接对应: 客户端预检限制属 API 尺寸/时长治理工程实践(无直接学术文献对应, 如实声明)。

## 六 测试

- 新 describe 'inc-380: provider 转写面时长上限探测' 净 7 例(tests/unit/audio-transcription.test.ts, 既有文件追加):
  1. 超限(probeImpl 2000_000, maxDurationSeconds 1200) → 诚实拒绝, error 恰为 'audio duration 2000s exceeds transcription cap 1200s', fetch 不调用(零浪费上传)。
  2. 限内(60_000) → 继续发送请求。
  3. 探测返回 undefined → 继续发送(诚实缺位)。
  4. 探测 throw → 继续发送(缺位不阻塞主流程)。
  5. maxDurationSeconds 未设 → probeImpl 不调用, 请求正常发出。
  6. 空 bytes → bytes 守卫优先(不暂存不探测, error 含 bytes missing)。
  7. 暂存清理: 超限拒绝与正常完成后暂存根目录无残留(readdir length 0)。
- 定向回归: audio-transcription + audio-cli-transcription + inbound-audio-offload 3 文件 72/72 全绿(既有 65 + 新 7)。
- vue-tsc --noEmit 0 错; eslint 改动 4 文件 0 错 0 警。
- 全量 Vitest 8131 passed, 0 failed, 36 skipped, 573 文件, 时长 606.61s。

## 七 Backlog 增量

- 本面兑现: inc-345 调研设计决策 #5 API 侧限制面(时长面); provider/CLI 两面时长纪律同构。
- 新挂账(优先序): provider 转写面字节大小守卫(25MB 预检, prism/laravel-ai-assistant 先例); 转写时长/字数用户可配置面(OPENAI_AUDIO_FILE_SIZE_LIMIT_MB 可配置先例); wav 转码兼容面(ffmpeg 预归一 provider 面)。
- 既有挂账(不变): echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。
