# 调研报告: provider 转写失败分类面 —— 端点错误可操作指导(inc-384)

## 一 问题与动机

inc-383 立了预归一旋钮, 但用户开启前无从知道端点挑剔格式: 转写失败时
transcribeInboundAudio 逐项 catch 静默跳过(诚实降级纪律), LlmResponse.error 仅状态码 +
截断 body —— 错误契约无分类, 日志无点名, 用户侧完全无感。

FastFlowLM#1317(closed, 已修)同构教训: 通用 HTTP 500 掩盖真实原因(仅服务端控制台可见),
嵌入方拿不到可操作错误 → 修复 = 原因进错误契约(与日志同文本)。

本面目标: 转写失败分类(format/auth/rate/server/other) + 可操作指导(format → 预归一旋钮 /
查端点文档; auth → 密钥; rate → 稍后重试) + 日志面点名; 不新增 UI 面(UI 提示面挂账)。

## 二 取证

(2026-12-15, GitHub API 活体/检索, 归档 .tmp-build-logs/inc384-*)

- the-teacher/active_harness docs/requests/audio_transcription.md(8445B 活体, 转写错误映射文档):
  :openai 映射 invalid_api_key/unauthorized → InvalidApiKeyError, rate_limit_exceeded →
  RateLimitError, content_filter → SafetyBlockedError, server → ServerError, 其余 →
  InvalidRequestError; :openrouter 映射 401 → InvalidApiKeyError, 402/429 → RateLimitError,
  500-504 → ProviderUnavailableError; "Error mapping is HTTP-status/error-code based";
  已对照真实 OpenAI 响应验证(invalid key → InvalidApiKeyError; 无 billing → InvalidRequestError
  insufficient_quota); 每 provider 接受扩展名表互异(openai 表 .mp3 .mp4 .mpeg .mpga .m4a .wav
  .webm; openrouter 表含 .ogg .aac) —— 端点格式/错误口径因 provider 而异的直接文档证据。
- ROCm/FastFlowLM#1317(closed, 直接设计先例): 通用 500 "Failed to load model!" 掩盖真实原因
  → 修复 = load_failed_message 把原因带进 HTTP 错误(与日志同文本), OpenAI shape 不变;
  /v1/audio/transcriptions 路径同样转发原因。
- 本仓 ErrorClassifier(electron/agent/, 纪律复用): 分类必须先于决策, 状态码/结构化信号优先,
  字符串匹配仅兜底且收窄为无歧义词组(原版裸 'rate' 误匹配 generate/moderate 的教训)。
- inc383 归档交叉: riffado#383 Ollama 400 body "Failed to load image or audio file"(format 类
  实证)+ permanent 分类方向; Hermes#142624 OpenRouter 400 body "Unsupported response_format"
  (协议问题而非容器问题 —— 裸 unsupported/format 关键词会误分类的铁证)。
- inc384-search-openai-error-codes.json: invalid_api_key/rate_limit_exceeded 镜像 total=1192。
- inc384-search-unsupported-media-type.json: "Unsupported media type" total=113(sglang
  http_server.py, AGIME audio.rs 等)。
- inc384-issues-ollama-load-fail.json: total=227(riffado#377 原始 bug + FastFlowLM#1317 等)。
- whisper.cpp server README 无错误响应文档(inc-383 归档核验, 如实); platform.openai.com 403
  (inc-380 起如实记录)。

## 三 行业交叉参照

- ActiveHarness: provider 差异化错误映射(error-code based)+ InvalidRequestError 兜底 → 本面为
  转写内核等价(单分类函数 + 状态码优先)。
- FastFlowLM: 原因进错误契约 + 日志 → 本面同构(hint 进错误契约 + LogManager.warn 点名)。
- riffado: permanent 分类不循环 → 转写面单次语义无重试, 纪律等价。
- ErrorClassifier(本仓 agent 面): retry 导向分类 → 本面 guidance 导向(format 检测), 纪律复用
  (状态码优先 + 窄短语), 模块不耦合。
- openclaw/Hermes/codex/deepseek harness: 无公开转写错误分类面证据(如实)。

## 四 设计与实现

- classifyTranscriptionFailure(status, bodyText) 纯函数(导出可测): 401/403 → auth; 429 → rate;
  >=500 → server; 400/415/422 + 窄短语命中 → format; 其余 other(诚实兜底, 不猜原因)。
- 窄短语集(15 个限定词组, 无歧义): unsupported media / invalid media / media type / mime / codec /
  decode / failed to load / cannot load / audio file / unsupported format / invalid format /
  unsupported audio / unsupported container / invalid file / unsupported file。
- 关键取舍: 不用裸 unsupported/format(Hermes#142624 的 response_format 400 是协议问题, 命中会
  误导用户去开归一 —— 归一不解决 response_format); 不用裸 rate(ErrorClassifier 原版教训)。
- transcriptionFailureHint(kind, normalizeEnabled) 纯函数: format + 未开 → 旋钮指导
  (nova.audio.providerNormalizeFormat = wav or mp3); format + 已开 → 查端点文档/服务端转换
  (whisper.cpp server --convert 方向, inc-383 取证); auth → 检查 provider 密钥(转写复用
  provider 密钥, inc-343 纪律); rate → 端点限流稍后重试; server/other → 空串(诚实缺位)。
- 接线: transcribeAudioWithConfig !res.ok 分支 —— 分类 + hint 拼入错误契约
  ('transcription HTTP <status>: <body> (<hint>)'); format/auth/rate → LogManager.warn 点名
  (可调试; AudioCliTranscription/LlmClient 已有 LogManager 先例); 截断 body 纪律不变(300)。
- 不做: 自动重试(单次语义, riffado permanent 纪律); UI 提示面(挂账); 402/content_filter 细分
  (证据不足, 诚实 other; content_filter 先例记录在案)。

## 五 偏离与如实声明

- openclaw/Hermes 无公开转写错误分类面先例 —— 本面为原创设计(取证源: ActiveHarness 错误映射
  文档 + FastFlowLM 原因转发先例 + 本仓 ErrorClassifier 纪律)。
- ActiveHarness 视成功空 text 为 '无语音' 而非失败; 本方面前 ok:false 'transcription response
  has no text' → 逐项跳过(事实行兜底) —— 语义差异挂账不擅动。
- 402/content_filter/SafetyBlocked 类不细分(ActiveHarness 有先例, 本方无对应用户侧可操作动作)
  → 诚实 other。
- 分类基于截断 body(300 字符, 与错误契约同源) —— 原因在截断点之后可能漏判, 诚实 other。
- 不新增 UI 面: 指导进错误契约 + 日志; UI 提示面(设置页/聊天面)挂账(较重面, 另迭代)。
- LogManager.warn 每失败一次一条(无聚合; 转写面低频, 可接受)。

## 六 测试

- tests/unit/audio-transcription.test.ts 追加三个 describe 净 8 例: classifyTranscriptionFailure
  3 例(Ollama/415/mime/decode/422 → format; Hermes response_format → other 窄短语纪律铁证;
  auth/rate/server/other 状态码优先 8 断言); transcriptionFailureHint 2 例(format 开/关两形态;
  auth/rate 文案; server/other 空串); 分类接线 3 例(400 Ollama body → error 含旋钮指导;
  400 + 归一已开 → 指导换形态查文档/服务端转换; 401/429 → 指导; 500 → 无指导后缀精确相等)。
- 定向回归: 8 文件 166/166 全绿(audio-transcription + audio-provider-normalize + ffmpeg-media +
  llm-reply-generator + inbound-audio-offload + audio-settings + audio-settings-limits +
  audio-cli-transcription)。
- vue-tsc --noEmit 0 错; eslint 改动 2 文件 0 错 0 警。
- 全量 Vitest 8173 passed, 0 failed, 36 skipped, 575 文件, 时长 606.91s。

## 七 Backlog 增量

- 本面兑现: 端点格式严格性分类面(provider 错误分类 → 可操作指导 + 日志点名)。
- 新挂账(优先序): 转写失败原因 UI 提示面(设置页/聊天面暴露指导, 较重面);
  多段语音分块上传面(VAD 分段/prism 大文件建议方向)。
- 既有挂账(不变): echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面;
  理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫;
  isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点;
  多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证;
  永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源;
  媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。
