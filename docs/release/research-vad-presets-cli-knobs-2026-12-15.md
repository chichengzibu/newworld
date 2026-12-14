# inc-396 调研报告: VAD 灵敏度预设档 + CLI 专用 VAD 旋钮(共享设置解耦)

日期: 2026-12-15。迭代: inc-396。范围: 音频转写 VAD 参数预设档(vadPreset clean/noisy)与 CLI 专用 VAD 旋钮(cli.vadSegmentMode / cli.vadNoiseDb / cli.vadMinSilenceSeconds, inc-394 Backlog 第 1 项闭环)。

## 一、问题与动机

inc-395 把噪声容差(-35dB)与最小静音时长(0.3s)暴露为用户可配, 但两个遗留问题:

1. **参数心智负担**: 普通用户面对 dB 负值区间(-90..-5)与秒数区间无法直觉选参 —— 业界成熟做法是具名预设档(WhisperJAV Sensitivity presets / whisperX vad_onset/vad_offset 预设思想), 一键套用语义化场景档, 高级用户仍可显式微调。
2. **CLI 面与共享设置耦合**(inc-394 Backlog 第 1 项): CLI 转写直接复用 providerSegmentMode / providerVadNoiseDb / providerVadMinSilenceSeconds 三旋钮, 用户无法"provider 面用 VAD、CLI 面用固定时长"或给 CLI 单独调灵敏度 —— 本地 whisper CLI 与云端转写 API 的声学特性与分段行为诉求分化, 解耦面是集大成者定位的必然要求。

目标: 预设档(逐参数优先级: 显式旋钮 > 预设 > 默认常量)+ CLI 专用三旋钮(未设跟随共享有效值, 零回归)。

## 二、取证(2026-12-15, .tmp-build-logs/inc396-evidence-vad-presets-cli.json 归档)

GitHub 仓库星数与活跃度(REST API 带令牌直查):

- m-bain/whisperX 26815 星(pushed 2026-11-21)。
- snakers4/silero-vad 10901 星(pushed 2026-11-26)。
- SYSTRAN/faster-whisper 27510 星(pushed 2026-11-25)。
- k2-fsa/sherpa-onnx 16620 星(pushed 2026-12-14, VAD 参数可配, 活跃维护)。
- garrytan/gbrain 34349 星(pushed 2026-12-14; inc-386 分块转写生产先例同源)。
- meizhong986/WhisperJAV 2571 星(pushed 2026-12-14; 本轮主先例)。

GitHub 代码检索(API 带令牌):

- vad_preset 346 命中: gbrain pipeline.mjs, fmus-webrtc-py processing.py, WhisperJAV presets.py / resolver_v3.py —— 具名预设词族在语音生态收敛。
- noise_profile vad language:python 552 命中: fmus-vox microphone.py, OpenMAIC-research wake_word_asr_v4.py, zulong audio_preprocessor.py 等 —— 噪声画像驱动 VAD 参数为学术/工程共同方向。

主先例源码实读(WhisperJAV whisperjav/config/schemas/presets.py, api contents 端点):

- Sensitivity.BALANCED / CONSERVATIVE / AGGRESSIVE 三档具名预设 → 完整 TranscriberOptions + SileroVADOptions 参数集映射; 逐版本 retune 注释留痕; 组件文件为运行时真源的解析层级文档化。验证"具名档位于显式旋钮与默认常量之间"的本方设计层级。

复用: inc-395 取证(whisperX vad_parameters / silero threshold / faster-whisper vad_parameters / min_silence_duration_ms 28928 命中)与 inc-387 silencedetect 官方文档。

## 三、行业交叉参照

- WhisperJAV: 具名灵敏度三档(BALANCED/CONSERVATIVE/AGGRESSIVE), 解码器侧参数(logprob/no_speech 阈值) —— 预设系统一等公民。
- whisperX: vad_onset / vad_offset / vad_min_distance + vad_parameters(min_silence_duration_ms 缺省 1000ms) —— 无具名档但参数全可配。
- silero-vad / faster-whisper: threshold + min_silence_duration_ms 可配 —— 同上。
- sherpa-onnx: VAD 参数可配, 无预设档。

对照结论: 业界"参数可配"已收敛(inc-395 已证), "具名场景预设档"以 WhisperJAV 为成熟先例但属少数 —— 本方 clean/noisy 两档直面 inc-395 问题陈述的声学场景分化(录音棚 vs 街景), 为差异化优势。差异如实声明: WhisperJAV 预设面向解码器灵敏度(logprob 族), 本方预设面向静音判定(silencedetect noise dB + min silence 秒), 参数族因引擎而异, 语义同构(按声学环境一键套档)。

竞品映射: openclaw / workbuddy / Hermes / deepseek harness / codex 转写面均无 VAD 预设档, 亦无 CLI 专用 VAD 旋钮公开证据(inc-387..395 检索面延续) —— 双超越面。

## 四、设计与实现

设置面(electron/llm/audioSettings.ts): KEY_VAD_PRESET = nova.audio.vadPreset; vadPresetOrUndefined 诚实归一('clean'/'noisy' 透传, 其余 → 无预设); VAD_PRESETS = { clean: { noiseDb: -50, minSilenceSeconds: 0.3 }, noisy: { noiseDb: -25, minSilenceSeconds: 0.5 } }; resolveVadParams 纯函数单点解析 —— 逐参数独立: 显式 vadNoiseDb ?? 预设 noiseDb, 显式 vadMinSilenceSeconds ?? 预设 minSilenceSeconds, 双未设 → undefined(下游跟随 PROVIDER_VAD_* 默认常量, inc-387/395 纪律不变)。get/set 往返: 预设未设 = 空串标记(与既有旋钮同约定)。

预设数值依据(本方定义, 无业界标准, 如实声明): clean(安静/录音棚) —— 底噪极低, 默认 -35dB 会把低音量语音误判静音(inc-395 问题陈述原文), 收紧到 -50dB 仅近数字静音算静音; 干净素材静音边界干脆, 最小静音保持 0.3s。noisy(街景/办公) —— 底噪高于 -35dB 时默认阈值几乎探不到静音 → 回退固定切分, 放宽到 -25dB 使噪声级片段计为静音; 瞬态噪声易碎片化, 最小静音加长到 0.5s(whisperX 缺省 1000ms 同"更长更稳"方向)。两档均落在 inc-395 校验区间([-90,-5] / (0,10])内。

CLI 专用面(electron/llm/audioCliSettings.ts): KEY_CLI_VAD_SEGMENT_MODE / KEY_CLI_VAD_NOISE_DB / KEY_CLI_VAD_MIN_SILENCE_SECONDS(nova.audio.cli.* 族, 与 cli.language / cli.prompt 同键族同读取归一纪律); AudioCliEntry 增 vadSegmentMode?('vad'|'time') / vadNoiseDb? / vadMinSilenceSeconds? 三可选字段; vadSegmentModeOrUndefined('auto'/非法 → undefined 跟随共享) + cliVadNoiseDbOrUndefined([-90,-5]) + cliVadMinSilenceOrUndefined((0,10]) 诚实归一, 区间字面量与 audioSettings 同源(跨进程共享模块不划算, inc-395 同款声明)。

接线(electron/channel/LlmReplyGenerator.ts): createTranscribeFn 头部 const vad = resolveVadParams(args.audio) 单点解析; provider 面 transcribeAudio vadNoiseDb/vadMinSilenceSeconds 改收 vad.noiseDb/vad.minSilenceSeconds(无预设时逐字节等价, 零回归); CLI 面 segmentMode: audioCli.vadSegmentMode ?? args.audio.providerSegmentMode(inc-394 复用形态保持为缺省), vadNoiseDb: audioCli.vadNoiseDb ?? vad.noiseDb, vadMinSilenceSeconds: audioCli.vadMinSilenceSeconds ?? vad.minSilenceSeconds —— CLI 专用 > 共享有效值(显式 > 预设 > 默认)三级链完整。

UI 面: useAudioSettings 增 audioVadPreset ref(load 归一 / save 写入); useAudioCliSettings 增 cliVadSegmentMode('auto'|'vad'|'time') / cliVadNoiseDb / cliVadMinSilenceSeconds 三 ref(同区间归一, save: auto → 空串, 空旋钮 → 0 默认标记)。Settings.vue: 模型页 VAD 参数行后加预设档 el-select(默认/clean/noisy)+ 优先级说明行; CLI 块语言/提示词行后加 CLI 专用行(分段模式 el-select 三档 + 双 el-input-number 同区间)+ 解耦说明行。zh-CN / en-US 各增 audioVadPreset 族五键 + cliVad 族五键。

## 五、偏离如实声明

预设档数值(-50/0.3 与 -25/0.5)为本方定义的诚实取值, 无业界标准可抄; 语义方向有据(inc-395 问题陈述 + whisperX min_silence 缺省量级 + 噪声画像检索 552 命中方向)。

WhisperJAV 预设面向解码器 logprob 族参数, 本方预设面向 silencedetect 静音判定族 —— 语义同构不同参数族, 不冒充同构实现。

CLI 区间归一函数与 audioSettings 重复定义(同 inc-395 先例), 成本为两行区间字面量。

vadPreset 与显式旋钮同屏展示但不做"当前有效值"实时回显(UI 显示用户输入态, 有效值解析在主进程单点) —— 避免渲染端复刻解析层级造成双真源, 如实声明。

CLI 专用旋钮存于 nova.audio.cli.* 键族但 UI 在 CLI 块保存(saveAudioCliSettings 单点), provider 块预设档由 saveAudioSettings 保存 —— 两保存按钮各管各键族, 无交叉写。

## 六、测试(净 22 例; 全量 8387 passed; vue-tsc + eslint 门禁过)

- audio-settings-limits.test.ts +5: 预设未设/非法归一 / clean-noisy 透传 / set 往返(空串标记) / VAD_PRESETS 数值钉死 / resolveVadParams 六形态优先级(全未设/预设补齐/显式单参覆盖/显式双参覆盖)。
- audio-cli-settings.test.ts +4: entry 三字段未设 undefined / 合法透传(time+vad 与区间内双旋钮) / 非法越界归一(auto/-95/11/字符串/0) / 边界钉死(-90/-5 与 10)。
- use-audio-cli-settings.test.ts +5: 初始 auto-undefined / load 合法透传 / load 越界回退 / save auto→空串+空旋钮→0 / save 合法值原样。
- audio-settings.test.ts +3: 初始空串 / load clean 透传+非法回退 / save 写入键。
- llm-reply-generator.test.ts LG-20 +6(mock 改 importOriginal 保留 resolveVadParams 真函数): 预设 clean → provider -50/0.3 / 预设 noisy+显式 -60 → 显式优先 0.5 补齐 / CLI entry time 覆盖共享 vad / CLI 未设跟随共享 time(零回归) / CLI entry 双旋钮覆盖共享 / CLI 未设跟随显式+预设有效值(-20/0.5)。

修复记录: 首轮 LlmReplyGenerator import 替换因脚本锚点失败未落盘 → 34 例 resolveVadParams is not defined; 补 import 后 7 文件 326/326 全过。

## 七、Backlog 增量

1. CLI 面段间时间戳连续(结构化输出面) —— 继续挂账(inc-394 第 3 项)。
2. 预设档扩展 third 档(如 telephone 电话音源 300-3400Hz 带通预归一联动) —— 新候选(需 ffmpeg bandpass 归一面, 与 providerNormalizeFormat 旋钮族交互设计)。
3. 有效 VAD 参数设置页实时回显(渲染端只读解析共享纯函数) —— 低优先(双真源风险已声明, 待 IPC 透出 resolveVadParams 结果再议)。
4. anthropic / zhipu 转写面 —— 继续挂账(已降级, 可行性不确定)。
