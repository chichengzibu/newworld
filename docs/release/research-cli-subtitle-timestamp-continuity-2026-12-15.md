# inc-397 调研报告: CLI 分块结构化字幕面 —— 段间时间戳连续(SRT/VTT 偏移拼接)

日期: 2026-12-15。迭代: inc-397。范围: 本地 CLI 分块转写的结构化字幕输出面(段级 .srt/.vtt 读取 → 偏移拼接为单调时间轴文档) + 裸 {{OutputBase}} 占位符绝对化(输出文件读取纪律真实生效)。inc-394 Backlog 第 3 项(CLI 面段间时间戳连续/结构化输出面)闭环。

## 一、问题与动机

inc-393/394 的 CLI 分块转写把超限音频切段逐段转写后空格拼接纯文本, 结构化字幕输出存在三个真实缺口:

1. **段级字幕时间戳各自从 0 起算**: whisper.cpp 族 CLI 以 -osrt 输出 SRT 时, 每个分段的时间码都从 00:00:00 重新开始, 直接拼接产出非单调时间轴(播放器/后处理不可用)。
2. **字幕-only 配置死信**: 用户 CLI args 只配 -osrt 不配 -otxt 时, 读取侧只找 OutputBase.txt → 未命中回退 stdout → whisper-cli -osrt 模式 stdout 常无全文 → "cli transcription produced no text" 诚实失败, 字幕产出被丢弃。
3. **裸 {{OutputBase}} 占位符相对基名缺陷(潜在, 本轮取证发现)**: buildCliInvocation 把 {{OutputBase}} 替换为相对基名(audio-0), CLI 把输出文件写到自身 CWD(应用进程工作目录), 而读取侧在暂存目录 path.join(outputDir, ...) 找 → 输出文件面死信, 仅 stdout 回退存活。组合模板 {{OutputDir}}/{{OutputBase}} 不受影响。

目标: 段级字幕读取(.txt 优先纪律不变) + 偏移拼接内核(纯函数) + AudioCliResult.subtitles 面 + 裸占位符绝对化修复。

## 二、取证(2026-12-15, .tmp-build-logs/inc397-evidence-subtitle-continuity.json 归档)

- ggml-org/whisper.cpp 56113 星(pushed 2026-12-11): -osrt/--output-srt 一等结构化输出面(examples/cli/cli.cpp + examples/cli/README.md 代码检索 2 命中) —— 本方 nova.audio.cli.* 命令配置的目标 CLI 族直接证据。
- 代码检索 srt offset timestamp (python) 58323 命中(stl2srt / whisper-sub-MT / VEGA_SRT lib_SRT/Srt.py / subTTT): 字幕时间偏移为成熟生态纪律。
- 代码检索 merge srt files timestamps 79360 命中(ZenConverter / subsai / videocr): 字幕合并为常见后处理需求。
- 代码检索 shift subtitle timestamps 187 命中(Censorarr subtitle_assist.py / LAV Filters demuxer offset / MPC-BE changelog): 偏移移位先例跨工具收敛。
- 学术锚点: WhisperX 强制对齐方向已在 inc-387/394/395 调研锚定; 本迭代为产品层偏移拼接(不依赖对齐模型), 与学术方向互补不冲突。

## 三、行业交叉参照

whisper.cpp: 单次调用输出整文件 SRT(无分段问题); 分段转写场景(本方分块面)业界无现成时间戳连续方案 —— faster-whisper-server / whisperX 以单进程整文件或对齐层解决, CLI 分段拼接的偏移连续属本方补位。字幕工具族(subtitle-assist / Aegisub 系)偏移移位为手工/单文件操作, 无多段自动拼接先例 —— 差异化面。竞品映射: openclaw / workbuddy / Hermes / deepseek harness / codex 转写面均无结构化字幕输出(纯文本注入模型面), 本面为超越面。

## 四、设计与实现

纯函数面(AudioCliTranscription.ts 导出, 单测全覆盖):

- parseSubtitleTimecodeToSeconds: HH:MM:SS,mmm / HH:MM:SS.mmm / MM:SS,mmm / MM:SS.mmm(whisper.cpp 与 WebVTT 常见形态); 分/秒 >59 或形态非法 → null(诚实不猜)。
- secondsToSubtitleTimecode: 秒 → HH:MM:SS + 分隔符(srt=',' vtt='.') + 毫秒取整; 负/NaN 钳 0。
- shiftSubtitleContent(内核 shiftSubtitleInternal): 时间码行逐码 +offset 重序列化; **全有或全无纪律** —— 行内任一可匹配时间码解析失败 → 整行原样透传(半行偏移产出畸形时间轴比不动更坏); SRT cue 序号(时间码行前紧邻纯整数行)从 renumberFrom 连续重编; VTT 不重编(无序号纪律, 如实)。
- subtitleContentToPlainText: 去时间码行 / SRT cue 序号行 / WEBVTT 头行 / 空行, 余行 trim 空格连接; NOTE 块等其余行原样保留(不猜测语义)。
- stitchSubtitleSegments: 首段格式为基准(混合格式如实声明: 时间码按基准分隔符重序列化, 非时间码行原样); 各段 WEBVTT 头行一律剥离, 目标 vtt 时文档顶部单一头; SRT cue 跨段连续重编; 块间空行。

runChunkedCli 接线:

- 段起始偏移: VAD 分段 = 实际切片切点(bounds 逐段记录); 固定分段 muxer = 名义 i*segmentSeconds(muxer 粒度诚实声明); 发现不齐时名义值兜底。
- 段级输出读取: .txt 优先不变(零回归); 未命中时尝试 .srt → .vtt(whisper.cpp -osrt 族); 字幕命中 → content = 纯文本提取(时间轴不入模型面, 防 prompt 膨胀), 原文入 subtitleParts。
- 成功返回: subtitleParts 非空 → stitchSubtitleSegments 拼接 → AudioCliResult.subtitles(仅存在时携带; 失败面不携带, 如实声明)。

裸 {{OutputBase}} 绝对化(buildCliInvocation): 参数**恰为** '{{OutputBase}}' → path.join(outputDir, outputBase) 绝对暂存路径; 组合模板({{OutputDir}}/{{OutputBase}} 等)保持基名替换既有语义零回归。修复后裸模板用户的 .txt 与 .srt/.vtt 输出文件读取纪律(inc-344 文档意图)真实生效, 不再依赖 stdout 回退。

## 五、偏离如实声明

- 固定分段名义偏移(i*segmentSeconds)与 muxer 实际切点存在帧粒度微差 —— VAD 分段为精确值, 固定分段为名义值, 文档级使用(字幕浏览)足够, 帧级精度需求挂账。
- subtitles 面本轮止于 AudioCliResult 返回: LlmReplyGenerator 消费接线(如字幕落盘为产物/时间轴注入模型面)未做 —— content 纯文本驱动模型链路不变, 字幕产物化是独立 UX 决策, 挂账 Backlog。
- 混合格式段拼接以首段格式为基准重序列化时间码, 非逐段保格式。
- 裸 {{OutputBase}} 绝对化为**有意行为变化**(既有单测钉死值同步更新一处并声明): 组合模板与未知 token 行为逐项不变; 变化收益为输出文件面从死信到真实生效。
- VTT cue id 不重编(可选序号语义各异), SRT 重编。

## 六、测试(净 9 例; 定向 3 文件 132 passed; 全量 8396 passed; vue-tsc + eslint 门禁过)

- 纯函数 5: 时间码解析(6 合法形态 + 4 非法) / 秒序列化(格式 + 钳 0) / shift(偏移 + cue 重编 + 全有或全无透传) / 纯文本提取(srt/vtt) / stitch(跨段连续编号 + 单调轴 + VTT 头去重 + 混合格式基准 + 空入)。
- 集成 4: 固定分段 .srt → content 纯文本 + subtitles 名义偏移(0/1200) / VAD 分段 .srt → subtitles 实际切点偏移(00:18:25 非名义 00:20:00) / .txt 优先纪律(并存 → txt 胜出, subtitles 缺位) / 纯 stdout 段(subtitles 缺位, inc-393 零回归)。
- 更新 1: buildCliInvocation 裸 {{OutputBase}} 期望值(绝对化, inc-397 有意行为变化)。

## 七、Backlog 增量

1. subtitles 产物化消费接线(设置页开关: 字幕落盘路径 / 模型面时间轴注入形态) —— 新候选。
2. 固定分段名义偏移 → 实测偏移(ffprobe 逐段探测实际时长累计) —— 精度挂账。
3. VTT cue id 重编策略(可选) —— 低优先。
4. CLI 面段间上下文条件化增强(inc-393 既有挂账) / anthropic-zhipu 转写面(已降级) —— 继续挂账。
