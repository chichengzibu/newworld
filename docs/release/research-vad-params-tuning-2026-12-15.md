# inc-395 调研报告: VAD 切点参数可调面(噪声容差/最小静音时长用户可配)

日期: 2026-12-15。迭代: inc-395。范围: 音频转写 VAD 灵敏度参数用户可配置面(provider + CLI 双面 + UI)。

## 一、问题与动机

inc-387 引入 VAD 静音感知分段(provider 面), inc-394 扩展到 CLI 面; 但噪声容差(-35dB)与最小静音时长(0.3s)一直钉死在 PROVIDER_VAD_NOISE_DB / PROVIDER_VAD_MIN_SILENCE_SECONDS 常量, 用户不可调。

音源噪声特性分化: 干净录音棚素材 -35dB 过严(低音量语音有被误判静音风险), 嘈杂街景则漏检。whisperX / faster-whisper / silero-vad / diart 均提供用户可配灵敏度参数 —— 业界收敛方向。

目标: 两参数暴露为用户可配旋钮(设置 + UI + 双面接线), 诚实区间归一, 未设跟随默认零回归。

## 二、取证(2026-12-15, .tmp-build-logs/inc395-evidence-vad-params.json 归档)

GitHub 仓库检索:

- silero-vad 892 仓: snakers4/silero-vad 10901 星(threshold 灵敏度旋钮)。
- whisperx 1589 仓: m-bain/whisperX 26814 星(vad_parameters: min_silence_duration_ms / threshold / vad_onset / vad_offset)。
- faster-whisper 7510 仓: SYSTRAN/faster-whisper 27509 星(vad_filter + vad_parameters dict)。
- diart 108 仓: juanmc2005/diart 2052 星(vad_silence_duration_min / max)。
- vosk-api 280 仓: alphacep/vosk-api 15325 星。
- voice activity detection 861 仓: dpirch/libfvad 611 星(WebRTC VAD 灵敏度模式), amsehili/auditok 862 星(能量阈值)。

GitHub 代码检索(API 带令牌):

- min_silence_duration_ms 28928 命中: CheshireCC/faster-whisper-GUI 参数说明, fortypercnt/stream-translator vad.py, KevRojo/Dulus voice/stt.py, SergeyShk/Speech-to-Text-Russian docs —— 生态收敛于用户可配最小静音时长。
- vad_silence_duration_min 7 命中(diart 族): febilly/Yakutan config.py, ganlanqwq/GanlanTranslate config.py, genesis-ai-dev/langquest useVADRecording.web.ts。
- silence_threshold vad language:python 9040 命中: XuSenfeng/xiaozhi-server-vision core/utils/vad.py, pluto-xm/xiaozhi-esp32-server, soilsystems/voice-calling-agent, ArmaanG06/Apollo。

学术锚点(arXiv API): rVAD(无监督分段鲁棒 VAD); Semantic VAD(低延迟对话 VAD); InaGVAD 语料标注; 端到端语音分离 + VAD 低延迟电话分道符。

复用: inc-387 silencedetect 官方文档(inc387-silencedetect-doc.txt), inc-393/394 VAD 检索(109 / 12528 / 47808 / 19744)与 WhisperX arxiv 锚点。

## 三、行业交叉参照

whisperX: CLI 级 vad_onset / vad_offset / vad_min_distance + vad_parameters(min_silence_duration_ms 缺省 1000, threshold) —— 灵敏度一等公民。faster-whisper: vad_parameters dict 透传 Silero。silero-vad: threshold(0-1, 缺省 0.5) + min_silence_duration_ms。diart: vad_silence_duration_min / max(缺省 0.5 / 3.0)。WebRTC VAD(libfvad): 四级灵敏度模式。

对照结论: 业界均把 VAD 灵敏度暴露为用户可配, 且参数为静音判定阈值 + 最小静音时长二维 —— 与本方 noiseDb + minSilenceSeconds 同构; 差异在本方加诚实区间校验(多数工具不校验, 直通 ffmpeg 报错)。

竞品映射: openclaw / workbuddy / Hermes / deepseek harness 转写面均无 VAD 参数旋钮(VAD 内部缺省或缺失) —— 本面为差异化优势。

## 四、设计与实现

设置面(electron/llm/audioSettings.ts): KEY_VAD_NOISE_DB = nova.audio.providerVadNoiseDb, KEY_VAD_MIN_SILENCE_SECONDS = nova.audio.providerVadMinSilenceSeconds; vadNoiseDbOrUndefined(有限数且 [-90, -5]) / vadMinSilenceOrUndefined(有限数且 (0, 10]) 诚实归一, 越界/未设 = undefined 跟随默认; set 侧存 0 = 默认标记, 与 inc-382 maxDurationSeconds 同构)。

provider 面(AudioTranscription.ts): transcribeAudioWithConfig / transcribeChunkedViaProvider opts 加 vadNoiseDb / vadMinSilenceSeconds; VAD 分支缺省探测实现闭包透传 defaultProviderSilenceDetect(inputPath, noiseDb, minSilenceSeconds) → detectAudioSilences(inc-387 已支持参数, 内部已有有限数归一); DI 缝 silenceDetectImpl 优先, 既有测试零影响。

CLI 面(AudioCliTranscription.ts): TranscribeWithCliOptions / runChunkedCli 加同名段; buildSilenceDetectArgs 调用方用户值优先(p.vadNoiseDb ?? PROVIDER_VAD_NOISE_DB), 未设回退常量, 与 provider 面同源。

接线与 UI: LlmClient.transcribeAudio params 加双段并透传 transcribeAudioWithConfig; LlmReplyGenerator provider / CLI 双面透传 args.audio.vadNoiseDb / vadMinSilenceSeconds。UI 面: useAudioSettings 加 audioVadNoiseDb / audioVadMinSilenceSeconds refs(与主进程同区间归一, 0 = 跟随默认); Settings.vue 模型页 VAD 模式行后加一行双 el-input-number(-90..-5 step 5 / 0.1..10 step 0.1); zh-CN / en-US 各加 audioVadNoiseDb / audioVadMinSilence / audioVadHint 三键。

区间纪律: -90..-5dB(-90 以下近乎全静音, -5 以上近乎全判语音切分 —— 诚实边界); 0..10s(whisperX 缺省 1s 同量级, 超 10s 有整段误判静音风险)。

## 五、偏离如实声明

区间为本方定义的诚实校验(无业界标准): 多数工具不校验直通 ffmpeg 报错; 本方越界归一为默认, UI 输入控件同区间约束(el-input-number min/max)。

vadNoiseDb / vadMinSilenceSeconds 复用 providerSegmentMode 旋钮簇(同语音设置 UI 行), 未另立 CLI 专用旋钮 —— Backlog 第 1 项(CLI 专用旋钮解耦)继续挂账。

UI 侧归一函数与主进程 audioSettings 重复定义(同 positiveNumberOrUndefined 先例), 成本为两行区间字面量, 跨进程共享模块不划算, 如实声明。

el-input-number min=0.1 严于后端 (0, 10] —— UI 引导合理值, 后端诚实接受全部合法值。

## 六、测试(净 14 例; 全量 {PASSED} passed; vue-tsc + eslint 门禁过)

- audio-settings-limits.test.ts +4: 未设 / 有效区间边界(-90/-5/10)/ 越界垃圾(0/-3/-91/11/-1/NaN/字符串)/ set 往返。
- audio-settings.test.ts(composable)+3: 初始双 undefined / load 归一 / save 0 默认标记。
- audio-cli-transcription.test.ts +2: detect args noise=-50dB:d=0.5 用户值优先; 未设回退 noise=-35dB:d=0.3 零回归。
- audio-vad-params.test.ts(新)+3: vi.mock importActual spy —— provider 闭包 → detectAudioSilences 收 noiseDb=-50 / minSilenceSeconds=0.5; 未设收 undefined; time 模式不调用。
- llm-reply-generator.test.ts LG-19 +2: provider 面 transcribeAudio params 透传; CLI 面 opts 透传。

修复记录: 初版测试忘 override bytes=2000 致分块路径未触发 → detectSpy 0 次; 修复后 6 文件 227/227 过。

## 七、Backlog 增量

1. CLI 专用 VAD 旋钮(与 providerSegmentMode / providerVadNoiseDb 解耦, CLI 面独立分段模式与灵敏度) —— 继续挂账(inc-394 Backlog 第 2 项)。
2. CLI 面段间时间戳连续(结构化输出面) —— 继续挂账(第 3 项)。
3. VAD 参数预设档: 干净 / 嘈杂两档一键(whisperX vad_onset / vad_offset 预设思想) —— 新候选。
4. anthropic / zhipu 转写面 —— 继续挂账(已降级, 可行性不确定)。
