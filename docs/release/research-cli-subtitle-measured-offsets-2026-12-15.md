# inc-399 调研报告: 固定分段字幕实测段长偏移 —— ffprobe 逐段探测累积替代名义 i*segmentSeconds

日期: 2026-12-15。迭代: inc-399。范围: 本地 CLI 分块转写固定分段面的字幕时间轴精度升级(名义偏移 → 实测段长累积偏移, 全有或全无回退纪律)。inc-398 Backlog 第 2 项(固定分段名义→实测偏移)闭环。

## 一、问题与动机

inc-397 的分块字幕拼接在 VAD 面已用实际切片切点作偏移, 但固定分段面(segmentMode 缺省/'time')仍用名义 i*segmentSeconds:

1. **muxer/编码器帧粒度偏差**: buildSegmentArgs 以 -f segment -segment_time 重编码切段, 实际段长受编码器帧粒度与 muxer 行为影响偏离名义值(mp3 帧 ~26ms 起, 尾段长度尤甚); 名义偏移的误差随段序号线性累积 —— 第 30 段最坏可偏差秒级。
2. **VAD/固定两面时间轴精度不一致**: 同一产品两条分段路径, 一条精确一条名义, 用户可感知的质量悬崖。
3. **取证确认问题公认**: whisper 分块转写时间戳漂移为社区反复记录的问题(见二), 业界主流解法即 ffprobe 实测时长再累积对齐。

目标: 固定分段面字幕偏移升级为 ffprobe 逐段实测段长 → 累积偏移; 探测失败全有或全无回退名义(诚实声明)。

## 二、取证(2026-12-15, .tmp-build-logs/inc399-evidence-measured-offsets.json 归档)

- 代码检索 show_entries format=duration segment offset 15559 命中: ffprobe format=duration 实测时长为业界主流做法(代表: cliptate/pycut utils.py / ynbh/tsr whisper.py / Shaan-alpha/AI-Reel-Factory assembly.py / anboia/onetake mix.ts)。
- 代码检索 whisper chunk transcription timestamp offset drift 118 命中: 分块转写时间戳漂移为公认问题(franckferman/whispr RESEARCH_WHISPER.md / DCT-Berinyuy/sabicut bench 文档 / SECourses_Video_Captioner_Pro WHISPER.md)。
- 代码检索 ffprobe duration cumulative segment subtitle align 1290 命中: 累积偏移 + 字幕对齐真实实践(SysAdminDoc/OpenCut opencut/core/captions.py / aws-samples amazon-transcribe-live-meeting-assistant ux_recorder_render.py / yatharthkatyayan/content-intelligence-platform media-worker)。

## 三、行业交叉参照

whisper.cpp 单次调用无分段问题(整文件时间轴天然连续); faster-whisper-server / WhisperX 以单进程或对齐层解决, 均无"分段 CLI + 实测偏移修正"产品面。竞品映射: openclaw / workbuddy / Hermes / deepseek harness / codex 转写面均为纯文本注入且无分段字幕产物(inc-397/398 取证), 本面精度为超越面之上的精度层。视频剪辑族(pycut / OpenCut)的 captions 管线以 ffprobe 实测为对齐基础 —— 本方将同一纪律引入入站语音字幕面, 属跨域融合。

## 四、设计与实现

纯函数面(AudioCliTranscription.ts 导出, 单测全覆盖):

- computeCumulativeSegmentOffsets(durations): 段长序列 → 各段起始累积偏移(offsets[0] 恒 0, 长度恒等于输入); **全有或全无纪律** —— 任一段 undefined/NaN/负值 → null(调用方回退名义; 混合实测/名义会产生时间轴跳变, 比统一名义更坏); 空数组 → null; 零秒段如实接受(muxer 行为诚实记录)。
- probeSegmentDurationSeconds(spawnImpl, filePath): ffprobe -v error -show_entries format=duration -of csv=p=0(inc-345 defaultProbeDurationMs 参数逐项等价); 返回秒(非毫秒, 时间码重序列化需小数精度); 超时/spawn 失败/非零/NaN/负值 → undefined(诚实缺位); 经注入缝 spawnImpl, 测试全替身可控。

接线(runChunkedCli):

- 段枚举后、转写循环前: 仅当 segStarts 缺位(固定分段面; VAD 面已有实际切点不参与)逐段探测 → computeCumulativeSegmentOffsets → 非 null 填充 segStarts; 顺序探测上限 CLI_CHUNK_MAX_SEGMENTS=30 与既有循环同纪律。
- 偏移消费处(inc-397 既有行)语义更新: VAD = 实际切点 / 固定分段 = 实测累积 / 双缺位 = 名义回退(如实声明)。
- 探测时机取舍: 固定分段面无条件探测(stdout-only 路径亦探测) —— 换接线简单性, 本地文件探测毫秒级, 如实声明; 惰性探测(有字幕才探测)挂账。

测试替身纪律: makeChunkedSpawn / makeVadSpawn / makeSubtitleSpawn 三替身均显式路由 ffprobe(失败探测或按 cfg.segDurations 序列供数), 不入 cliCalls —— 转写调用索引映射零污染, 既有断言全部不动(零回归)。

## 五、偏离如实声明

1. **探测无条件执行(固定分段面)**: stdout-only 路径亦付出 N 次本地 ffprobe 探测(毫秒级); 惰性探测(检出字幕产物才探测)可省此开销但增加接线复杂度, 挂账。
2. **mp3 实测精度上限**: ffprobe format=duration 对 mp3 为帧粒度估算, 仍优于名义 muxer 累积误差但非采样级精确; 如实声明, wav 面不受影响。
3. **全有或全无回退**: 任一段探测失败整批回退名义 —— 与"逐段独立回退"相比牺牲部分精度换时间轴一致性(混合偏移会产生跳变), 决策如实声明。
4. **探测失败无用户可见告知**: 回退名义为静默行为, 与 inc-398 落盘失败同纪律(增强面故障不打扰主链路); 可见性挂账。

## 六、测试

- 新增纯函数测试 6 例(computeCumulativeSegmentOffsets 累积和/单段/零秒/NaN/负值/空数组; probeSegmentDurationSeconds 正常+零秒/NaN/负值/非零退出/spawn 失败/超时/异常七形态)。
- 新增集成测试 2 例(固定分段实测 10.5s → 00:00:10,500 替代名义 00:20:00; 任一段失败 → 全有或全无名义回退)。
- 既有测试零断言改动: makeChunkedSpawn / makeVadSpawn 替身增 ffprobe 显式路由(失败探测 → 名义回退), 4 例既有失败为替身索引污染所致的中间态, 路由后全部恢复通过。
- 定向四文件联跑: 171 passed / 0 failed; typecheck(vue-tsc) 通过; eslint 改动 2 文件 0 错误。
- 全量套件: 8423 passed / 0 failed / 36 skipped(578 文件, 612.91s; 8415 + 8 净增精确吻合)。
- flaky 如实记录: 首跑出现 1 例失败(mcp-lifecycle 集成面 McpResourceUpdatedEvent 时序测试, 与本轮改动域无关), 单跑 5/5 通过 + 全量重跑 8423/0 全绿确认为并行负载时序 flake, 非回归; 挂账 flaky 治理(该测试挂计时断言, 后续迭代加固)。

## 七、Backlog 增量

1. 字幕产物 UX: settings 页产物目录可视/清理策略(inc-398 挂账推进)。
2. 探测惰性化: 固定分段面检出字幕产物再探测(stdout-only 省开销)。
3. VTT cue id 跨段重编(当前 SRT 重编, VTT 无序号纪律如实)。
4. 电话语音 VAD 预设(需 ffmpeg bandpass 300-3400Hz)。
5. CLI 段间上下文条件化增强(前段尾文本喂后段 prompt 的质量评估)。
6. anthropic/zhipu 转写 provider(降级优先级)。
