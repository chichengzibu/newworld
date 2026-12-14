# 调研报告: CLI 面分块转写面 —— 超限音频分段 + 逐段 CLI + 段间上下文条件化(inc-393)

## 一 问题与动机

CLI 面回退执行器(inc-344/345)对超时长上限音频(20min, openclaw MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS 等价)当前为诚实拒绝不转写 —— provider 面 inc-386 已兑现分块转写, 但 CLI 面(whisper 族本地 CLI 回退)仍单次面, 超限音频一律拒绝, 仅配置本地 CLI 的用户长音频转写能力缺位。行业痛点明确: zeroclaw#11764 记录 openclaw CLI 面超限静默截断(数据丢失); 本方 inc-345 已升级为诚实拒绝, 本迭代补齐最后一环 —— 拒绝 → 分块转写, 两个转写面( provider / CLI)分块能力对齐。

## 二 取证

(2026-12-15, GitHub 代码检索 + 学术检索 + 生产先例归档; 抓取 inc393-fetch.cjs/inc393-fetch2.cjs, 3 次重试 + 4s 退避)

- GitHub 代码搜索 segment_time whisper(inc393-evidence-search-segment-time-whisper.json, total_count 7200): ffmpeg segment muxer + whisper 分段配方生态高度收敛(konnta0/konnnyaku whisper.rs, Aadi1659/liveclip.py, YouTube QA ingest, ErdemOzbaykus transcribe.js 等)。
- GitHub 代码搜索 voice activity detection chunk transcribe(inc393-evidence-search-vad-chunk.json, total_count 109): VAD 分块先例(ufal/whisper_streaming, moonshine-ai/moonshine, ufal GigaAM, QwenLM/Qwen3-ASR-Toolkit, OHF-Voice/wyoming, whisper-ctranslate2)。
- collasanta/portal-do-mago cli/transcribe.mjs(inc393-evidence-portal-transcribe.mjs 3353B, CLI 面最近邻先例): ffmpeg -f segment -segment_time 300 分段 + readdir+sort 段发现 + 逐段转写循环 + 时间戳偏移连续(i*PIECE_S)+ 重试退避 —— 印证本方设计形态(segment muxer + readdir 发现 + 循环)。
- 学术锚点(inc393-evidence-arxiv-vad-longform.xml 11369B): WhisperX Time-Accurate Speech Transcription of Long-Form Audio(长音频分块转写经典参照)+ 4 篇 Bengali 长音频 / context-aware windowing 论文。
- 先例证据复用: inc-392(whisper.cpp initial_prompt/carry_initial_prompt whisper.h L527-534 + haystack prompt 语义 + arxiv contextual biasing)、inc-385/386(ffmpeg segment muxer 纪律)、inc-387(VAD 分段)、inc-388(部分结果披露)。
- openclaw: CLI 面无分块(超限截断/节点面跳过); Hermes/codex/deepseek harness/workbuddy: 无 CLI 分块转写公开证据(如实声明)。

## 三 行业交叉参照

- portal-do-mago: 固定 300s 段(per-call 大小帽)vs 本方 segmentSeconds 帽推导(=maxDurationSeconds, per-call 时长帽)—— 约束形态不同(大小 vs 时长), 均由 per-call 约束推导段长; portal 时间戳偏移连续 vs 本方纯文本 join(CLI -otxt 无时间戳, 文本 join 为正确形态)。
- whisper.cpp: 原生内部 30s 窗口解码 + carry_initial_prompt vs 本方产品层分块 —— whisper.cpp 内部窗口为模型层长音频方案, 本方产品层分块解产品帽与 CLI 兼容面(不限 whisper.cpp); 互补不冲突。
- 学术(WhisperX 等): VAD + 强制对齐为长音频主流, 需模型/对齐层改动; 本方为 CLI 调用层零依赖形态, VAD 分段(inc-387)provider 面已备, CLI 面 VAD 后续迭代。
- openclaw/Hermes/codex/deepseek harness/workbuddy: 均无 CLI 分块转写 —— 方向空白面, 本方兑现构成差异化优势。

## 四 设计与实现

- buildSegmentArgs 纯函数(导出): FfmpegMedia.segmentAudioForProvider 参数级交叉等价(inc-345 buildNormalizeArgs 先例 —— CLI 模块不直接 import FfmpegMedia, spawn 复用 CliSpawnImpl 缝); wav → pcm_s16le, mp3 → libmp3lame 64k; -f segment -segment_time N, pattern segment-%03d.<ext>。
- CLI_CHUNK_MAX_SEGMENTS = 30(PROVIDER_SEGMENT_MAX_CHUNKS 对等, 本地常量免 FfmpegMedia 导入)。
- AudioCliStaging.contextPrompt + buildCliInvocation {{ContextPrompt}} 占位符(inc-350 成对丢弃纪律对等: 缺省 → 整参数连同前导 flag 丢弃)。
- AudioCliResult.partialContent(inc-388 部分披露对等)+ fail 闭包 partial 支持。

- runChunkedCli 内核: 超限 → segmentSeconds=maxDurationSeconds → 段数帽检查(ffmpeg 前)→ ffmpeg 分段(spawnImpl)→ readdir+sort 段发现 → 逐段 buildCliInvocation(i 大于 0 → {{ContextPrompt}}=buildChunkedContextPrompt(texts), inc-392 复用)→ spawn → 输出文件优先/stdout 回退 → 空格拼接; ENOENT doctor 对等(inc-346); 空文本段贡献 ''(中段静音正常); 全空 → 拒绝。
- transcribeWithCli 分块分支: 超限 + chunkedUpload → runChunkedCli; 缺省 chunkedUpload 关 → 诚实拒绝(inc-345 行为零回归)。
- LlmReplyGenerator 接线: CLI 面 chunkedUpload=args.chunkEnabled 透传(inc-386 分块旋钮对等, 缺省启用)+ CLI 部分披露挂错误。

## 五 偏离与如实声明

- segmentSeconds=maxDurationSeconds(帽推导)vs portal 固定 300s: 约束形态不同(时长帽 vs 大小帽), 各自由自身约束推导; 如实声明。
- v1 无 CLI 面 VAD 分段(provider 面 inc-387 已备, CLI 面 VAD 后续迭代); v1 固定时长分段。
- chunkedUpload 复用 providerChunkedUpload 旋钮(语义扩展: provider 上传分块 → 分块启用); 专用 CLI 旋钮后续。
- 无时间戳: CLI -otxt 纯文本, join 无全局时间戳(portal 有时间戳偏移因其输出结构化); 文本用例不受影响。
- 既有测试零回归: chunkedUpload 缺省关, 超限拒绝行为不变(inc-345 测试不改而过)。

## 六 测试

- 净增 9 例: buildSegmentArgs 2(wav/mp3 配方)+ {{ContextPrompt}} 成对丢弃 2(配置替换/缺省丢弃)+ 分块循环 5(超限拼接成功、段间条件化 carryover、中段失败 partialContent 披露、段数超帽 ffmpeg 前拒绝、全段空拒绝)。
- 定向: tests/unit/audio-cli-transcription.test.ts 43 passed。
- 全量: 576 文件 8342 passed, 耗时 606.41s(vue-tsc 门禁通过)。

## 七 Backlog 增量

- 兑现: CLI 面分块(inc-392 独立挂账)—— 本迭代分块转写面, provider / CLI 两转写面分块能力对齐。
- 新挂账: CLI 面 VAD 分段(inc-387 provider 面 VAD 复用); CLI 分块专用旋钮(与 providerChunkedUpload 解耦); CLI 面段间时间戳连续(结构化输出面)。
- 既有挂账不变(prompt 条件化旋钮面、anthropic/zhipu 转写面等)。