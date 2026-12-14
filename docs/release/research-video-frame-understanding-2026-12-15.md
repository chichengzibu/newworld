# 调研报告: 视频抽帧理解面 —— 从事实行兜底到帧集视觉理解(inc-389)

## 一 问题与动机

InboundMediaInfo.kind 有 'video', 但理解面只覆盖 image(内联/卸载 inc-342)与 audio
(转写 inc-343/344): 用户发视频, bot 只能告知收到视频, 内容完全不可理解。InboundMediaOffload
头注明示 "视频抽帧执行器另行挂账(backlog)" —— 本面兑现。openclaw 有视频理解能力
(per-capability video + [Video] block + video_url 原生面 / provider plugin 面), 本方取
抽帧方向融合: 均匀抽帧 + 帧集入视觉模型, 不依赖 video_url 端点, 通用视觉模型兼容。

## 二 取证

(2026-12-15, 本仓既有 openclaw 文档归档活体 + ffmpeg 官方文档 + GitHub 检索)

- openclaw media understanding 文档(inc324-openclaw-media-understanding-doc.md 活体):
  video 能力面 —— per-capability `video: { enabled: true }` + `[Video]` block +
  gemini-3-flash-preview capabilities ["image","video"] 示例; 预算面直证: maxChars 500
  (image/video 同口径)、maxBytes 50MB video、timeoutSeconds 120 video(长于 image/audio
  60); L148 video_url content parts 原生视频直达(无独立视频模型 → 交回复模型); 处置
  记录(closed disposition)与 5-marker 共享预算纪律。
- ffmpeg fps 滤镜官方文档(inc387-ffmpeg-filters-texi.txt L14855 活体): "Convert the
  video to specified constant frame rate by duplicating or dropping frames"; fps 参数
  接受表达式(source_fps/ntsc/pal/film), 缺省 25。
- "-frames:v" GitHub 代码搜索 total=236544(inc389-search-frames-v.txt)—— 帧数帽用法
  生态极活跃。
- 本仓既有面: InboundMediaReader 根守卫(resolveInboundMediaPath)/InboundMediaOffload
  卸载纪律(逐项超时 + maxChars 截断 + 诚实跳过)/InboundAudioOffload 暂存清理 —— 全部同构复用。

## 三 行业交叉参照

- openclaw: 原生视频面(video_url/provider plugin)—— 本方抽帧面方向差异如实声明
  (通用视觉模型兼容, 无端点依赖); 预算面取齐(120s/500 字符/50MB), 帧数帽 4 为本方
  预算(openclaw 原生面无帧数概念)。
- 视觉多帧入模(帧集一次调用)为视频理解通用工程形态; Hermes/codex/deepseek harness/
  workbuddy: 无公开入站视频理解证据(如实)。
- whisperX 方向不适用(视频无音频轨抽取, v1 如实; 音轨理解挂账)。

## 四 设计与实现

- FfmpegMedia.ts: extractVideoFrames 内核 —— 探测时长 → fps = maxFrames/durationSec
  (探测失败 → 1fps 诚实缺位; 显式 fps 覆盖缝); -hide_banner -nostdin -loglevel error
  -y -i <in> -vf fps=<fps> -frames:v <N> <out>/frame-%03d.jpg; 超时缺省
  MEDIA_SEGMENT_TIMEOUT_MS(fps 全解码同量级); 非零/超时 throw; readdir 前缀过滤 +
  sort; 空 throw; fps 4 位小数舍入(确定性)。
- InboundVideoOffload.ts(新文件): 常量 MAX_COUNT=2 / FRAMES_PER_VIDEO=4 /
  TIMEOUT_MS=120_000(openclaw video 120 等价)/ MAX_CHARS=500(同口径)/
  MAX_BYTES=50MB(同口径); splitInboundVideos(单读单遍: kind 过滤 + 根守卫 +
  常规文件 + 尺寸帽, 失败诚实跳过); offloadInboundVideoDescriptions(每视频: 暂存
  mkdtemp → extractFrames → describeFrames → 逐项超时 race → 失败/超时/空描述诚实
  跳过 → finally 暂存清理); formatInboundVideoUnderstanding('[入站视频理解] 视频
  label: 描述'); videoFramePathsToDataUrls(jpeg 固定)。
- 接线: LlmReplyGenerator —— videoSplit → hasVisionConfig 门控 → 每视频一次
  visionComplete(帧集数组 + 视频 prompt + maxTokens 512, 与图片卸载同构);
  extractVideoFrames 注入缝(单测 DI); textParts 追加 videoUnderstandingText;
  系统提示登记 [入站视频理解] marker 族(帧集生成, 非完整视频直读, 抽帧可能遗漏画面,
  不得编造)。InboundMediaOffload 头注挂账更新(音频 inc-343/344 / 视频 inc-389 已兑现)。

## 五 偏离与如实声明

- 抽帧非完整视频理解(帧间动作/音轨遗漏可能)—— 系统提示如实声明; 音轨理解挂账。
- 单视频单视觉调用(帧集一次入模)—— 与 openclaw 原生视频面(整段入模)语义差异如实。
- 抽帧失败无独立告知行(v1 诚实跳过, 事实行兜底; 告知面挂账)。
- 无用户旋钮(vision 配置门控同图片面); 帧数帽 4 为本方预算(保守)。
- 既有测试零回归: 图片/音频面与系统提示既有断言不改而过(LG-6/LG-7/LG-12 等)。

## 六 测试

- tests/unit/ffmpeg-media.test.ts 追加 inc-389 describe 净 5 例: 参数逐项等价
  (fps=0.5 推导 + -frames:v + pattern + 超时帽)/ 探测失败 1fps + 显式覆盖 /
  maxFrames 非正 throw / 非零与超时 throw / 零帧 throw(含非帧文件过滤)。
- tests/unit/inbound-video-offload.test.ts 新文件净 10 例: 常量钉死(5) / split
  (kind 过滤+缺文件跳过 / 根守卫 / 封顶 2) / offload(正常+暂存清理 / 抽帧 throw+
  描述 throw+空描述跳过 / maxChars+maxCount / 超时跳过) / format(形态+空+无效) /
  dataUrl(jpeg 前缀+空项跳过)。
- tests/unit/llm-reply-generator.test.ts 追加 LG-16 净 4 例: 帧集入模+理解行+
  dataUrl 前缀 / vision 未配置跳过 / 抽帧失败诚实跳过 / 系统提示 marker 登记。
- 定向回归: 5 文件 206/206 全绿(既有组不改而过 = 零回归验证)。vue-tsc --noEmit
  0 错; eslint 改动 7 文件 0 错 0 警。
- 全量 Vitest 8284 passed, 0 failed, 36 skipped, 576 文件, 时长 603.17s。

## 七 Backlog 增量

- 本面兑现: 视频抽帧理解(openclaw video 能力方向融合; 抽帧面通用视觉模型兼容)。
- 新挂账(优先序): 视频音轨抽帧转写面(音频面复用); 抽帧失败告知行(对齐 inc-385 纪律);
  CLI 回退路径 provider 部分结果披露(可选面); 段间上下文拼接(whisperX conditioning);
  VAD 阈值每通道调优面; -c copy 无损分段选项; CLI 面分块; 段间时间戳偏移拼接。
- 既有挂账(不变): 确定性告知面; 失败 kind 进错误契约(枚举化); echoTranscript 出站
  回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面;
  视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理;
  extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由;
  fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证;
  永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二
  时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面;
  fsync 可选面。