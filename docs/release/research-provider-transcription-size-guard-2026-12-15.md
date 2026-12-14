# 调研报告: provider 转写面字节大小守卫面 —— transcribeAudioWithConfig 25MB 预检(inc-381)

## 一 问题与动机

inc-380 兑现了 provider 转写面时长上限探测面; 本面兑现同一挂账的另一半 —— 字节大小守卫。

Whisper API 存在 25 MB 文件大小限制: 超限请求必被 provider 侧拒绝(400/413)。客户端预检收益: 节省带宽/成本/等待时间, 并给出诚实错误消息(而非透传供应商错误形态)。

当前不对称: 通道下载面 InboundAudioOffload 已有 20 MB 封顶(更严), 但 provider 面本身对直接调用者/未来通道无大小保护; CLI 面(本地 whisper)无 API 大小限制(25MB 不适用)。本面补齐 provider 面大小守卫。

## 二 取证

- 外部证据(GitHub 代码搜索 + contents raw fetch, 2026-12-15, 归档 .tmp-build-logs):
  - GitHub 代码搜索 '"audio/transcriptions" "25 * 1024 * 1024"' total=4536(归档 inc381-search.log) —— 25MB 字面量预检为业界广泛实践(模糊总数为广度信号)。
  - bevibing/remote-opencode src/services/voiceService.ts(归档 inc381-precedent-voiceService.ts, 2354B, 已核验): MAX_FILE_SIZE = 25 * 1024 * 1024 + 调用前预检 throw 'File size exceeds 25MB limit'; WHISPER_TIMEOUT_MS=60s 与本方 AUDIO_TRANSCRIPTION_TIMEOUT_MS 同值(旁证)。
  - quailyquaily/coe internal/asr/openai.go(归档 inc381-precedent-coe-openai.go, 5615B, 已核验): maxOpenAIAudioUploadBytes = 25 * 1024 * 1024 + 精确字节错误消息 'audio payload is %d bytes, over OpenAI 25 MB upload limit' —— 精确字节消息先例(本面消息格式参照)。
  - prism-php/prism docs/providers/openai.md(inc-380 归档 33185B, 复核 L824-832): 「Whisper has a file size limit of 25 MB」+ PHP 客户端预检示例(size > 25 * 1024 * 1024)。
  - CreativeCrafts/laravel-ai-assistant docs/audio.md(inc-380 归档 7411B, 复核): 「25 MB max per request; configurable with OPENAI_AUDIO_FILE_SIZE_LIMIT_MB」—— 限制可配置先例(可配置面另挂账)。
  - openclaw(inc-339 归档, 复核): MEDIA_FFMPEG_MAX_BUFFER_BYTES = 10 * 1024 * 1024 —— 字节纪律先例(缓冲面); 时长面已融合(inc-345/380)。
  - 官方文档面: platform.openai.com 403(inc-380 如实记录); Azure 文档归档为 404 页(inc380-azure-whisper-doc.txt), openai-docs 归档为 Cloudflare 拦截页(inc380-openai-docs.txt) —— 死胡同, 如实记录。25MB 数值由多独立来源交叉佐证。
- 本地证据(行号为改动前基线 ef5ad4c):
  - electron/llm/AudioTranscription.ts: transcribeAudioWithConfig 无大小守卫(仅空 bytes 守卫 + 60s 超时 + inc-380 时长探测)。
  - electron/channel/InboundAudioOffload.ts L39: INBOUND_AUDIO_MAX_BYTES = 20 * 1024 * 1024(通道下载面, 更严); L71/L74 守卫 'audio exceeds transcription size limit'。
  - electron/llm/AudioCliTranscription.ts L41: AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS = 20*60(CLI 面时长; CLI 无 API 大小限制)。
  - electron/channel/LlmReplyGenerator.ts L36/L172/L186: provider 优先 + CLI 回退接线(inc-380)。

## 三 行业交叉参照

- remote-opencode / coe: 25MB 客户端预检 + 拒绝 —— 本面直接先例(fetch 核验硬证)。
- prism / laravel-ai-assistant: 25MB API 限制 + 客户端预检示例 + 可配置限制 —— provider 面预检先例。
- openclaw: MEDIA_FFMPEG_MAX_BUFFER_BYTES 10MB —— 字节纪律先例(缓冲面, 语义与本面 API 限制面不同)。
- inc-380 provider 面时长探测 / inc-345 CLI 面: 契约同构纪律(未设不守卫 / 超限诚实拒绝 / 不截断) —— 本面 maxBytes 契约逐项同构。
- InboundAudioOffload 20MB: 通道下载面更严封顶(既有不变); 与本面 25MB 为双重纪律(见五)。
- 学术侧无直接对应(客户端预检属 API 治理工程实践); 多段语音分块上传(VAD 分段/prism 大文件建议方向)为独立 backlog 项。

## 四 设计与实现

- 常量: AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES = 25 * 1024 * 1024, 定义于 AudioTranscription.ts(provider 面模块, 命名自文档化: provider API 限制)。
- opts 扩展: maxBytes?: number(契约与 inc-380 同构: 未设或非正 = 无大小守卫; 单测注入缝)。
- 守卫位置: bytes 守卫之后, inc-380 时长探测之前 —— 大小内存已知零 I/O, 廉价拒绝优先; 空 bytes 守卫优先。
- 错误消息: 'audio size X bytes exceeds transcription cap Y bytes' —— 精确字节无舍入歧义(边界 25.0MB 舍入会说谎); coe 精确字节先例; 与 CLI 面消息结构同构。
- 边界语义: length > maxBytes 拒绝, 恰好等于不拒绝(与时长面 durationMs > maxSeconds*1000 同构)。
- 生产接线: LlmClient.transcribeAudio params + maxBytes 透传; LlmReplyGenerator provider 调用传 AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES(单点策略); CLI 面不变(本地 whisper 无 API 大小限制)。
- 零新 IPC 通道 315 不变; 零 preload/渲染端改动。

## 五 偏离与如实声明

- 官方文档 403/404/Cloudflare 拦截如实记录; 25MB 由多独立社区来源 + 两个 fetch 核验代码先例交叉佐证。
- 代码搜索 total=4536 为 GitHub 模糊匹配总数, 仅作广度信号; 硬证为两个核验文件 + prism/laravel 文档。
- 与 20MB 下载封顶关系: 双重纪律 —— 通道下载面 20MB(更严, 既有不变) + provider API 面 25MB(保护直接调用者/未来通道); 两面常量不复用(语义不同: 下载纪律 vs API 限制)。
- 可配置面(OPENAI_AUDIO_FILE_SIZE_LIMIT_MB 风格)另挂账, 本面先立固定上限。
- 学术侧无直接对应(客户端预检属 API 治理工程实践)。
- 多段语音分块上传(VAD 分段方向)为独立 backlog 项, 不在本面。

## 六 测试

- 新 describe 'inc-381: provider 转写面字节大小守卫' 净 7 例(tests/unit/audio-transcription.test.ts, 既有文件追加):
  1. 超限(bytes 2000, maxBytes 1200) → 诚实拒绝, error 恰为 'audio size 2000 bytes exceeds transcription cap 1200 bytes', fetch 不调用(零浪费上传)。
  2. 恰好等于上限(1200/1200) → 继续发送请求(边界不超限, 守卫不触发)。
  3. maxBytes 未设 → 无大小守卫, 请求正常发出。
  4. maxBytes 为 0 或负数 → 视同未设(无大小守卫)。
  5. 空 bytes → bytes 守卫优先(不触发大小拒绝, error 含 bytes missing)。
  6. 大小守卫先于时长探测(超限零探测成本, probeImpl 不调用)。
  7. 常量契约: AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES = 25 * 1024 * 1024。
- 定向回归: audio-transcription + audio-cli-transcription + inbound-audio-offload 3 文件 79/79 全绿(既有 72 + 新 7)。
- vue-tsc --noEmit 0 错; eslint 改动 4 文件 0 错 0 警。
- 全量 Vitest 8138 passed, 0 failed, 36 skipped, 573 文件, 时长 601.40s。

## 七 Backlog 增量

- 本面兑现: provider 转写面字节大小守卫(inc-345/380 挂账的另一半)。
- 新挂账(优先序): 转写时长/字数用户可配置面(OPENAI_AUDIO_FILE_SIZE_LIMIT_MB 可配置先例); wav 转码兼容面(ffmpeg 预归一 provider 面); 多段语音分块上传面(VAD 分段/prism 大文件建议方向)。
- 既有挂账(不变): echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。
