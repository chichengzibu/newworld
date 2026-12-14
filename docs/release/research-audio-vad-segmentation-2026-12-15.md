# 调研报告: VAD 静音感知分段面 —— 从固定时长切分到静音中点切分(inc-387)

## 一 问题与动机

inc-386 把超限长语音从静默丢弃做到分块转写, 但切分是固定时长(segment muxer): 段边界与
语句/停顿边界无关, 段间文本可能出现词级切割 —— whisperX 学术面直证 "VAD preprocessing
reduces hallucination & batching with no WER degradation"。竞品面: openclaw 无分块,
leon/lossless-cut 有 silencedetect 先例但均为单点用途, codex/deepseek harness/Hermes/
workbuddy 无公开 VAD 分段证据(如实)。本面目标: 超限音频先 ffmpeg silencedetect 探测
静音, 切点对齐静音中点再分段 —— 固定时长切分的严格更优替代; 探测失败/无结果诚实回退
固定切分, 零回归。

## 二 取证

(2026-12-15, ffmpeg 官方文档活体 + GitHub API/检索, 归档 .tmp-build-logs/inc387-*)

- ffmpeg silencedetect 官方文档(inc387-silencedetect-doc.txt 15515B +
  inc387-ffmpeg-filters-texi.txt 992906B 活体): 语法 silencedetect=n=-50dB:d=5;
  元数据键 lavfi.silence_start/silence_end/silence_duration; stderr 行形态
  "[silencedetect @ 0x...] silence_start: X" / "silence_end: X | silence_duration: Y"。
- leon-ai/leon develop(inc387-leon-media-analysis.ts 6019B): 生产先例 ——
  SILENCE_NOISE_DB=-60 / SILENCE_DURATION_SECONDS=0.25; 宽松 indexOf(key+': ') 解析;
  start→end 顺序配对; MAX_SPANS=10_000 防御帽; -nostdin 纪律。
- victorgao001/lossless-cut master(inc387-losscut-ffmpeg.ts 23305B): silence_end 正则
  + start = end - duration 反推(对缺失 silence_start 行健壮)+ NaN 守卫;
  -af silencedetect + -vn + -f null - 全解码探测形态。
- 搜索面: "silencedetect" language:typescript total=5736
  (inc387-search-ts-silencedetect.json); "silence_start" total=1932
  (inc387-search-ts-silence-start.json) —— 生态活跃, 无平台级 VAD 分段融合先例。
- whisperX(inc386-whisperx-readme.md 归档): VAD 降幻觉方向(学术锚)。
- 本仓既有面: inc-383 归一配方 / inc-386 分段内核与分块主函数 —— 本面全部复用
  (切点分段重编码配方与归一配方同源)。

## 三 行业交叉参照

- leon: 解析三纪律(宽松子串 / 顺序配对 / 跨度帽)逐项等价; 其 -60dB 阈值对语音消息
  通道偏保守(背景噪声漏检), 本方 -35dB 语音折中并如实声明。0.25s 与 0.3s 同量级。
- lossless-cut: end-duration 反推纪律融合(对 ffmpeg 行形态变体健壮); -nostdin 纪律。
- openclaw/codex/deepseek harness/Hermes/workbuddy: 无公开 VAD 静音分段证据(如实)——
  本方融合 whisperX 方向为超越面。

## 四 设计与实现

- FfmpegMedia.ts: 常量 PROVIDER_VAD_NOISE_DB=-35 / PROVIDER_VAD_MIN_SILENCE_SECONDS=0.3
  / PROVIDER_VAD_MAX_SILENCES=10_000(leon 帽等价); AudioSilenceSpan 接口;
  parseSilencedetectOutput 纯函数(宽松 indexOf + end-duration 反推 + NaN 守卫 +
  end>start 丢弃 + 帽截断); detectAudioSilences
  (-hide_banner -nostdin -loglevel info -i <in> -vn -af
  silencedetect=noise=<db>dB:d=<sec> -f null -; 非零/超时 throw; 无静音 → 空数组
  诚实缺位); sliceAudioSegments(bounds=[0,...cutPoints,totalSeconds]; 逐段
  -ss 输入侧 + -t 输出时长无歧义 + 重编码配方与归一同源 16kHz 单声道; 切点校验严格
  递增且在 (0,totalSeconds) 内; 逐段失败 throw; readdir 前缀过滤 + sort; 空 throw)。
- AudioTranscription.ts: buildSilenceAlignedCutPoints 纯函数(targets=k*segmentSeconds;
  容差窗 0.25*segmentSeconds 内取最近静音中点; minGap=max(1,floor(segmentSeconds/2))
  单调性防御 → 退精确目标 → 仍违跳过; 帽 PROVIDER_SEGMENT_MAX_CHUNKS-1=29);
  transcribeAudioWithConfig 与 transcribeChunkedViaProvider 增 segmentMode/
  silenceDetectImpl/sliceImpl 缝; VAD 分支: detect(catch → [] 诚实缺位)→ 切点构建 →
  空切点回退 segmentImpl(防御分支)→ sliceImpl(throw → 诚实拒绝不回退, 段文件已写)。
- 旋钮链: nova.audio.providerSegmentMode('time' = 固定时长; 其余 = vad 缺省);
  audioSettings get/set 诚实归一; LlmClient segmentMode 透传; LlmReplyGenerator
  audio.providerSegmentMode 透传; composable audioProviderSegmentMode ref('auto')
  八键 Promise.all; Settings.vue VAD 行 el-select(auto/time) + audioSegmentHint;
  zh/en 各四键(audioSegmentMode/Auto/Time/Hint)。

## 五 偏离与如实声明

- 噪声阈值 -35dB 为语音消息通道折中(leon -60 保守漏检, -20 以上有切语风险), 非官方
  推荐值; 每通道调优面挂账。
- 分块路径 segmentSeconds < durationSec 恒成立(caps 推导)→ 无静音也必有精确切点 →
  "回退 segmentImpl" 分支经公共 API 不可达, 为防御性死分支(如实声明)。
- 切点分段非帧精确(-ss 输入侧 + 重编码, 边界按编码帧对齐): 词级切割减少但不根除;
  whisperX 段间上下文拼接挂账。
- 切点分段失败不回退固定切分(段文件已写 → segment muxer 命名冲突风险), 诚实拒绝点名。
- 成本声明: VAD 增加一次全解码 silencedetect 探测(CPU 换切点质量); 旋钮 'time' 回纯
  固定分段。默认 vad 理由: 静音中点切分严格更优于词切割(whisperX 方向)。
- CLI 面不动(whisper CLI 内部自处理); 桌面聊天面不转写(既有口径)。
- 既有测试零回归: 内核 segmentMode 缺省 undefined = time 路径, inc-386 全部测试不改
  而通过。

## 六 测试

- tests/unit/ffmpeg-media.test.ts 追加 inc-387 三个 describe 净 10 例: 解析(顺序配对
  / end-duration 反推 / NaN 守卫丢弃)/ detect(参数逐项等价 / 常量钉死 + 自定义覆盖
  / 非零与超时 throw)/ slice(参数逐项等价 / wav 配方 / 非法切点 throw / 逐段失败与
  零段 throw)。
- tests/unit/audio-transcription.test.ts 追加两个 describe 净 11 例:
  buildSilenceAlignedCutPoints(无静音精确目标 / 时长守卫空数组 / 容差中点 / 容差外
  退精确 / minGap 单调防御 / 帽 29)+ 接线(vad 切点分段钉死 cutPoints/totalSeconds/
  format / 无静音精确切点降级 / detect throw 降级 / slice throw 诚实拒绝 / time 零
  回归)。
- tests/unit/audio-settings-limits.test.ts 追加旋钮 describe 净 4 例; tests/unit/
  audio-settings.test.ts 追加 composable describe 净 3 例; tests/unit/
  llm-reply-generator.test.ts 追加 LG-14 净 2 例(透传 vad/time)。
- 定向回归: 7 文件 211/211 全绿(既有 inc-343/380..386 组不改而过 = 零回归验证)。
  vue-tsc --noEmit 0 错; eslint 改动 15 文件 0 错 0 警。
- 全量 Vitest 8252 passed, 0 failed, 36 skipped, 575 文件, 时长 609.16s。

## 七 Backlog 增量

- 本面兑现: VAD 静音感知分段(whisperX 方向融合; 固定时长切分的严格更优替代)。
- 新挂账(优先序): 段间上下文拼接(whisperX conditioning 方向); VAD 阈值每通道调优面;
  部分结果披露面(任一段失败已得文本不丢); -c copy 无损分段选项(小文件快路径);
  CLI 面分块; 段间时间戳偏移拼接(字幕向)。
- 既有挂账(不变): 确定性告知面(不经 LLM 转述直达通道, 较重面); 失败 kind 进错误契约
  (枚举化); echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面;
  理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫;
  isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及
  归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit
  契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件
  面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览;
  EventBus 历史面持久化可选面; fsync 可选面。
