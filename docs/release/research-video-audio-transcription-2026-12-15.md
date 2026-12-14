# 调研报告: 视频音轨转写面 —— 从帧集视觉到音轨 ASR 双通道理解(inc-390)

## 一 问题与动机

inc-389 兑现视频抽帧理解后, 视频理解仍缺音频维度: 用户发带对白的视频, bot 只看
到画面, 听不到声音 —— "视频 → 口播文字" 链路断在音轨。本面兑现挂账。openclaw 有
audio 与 video 双能力面(per-capability image/audio/video, 音频转写 Transcript 标记),
但视频取原生视频模型方向(video_url / video provider), 未公开视频音轨抽取转写路径。
本面融合双能力: 视频 → ffmpeg 音轨抽取(-vn) → 复用 inc-383~388 全套音频栈
(归一/分块/VAD/部分披露/CLI 回退) → [入站视频转写] 理解行 —— 与 inc-389 帧集
视觉面构成双通道视频理解。

## 二 取证

(2026-12-15, ffmpeg 官方文档活体 + openai/whisper 内核 + GitHub 代码检索 + 先例归档;
调研笔记 .tmp-build-logs/inc390-research-notes.md, 抓取 inc390-fetch.cjs/inc390-fetch2.cjs
3 次重试 + 4s 退避全成功)

- ffmpeg 官方 CLI 手册(FFmpeg master doc/ffmpeg.texi 137550B 活体,
  inc390-evidence-ffmpeg-cli-texi.txt): L570-574 "-vn / -an / -sn / -dn options can be
  used to skip inclusion of video, audio, subtitle and data streams respectively"(手动
  map 或自动选流皆然, 复杂滤镜图输出流除外); L1708-1714 -vn 输出选项语义 —— 纯音频
  抽取官方语义明确。
- openai/whisper whisper/audio.py(4945B 活体, inc390-evidence-whisper-audio-py.txt):
  load_audio = ffmpeg -nostdin -threads 0 -i <file> -f s16le -ac 1 -acodec pcm_s16le
  -ar 16000 -; SAMPLE_RATE=16000 硬编码 —— 任何媒体文件(含视频)可直读(ffmpeg 自动
  选流取音频), 16kHz 单声道为 ASR 硬定约。
- GitHub 代码搜索 extractAudioTrack language:typescript → total_count 378
  (inc390-evidence-search-extractAudioTrack.json 51368B): 首命中
  aqm857886159/Nomi electron/video/extractAudioTrack.ts(本地优先 AI 影像工作室,
  Electron; 5255B 归档 inc390-evidence-nomi-extractAudioTrack.ts)—— 同名同功能直接
  先例: buildAudioTrackArgs -y -i <in> -vn -ac 1 -ar 16000 -b:a 64k <out>; 参数依据
  (whisper 内部 16k 单声道重采样, 64kbps 约 8KB/s, 82 秒视频 644KB, whisper 25MB
  上限约支撑 52 分钟); 无音轨不是错误(hasAudio:false → 跳过转写); 产物
  existsSync + size===0 校验; 中间产物不入素材库。
- GitHub 代码搜索 "-vn" "-ar 16000" language:typescript → total_count 365
  (inc390-evidence-search-vn-16000.json 48606B): wexloops/openfield server/whisper.ts,
  nexu-io/openmotion shared/transcript-tool.ts, BenAIOS/benai-skills
  video-repurposing/scripts/transcribe.ts, getopenscreen/openscreen
  electron/media/audioPeaks.ts, agentes-chat/agentes-chat media-review.ts,
  AtomicBot-ai/atomic-agent src/tools/audio/whisper-args.ts —— 16k 单声道抽取 + ASR
  为生态收敛形态。
- openclaw media understanding 文档(inc324-openclaw-media-understanding-doc.md
  36403B 归档复用): per-capability image/audio/video; 音频转写 Transcript 标记;
  预算 audio 20MB/60s, video 50MB/120s; 5-marker 预算纪律。

## 三 行业交叉参照

- openclaw: audio+video 双能力, 视频取原生视频模型(video_url/provider plugin)方向
  —— 本方取 ffmpeg 预处理 + ASR 栈复用方向, 互补(方向差异如实声明); 融合点 = 音频
  栈全套复用(分块/VAD/部分披露/CLI 回退/maxChars 纪律) + 失败披露面融合。
- Nomi(aqm857886159): 同名 extractAudioTrack 先例 —— 配方一致(-vn -ac 1 -ar 16000
  -b:a 64k mp3), 本方更严(-sn -dn + 显式编码 + -hide_banner -nostdin -loglevel
  error); 其 hasAudio 探测前置守卫 v1 缺位(非零退出/无产物 throw → 诚实跳过覆盖同
  语义), 挂账。
- openai/whisper: 视频文件直读(ffmpeg 自动选流)—— 本方显式 -vn 抽取(中间产物可见,
  转写栈复用, 与 ASR 端点解耦)。
- whisperX: VAD 预处理降幻觉(inc-387 已实现同方向); --interleaved_context 段间上下文
  条件化与强制对齐词级时间戳(backlog 挂账)。
- Qwen2.5-Omni(arxiv 2503.20215, 59801B 归档 inc390-evidence-qwen-omni-readme.md):
  全模态原生方向(文/图/音/视频端到端, MMAU 音频理解开源第一)—— 本方取本地优先
  provider 无关预处理管线(偏离原因: 任意 chat provider 可用, 不依赖 omni 端点,
  可审计; 如实声明)。
- Hermes/codex/deepseek harness/workbuddy: 无公开入站视频音轨转写证据(如实)。

## 四 设计与实现

- FfmpegMedia.ts: extractAudioTrack 内核 —— -hide_banner -nostdin -loglevel error -y
  -i <in> -vn -sn -dn -ar 16000 -ac 1 [-c:a libmp3lame -b:a 64k | -c:a pcm_s16le]
  <out>(配方与 normalizeAudioForProvider 同源; 16k 单声道与 whisper 硬定约同源);
  超时缺省 MEDIA_SEGMENT_TIMEOUT_MS 300s(纯音频解码同量级); 非零/超时 → throw;
  产物校验(非常规文件或 0 字节 → throw —— Nomi 产物校验融合, 无音轨/静默失败诚实
  缺位)。
- InboundVideoOffload.ts: extractVideoAudioCandidates(每视频暂存 mkdtemp
  'piclaw-video-audio-' → 音轨抽取 → 120s 逐项超时 race → 读字节(空字节跳过) →
  转写候选 {label, bytes, fileName, mime 按扩展名派生 .wav → audio/wav 否则
  audio/mpeg} → finally 确定性清理; 抽取失败/超时诚实跳过; maxCount 封顶 2);
  formatInboundVideoTranscription('[入站视频转写] 视频 label: 文本', 音频理解行同
  纪律)。
- InboundAudioOffload.ts: InboundAudioFailure + itemNoun(缺省语音; 视频音轨面置
  video)→ formatInboundAudioFailureNotice 逐条选词(去重/溢出折叠/部分截断纪律
  不变; 溢出汇总行保留语音字样零回归)。
- 接线: LlmReplyGenerator —— 共享转写回调 createTranscribeFn 提取(provider 面 +
  CLI 回退 + 部分披露, 音频面行为逐项不变, 既有测试不改而过 = 零回归验证); 视频
  音轨面 (hasAudioConfig || audioCli) 门控 + audio 配置单点解析同源
  (chunkEnabled/maxDurationSeconds/maxBytes/maxChars) + transcribeInboundAudio 复用
  (超时 chunkEnabled?300s:60s 同源) + onFailure 融合(itemNoun=video) + 失败告知行
  重算 + extractAudioTrack 注入缝(单测 DI) + textParts 追加 videoTranscriptionText
  + 系统提示登记 [入站视频转写] marker 族与 [入站语音失败提示] 行扩展(主体可为
  视频文件名)。

## 五 偏离与如实声明

- 非全模态原生理解(帧集视觉 + 音轨 ASR 双通道近似)—— 与 Qwen-Omni/Gemini 原生
  方向差异如实声明; 本地优先 provider 无关为取向原因。
- 无音轨/抽取失败 v1 诚实跳过(事实行兜底); Nomi hasAudio 探测前置守卫与抽取失败
  告知行挂账(对齐 inc-385 纪律)。
- 溢出汇总行保留语音字样(零回归优先); itemNoun 仅 video/语音二态。
- 无用户旋钮(audio 配置门控同音频面); mp3 64k 抽取(CLI wavRequired 面自带 16-bit
  WAV 预归一, 直传兼容)。
- 既有测试零回归: 音频/图片/视频描述面既有断言不改而过(LG-6~LG-16 全过)。

## 六 测试

- tests/unit/ffmpeg-media.test.ts 追加 inc-390 describe 净 4 例: 参数逐项等价
  (-vn -sn -dn + 16k 单声道 + mp3 64k + 产物校验 + 300s 帽)/ wav 配方 pcm_s16le /
  非零与超时 throw / 产物缺失与 0 字节 throw。
- tests/unit/inbound-video-offload.test.ts 追加净 5 例: 候选采集(正常 + mime 派生 +
  暂存清理)/ wav mime / 抽取 throw + 超时 + 空字节跳过 / maxCount 封顶 / format
  形态 + 空 + 无效。
- tests/unit/llm-reply-generator.test.ts 追加 LG-17 净 7 例: 视频 + audio 配置 →
  音轨抽取 → 转写 → 理解行(注入缝字节/fileName/mime/provider/model 逐项)/ audio
  未配置跳过 / 抽取失败跳过 / CLI 回退复用(cliSpy 收字节)/ 转写失败披露融合
  (视频选词 + 部分已得)/ 系统提示 marker 登记 / 语音 + 视频混合消息两面独立
  (音频面零回归钉死)。
- 定向回归: 3 文件 121/121 全绿首轮通过(既有组不改而过 = 零回归验证)。vue-tsc
  --noEmit 0 错; eslint 改动 7 文件 0 错 0 警。
- 全量 Vitest 8300 passed, 0 failed, 36 skipped, 576 文件, 时长
  606.10s。

## 七 Backlog 增量

- 本面兑现: 视频音轨转写(openclaw audio+video 双能力方向融合; Nomi 先例交叉参照)。
- 新挂账(优先序): 抽取失败告知行(对齐 inc-385 纪律); hasAudio 探测前置守卫
  (Nomi 纪律); CLI 回退路径 provider 部分结果披露(可选面); 段间上下文拼接
  (whisperX conditioning); VAD 阈值每通道调优面; -c copy 无损分段选项; CLI 面分块;
  段间时间戳偏移拼接。
- 既有挂账(不变): 确定性告知面; 失败 kind 进错误契约(枚举化); echoTranscript 出站
  回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面;
  视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理;
  extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由;
  fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证;
  永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二
  时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面;
  fsync 可选面。
