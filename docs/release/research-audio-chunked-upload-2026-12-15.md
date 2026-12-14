# 调研报告: 多段语音分块上传面 —— 超限长语音从静默丢弃到分段转写(inc-386)

## 一 问题与动机

inc-380..384 把转写守卫(时长/大小/归一/分类指导)做齐, 但守卫的终点是拒绝:
超过时长或大小上限的语音 100% 诚实拒绝 —— 用户发一条长语音, bot 只能告知"超限",
语音内容彻底丢失。zeroclaw#11764 明列 "too long" 为静默丢弃原因之一; openclaw 对
长语音无分块能力(本地 CLI 面 -t maxDurationSeconds 截断、节点面 oversize 跳过,
代码搜索 "-segment_time" repo:openclaw/openclaw total=0); ankora audio-split 同痛点
直证("dropped in silence: OpenAI takes at most 25MB")。本面目标: 超限音频经 ffmpeg
分段逐段转写后拼接 —— 竞品一律丢弃/封顶的面, 本方正面解决。

## 二 取证

(2026-12-15, GitHub API 活体/检索, 归档 .tmp-build-logs/inc386-* + inc385-ffmpeg-formats.html)

- gbrain transcribeLargeFile(inc386-gbrain-transcription.ts 8315B, master 活体):
  生产级分块先例 —— >25MB → ffprobe duration → bytesPerSecond = size/duration →
  segmentSeconds = floor(20MB/bytesPerSecond)(0.8 安全系数 20/25)→
  ffmpeg -f segment -segment_time N -c copy segment_%03d.ext → readdir 前缀过滤 + sort →
  逐段转写 + 时间戳偏移 → join(' ') 拼接 → finally rmSync; execFileSync 参数数组
  (#245 禁 shell 串); ffmpeg 缺失 → 诚实错误带安装指引。其 "overlap" 注释已过期
  (代码无 overlap)—— 如实记录。
- ffmpeg segment muxer 官方文档(inc385-ffmpeg-formats.html 活体 366KB): segment_time
  缺省 2; splitting 非帧精确; segment_format 缺省按文件名扩展名推断; 每段自关键帧起;
  image2 式 pattern(segment-%03d.ext); segment_list csv 给 filename/start/end。
- whisperX(inc386-whisperx-readme.md 16328B, 学术方向): "VAD preprocessing, reduces
  hallucination & batching with no WER degradation"; "conditioning on previous context
  ... better results on long audio"(L155)→ VAD 分段 + 段间上下文挂账 inc-387。
- ankora audio-split.ts(inc386-ankora-audio-split.ts 4284B): 同痛点 + segment muxer
  splitAudio 先例。zeroclaw#11764(inc386-issues-long-audio-chunk.json): "too long"
  为丢弃原因直证。搜索面 "-segment_time" audio language:typescript total=909
  (inc386-search-ts-segment-time.json)。
- 本仓既有面: inc-380 探测/inc-381 大小守卫/inc-383 归一配方/inc-384 分类指导 ——
  本面全部复用(配方同源, 守卫序重构, 分类指导随提取的上传 helper 共用)。

## 三 行业交叉参照

- gbrain: 分段公式(bytesPerSecond + 0.8 安全系数)与 join(' ') 拼接逐项等价; 其 -c copy
  无损分段本方 v1 未取(重编码规避容器推断与端点兼容问题, 挂账); 其时间戳偏移拼接
  本方未做(v1 无段间时间对齐需求, 转写文本拼接即可)。
- openclaw: 无分块(截断/跳过)—— 本方超越面。zeroclaw: 丢弃痛点 —— 本方正面解决。
- ankora: segment muxer 先例同构。whisperX(学术): VAD 分段 + 段间上下文方向挂账。
- Hermes/codex/deepseek harness/workbuddy: 无公开长语音分块转写证据(如实)。

## 四 设计与实现

- FfmpegMedia.ts: segmentAudioForProvider(路径版; gbrain 先例融合)—— 重编码配方与
  normalizeAudioForProvider 同源(16kHz 单声道 pcm_s16le / libmp3lame 64k)+ segment
  muxer(-f segment -segment_time N, pattern segment-%03d.ext); 常量
  MEDIA_SEGMENT_TIMEOUT_MS=300s / PROVIDER_SEGMENT_MAX_CHUNKS=30 /
  PROVIDER_SEGMENT_SIZE_SAFETY=0.8(gbrain 20/25); readdir 过滤 + sort; 空 → throw。
- AudioTranscription.ts: probeDurationCapError → probeAudioDurationMs(返回毫秒时长,
  超限判定文本不变, 供分块复用不二次探测); 守卫序重构(sizeExceeded/时长超限 ×
  分块开关四象限, 关闭面逐字节旧文本零回归); 上传代码提取 uploadTranscriptionBytes
  (单次面行为逐字节不变, 既有测试钉死; allowEmptyText 缝供分块空段); 分块主函数
  transcribeChunkedViaProvider(segmentSeconds 帽收敛 → 段数帽前置拒绝 → 暂存分段 →
  逐段大小复检 → 逐段上传 → join(' ') → 全空拒绝 → finally 清理); chunkSegmentFileName
  段号后缀; segmentImpl/chunkStagingRoot 注入缝。
- 链路: LlmClient.transcribeAudio chunkedUpload 透传; LlmReplyGenerator chunkEnabled =
  audio.providerChunkedUpload !== false(缺省启用)→ transcribeAudio 透传 +
  transcribeInboundAudio timeoutMs = 分块时 INBOUND_AUDIO_OFFLOAD_CHUNKED_TIMEOUT_MS
  (300s, 分块逐段耗时超 60s 单候选 race 余量)。
- 旋钮: nova.audio.providerChunkedUpload(''/'auto'/垃圾 = 启用缺省; 'off' = 关闭);
  audioSettings 七键 + composable 七键 + Settings.vue el-select(auto/off)+ i18n 四键。

## 五 偏离与如实声明

- v1 一律重编码(gbrain -c copy 无损挂账 inc-387): 重编码成本 = 长音频转码耗时, 但换
  来容器/端点兼容性确定(分段配方与归一配方同源)。chunk 缺省格式 mp3(尺寸安全)。
- 成本声明: 分块启用后超限音频转写 API 调用次数上升(段数次); 关闭旋钮 'off' 即回
  旧行为。默认启用理由: 超限音频今天 100% 丢弃, 分块严格更优。
- 整体失败诚实: 任一段失败 → 整体 ok:false 点名段号(v1 无部分结果披露, 挂账);
  空文本段贡献 '' 非失败(中段静音正常; 与单次面"空文本拒绝"语义差异如实)。
- 分段非帧精确(ffmpeg segment muxer 纪律, 官方文档): 段边界按关键帧对齐, 段间文本
  可能有词级切割 —— whisperX 段间上下文方向挂账 inc-387。
- 探测失败(size-only 触发)→ 诚实拒绝旧 size 文本: 分段公式需已知时长; 生产链路
  maxDurationSeconds 恒有值(默认 1200), 该分支仅防御缝。
- CLI 面不动(whisper CLI 内部自处理长文件); 桌面聊天面不转写(既有口径)。
- 既有 3 测试显式加 chunkedUpload: false 钉旧拒绝契约(语义零回归, 非行为变更)。

## 六 测试

- tests/unit/ffmpeg-media.test.ts 追加 inc-386 describe 净 8 例: 常量钉死 / wav 参数
  逐项等价 / mp3 参数逐项等价 / 排序稳定 + 非段文件过滤 / 零段 throw / 超时 throw /
  非零退出 throw / 非正 segmentSeconds throw。
- tests/unit/audio-transcription.test.ts 追加 inc-386 describe 净 14 例: 大小超限分块
  成功(0.8 公式钉死 segmentSeconds=4 + 空格拼接) / 时长超限分块成功 / 分块关 → 旧
  拒绝文本逐字节(时长 + 大小) / 探测失败诚实拒绝 / 段数帽前置拒绝 / 分段 throw /
  零段拒绝 / 逐段失败点名段号 / 空段贡献空串 / 全空拒绝 / 逐段大小复检 / 过密拒绝 /
  归一旋钮 wav 跟随 / 暂存确定性清理。既有 3 测试加 chunkedUpload: false(不改断言)。
- tests/unit/audio-settings-limits.test.ts 追加旋钮 describe 净 4 例; tests/unit/
  audio-settings.test.ts 追加 composable 旋钮 describe 净 3 例; tests/unit/
  llm-reply-generator.test.ts 追加 LG-13 净 3 例(透传 true / off false / 常量钉死)。
- 定向回归: 7 文件 181/181 全绿(含既有 inc-343/380/381/382/383/384/385 组不改而过
  = 重构验证)。vue-tsc --noEmit 0 错; eslint 改动 15 文件 0 错 0 警。
- 全量 Vitest 8222 passed, 0 failed, 36 skipped, 575 文件, 时长 606.42s。

## 七 Backlog 增量

- 本面兑现: 超限长语音分块转写(zeroclaw 丢弃痛点正面解决; openclaw 无分块超越)。
- 新挂账(优先序): VAD 分段(silencedetect 替代固定时长切分, whisperX 方向); 段间上下文
  拼接(whisperX conditioning 方向); -c copy 无损分段选项(小文件快路径); 部分结果披露面
  (任一段失败已得文本不丢); CLI 面分块; 段间时间戳偏移拼接(字幕向)。
- 既有挂账(不变): 确定性告知面; 失败 kind 进错误契约(枚举化); echoTranscript 出站回显面;
  归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧;
  视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets
  出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对;
  listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展;
  断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道;
  大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。
