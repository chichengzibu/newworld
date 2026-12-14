# 调研报告: 视频音轨抽取健壮性面 —— hasAudio 前置探测守卫 + 抽取失败告知行(inc-391)

## 一 问题与动机

inc-390 兑现视频音轨转写双通道后, 失败面为 v1 诚实跳过: 无音轨视频(纯画面/静音)与真实抽取失败(ffmpeg 缺位/文件损坏/超时)同语义静默跳过 —— (1) 无音轨不是错误(Nomi 纪律 hasAudio:false → 跳过转写非错误), 却与真失败同语义; (2) 抽取失败静默消失, 违反 inc-385 失败披露纪律(失败不静默消失, 成为有界模型可见提示)。本面兑现 inc-390 挂账优先序前两项(抽取失败告知行 + hasAudio 探测前置守卫), 闭环视频音轨面失败面。
## 二 取证

(2026-12-15, ffprobe 官方文档活体 + 本机活体验证 + GitHub 代码检索 + 先例归档;
调研笔记 .tmp-build-logs/inc391-research-notes.md, 抓取 inc391-fetch.cjs/inc391-fetch2.cjs
3 次重试 + 4s 退避全成功; 活体验证 inc391-live-probe.cjs)

- FFmpeg 官方 ffprobe 手册(FFmpeg master doc/ffprobe.texi 22204B 活体,
  inc391-evidence-ffprobe-texi.txt): L104-112 -select_streams stream_specifier
  "Select only the streams specified by stream_specifier", 官方例
  ffprobe -show_streams -select_streams a INPUT —— 音频流专属判定为官方推荐形态;
  -select_streams 仅影响流相关选项(show_streams/show_packets 等)。
- 本机活体验证(inc391-evidence-live-ffprobe-audio-probe.txt, 本机 ffmpeg/ffprobe 实跑):
  无音轨视频(lavfi testsrc 1s 纯画面) → ffprobe -v error -select_streams a
  -show_entries stream=index,codec_type -of csv=p=0 → exit=0 stdout 空;
  有音轨视频(+sine 440Hz aac) → exit=0 stdout "1,audio";
  不存在文件 → exit=1 stderr No such file or directory。
  判据钉死: 非空 stdout → true; 空 stdout 且零退出 → false; 非零/超时/异常 → undefined。
- GitHub 代码搜索 "-select_streams" language:typescript → total_count 9120
  (inc391-evidence-search-select-streams-ts.json): TS 生态音轨探测主流形态。重点先例:
  EvgenRublev/Minimax_Studio src/lib/video-probe.ts L43
  (inc391-evidence-minimax-video-probe.ts 3422B)
  ['-v','error','-select_streams','a','-show_entries','stream=index','-of','json',file]
  —— 与本方配方同构(本方取 csv=p=0 与 probeMediaDurationMs 同源, 免 json 解析依赖);
  modstart-lib/aigcpanel src/lib/ffprobe.ts
  (inc391-evidence-aigcpanel-ffprobe.ts 3464B): -select_streams 分别探测音频/视频信息。
- GitHub 代码搜索 "hasAudio" "ffprobe" → total_count 19392
  (inc391-evidence-search-hasaudio-ffprobe.json 47793B); repo:aqm857886159/Nomi
  probeMediaMetadata → total_count 50 (inc391-evidence-search-nomi-probe.json 47898B),
  首命中 electron/export/mediaProbe.ts。
- Nomi mediaProbe.ts(25367B 归档 inc391-evidence-nomi-mediaProbe.ts, 与 inc-390 同
  commit 2d534b6 取齐): L443-466 streams.find(codec_type === audio) →
  hasAudio = audioStream !== undefined; extractAudioTrack.ts L114-118
  !meta.hasAudio → 返回 {url 空串, hasAudio: false} —— "无音轨不是错误, 广告片常是
  纯画面或只有背景音乐, 让拆解继续跑(对白列留空), 而不是把整条链炸掉"。
- openclaw media understanding runner(inc324-openclaw-media-understanding-runner.ts
  归档复核): 无音轨探测先例 —— 视频走原生视频模型方向(video_url/provider plugin);
  本方 ffmpeg 预处理 + ASR 栈复用互补(方向差异如实声明)。
## 三 行业交叉参照

- Nomi: hasAudio 探测前置守卫直接先例 —— 但其探测失败 MediaProbeError throw 断链;
  本方三态(true/false/undefined)探测失败诚实缺位继续抽取(探测失败不等于无音轨),
  诚实缺位纪律更强(差异如实声明)。
- Minimax_Studio/aigcpanel: -select_streams a 为社区主流探测形态; 本方配方与
  probeMediaDurationMs 同源(csv=p=0 + MEDIA_FFPROBE_TIMEOUT_MS 10s 帽)。
- openclaw: 无音轨抽取/探测面(原生视频模型方向)—— 本方守卫与失败披露为
  openclaw 之外的增量价值(如实声明)。
- Hermes/codex/deepseek harness/workbuddy: 无公开入站视频音轨探测证据(如实)。

## 四 设计与实现

- FfmpegMedia.ts: probeHasAudioStream 内核 ——
  ffprobe -v error -select_streams a -show_entries stream=index,codec_type
  -of csv=p=0 <file>; 三态判据(见取证); 超时缺省 MEDIA_FFPROBE_TIMEOUT_MS;
  失败 warn + undefined(探测失败不阻断抽取, 调用方照旧走抽取)。
- InboundVideoOffload.ts: extractVideoAudioCandidates 追加两缝 ——
  probeHasAudio 守卫缝(false → 跳过且非错误不披露; true/undefined/缝缺省 → 照抽
  零回归; 缝调用 withOffloadTimeout 包裹 + catch → undefined 兜底, 守卫自身挂死/
  抛错不阻断主流程) + onFailure 披露缝(抽取失败/超时逐项回调一次 {label, error};
  无音轨已被守卫跳过不达此处; 空字节跳过非失败不回调); label 归一前置复用。
- InboundAudioOffload.ts: InboundAudioFailure.stage 面(缺省 transcription →
  转写失败文案; extraction → 音轨抽取失败文案) + formatInboundAudioFailureNotice
  stage 归一(仅认 extraction, 垃圾值视同缺省) + 去重键含 stage(跨阶段同因失败
  不误并) + 阶段选词渲染; 去重/溢出折叠/截断纪律全复用不变。
- 接线: LlmReplyGenerator —— probeHasAudio 缺省 probeHasAudioStreamKernel +
  opts 注入缝(单测 DI) + onFailure 融合(audioFailures.push itemNoun=video +
  stage=extraction → 既有告知行重算面) + 系统提示 [入站语音失败提示] marker
  语义扩展(含音轨抽取失败阶段)。

## 五 偏离与如实声明

- 探测失败不阻断抽取(Nomi 为 throw 断链)—— 探测失败不等于无音轨, 抽取内核自带
  失败披露; 差异如实声明。
- stage 面为窄版 kind 契约(transcription/extraction 二态); 全量 kind 枚举化继续
  挂账(与既有挂账 失败 kind 进错误契约 同源)。
- 抽取超时告知文案沿用 withOffloadTimeout 既有 入站视频理解超时 文案
  (视频管线通用文案, 零回归优先)。
- 无音轨视频不产生任何告知行(非错误纪律); 溢出汇总行保留语音字样(inc-385
  零回归纪律不变)。
- 既有测试零回归: LG-17 既有断言不改而过 —— 抽取失败用例行为收敛(静默跳过 →
  跳过 + 披露告知), 其断言只钉 无转写行 与 未调用转写, 不改而过; 双缝缺省零回归
  专项钉死。
## 六 测试

- tests/unit/ffmpeg-media.test.ts 追加 inc-391 describe 净 6 例: 有音轨 true /
  无音轨 false(空 stdout + 零退出)/ 非零退出 undefined / 超时 undefined /
  runner reject(ENOENT) undefined / 参数逐项钉死(-select_streams a +
  csv=p=0 + ffprobe 10s 帽)。
- tests/unit/inbound-video-offload.test.ts 追加净 7 例: probe false 跳过且无披露 /
  probe true 照抽 / probe undefined 照抽 / probe throw 兜底照抽 / probe 挂死超时
  兜底照抽 / 抽取失败 onFailure 回调一次 / 双缝缺省零回归。
- tests/unit/inbound-audio-offload.test.ts 追加净 5 例: stage=extraction + video
  选词 / extraction 缺省语音选词 / 缺省转写失败文案不变 / 去重键含 stage 跨阶段
  分立(×2 聚合) / stage 垃圾值视同缺省。
- tests/unit/llm-reply-generator.test.ts 追加 LG-18 净 3 例: probe false 无音轨
  跳过且无披露(非错误)/ 抽取失败 → 音轨抽取失败告知行(stage 选词)/
  probe true 照抽转写成功。
- 定向回归: 4 文件 179/179 全绿首轮通过(既有组不改而过 = 零回归验证)。
  vue-tsc --noEmit 0 错; eslint 改动 8 文件 0 错 0 警。
- 全量 Vitest 8321 passed, 0 failed, 36 skipped, 576 文件, 时长
  604.30s。
## 七 Backlog 增量

- 本面兑现: hasAudio 探测前置守卫(Nomi 纪律) + 抽取失败告知行(inc-385 纪律对齐)
  —— inc-390 挂账优先序前两项兑现, 视频音轨面失败面闭环。
- 新挂账(优先序): stage 并入全量 kind 枚举契约; 探测结果缓存面(同文件重复探测);
  CLI 回退路径 provider 部分结果披露(可选面); 段间上下文拼接(whisperX
  conditioning); VAD 阈值每通道调优面; -c copy 无损分段选项; CLI 面分块;
  段间时间戳偏移拼接。
- 既有挂账(不变): 确定性告知面; 失败 kind 进错误契约(枚举化); echoTranscript 出站
  回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面;
  视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理;
  extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由;
  fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证;
  永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二
  时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面;
  fsync 可选面。
