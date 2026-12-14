# 调研报告: 转写限制用户可配置面 —— 时长/大小/字数用户可配置面(inc-382)

## 一 问题与动机

inc-380/381 立了 provider 面时长探测 + 25MB 大小守卫, 但均为硬编码常量(AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS 20 分钟 / AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES 25MB); 转写字数上限 INBOUND_AUDIO_OFFLOAD_MAX_CHARS=500 亦为保守常量(openclaw 未设 maxChars, 本方保守取 500, inc-343 如实记录)。

用户场景差异: 自建 openai-compatible 端点(whisper.cpp / faster-whisper)无 25MB API 限制, 用户可能想放宽或收紧; 转写字数影响理解行提示长度。本面: 三旋钮(时长秒 / 大小 MB / 字数)用户可配置, 0/空 = 默认常量。

## 二 取证

- 外部证据(GitHub 代码搜索 + contents raw fetch, 2026-12-15, 归档 .tmp-build-logs):
  - CreativeCrafts/laravel-ai-assistant: OPENAI_AUDIO_FILE_SIZE_LIMIT_MB 可配置(env → config/ai-assistant.php); 代码搜索 '"OPENAI_AUDIO_FILE_SIZE_LIMIT"' total=3(全部该项目: docs/audio.md + docs/configuration.md + config/ai-assistant.php, 归档 inc382-search.log) —— 大小限制可配置先例。
  - crsmithdev/sidetone src/config.ts(归档 inc382-precedent-sidetone-config.ts, 31299B, 已核验): sentenceMaxChars: number 配置 schema(默认 240) —— 字数上限可配置为分布式模式(GitHub 搜索 'transcription maxChars config' total=114, 多项目 src/config.ts 含 maxChars)。
  - openclaw: 无 maxChars 配置(InboundAudioOffload 注释已如实记录); 时长/大小亦为硬编码常量(inc-339/345/380/381 已融合)。
  - 官方文档面: platform.openai.com 403(inc-380/381 已如实记录)。
- 本地证据(行号为改动前基线 013856e):
  - electron/llm/audioSettings.ts: ConfigStore 键 nova.audio.provider/model; get/set/hasAudioConfig; setAudioSettings 无调用方(API 一致性保留)。
  - electron/core/ConfigStore.ts L371/L389: get(key): any / set(key, value: any) + sanitizeJsonValue —— 数值序列化无障碍。
  - electron/channel/InboundAudioOffload.ts L160-189: transcribeInboundAudio params maxChars?/maxCount? + positiveIntOr 注入缝(undefined → 默认 500)。
  - src/composables/useAudioSettings.ts: 通用 config IPC 通道读写(零新通道先例)。
  - src/views/Settings.vue L490-504: 音频配置节; el-input-number :controls="false" 先例(ImAccounts.vue L22-28)。
  - tests/unit/audio-settings.test.ts: inc-343 渲染端 composable 测试(electronAPI 全替身); audio-cli-settings.test.ts: ConfigStore 全替身范式。
  - tests/unit/llm-reply-generator.test.ts: getAudioSettingsSpy mock; AudioCliTranscription mock 提供 AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS: 1200; AudioTranscription 未 mock(真实 25MB 常量); LG-N 命名约定。

## 三 行业交叉参照

- laravel-ai-assistant: OPENAI_AUDIO_FILE_SIZE_LIMIT_MB env 可配置 —— 大小旋钮可配置先例(本面 MB 单位同口径)。
- sidetone: sentenceMaxChars 配置 schema(默认 240) —— 字数旋钮可配置先例。
- openclaw: 硬编码常量(无配置面) —— 本面可配置为独立增量, 非融合倒退。
- inc-380/381 provider 面守卫: 契约同构纪律(未设 = 默认 / 显式正值被尊重) —— 本面 get 侧归一与单点解析同纪律。
- 学术侧无直接对应(可配置限制属产品工程实践)。

## 四 设计与实现

- 新 ConfigStore 键: nova.audio.maxDurationSeconds / nova.audio.maxBytesMb / nova.audio.maxChars(0 或缺失 = 默认)。
- AudioSettings 接口三可选字段扩展(maxDurationSeconds/maxBytesMb/maxChars); get 侧 positiveOrUndefined 诚实归一(正有限数透传; 0/负/NaN/非数 → undefined); set 侧 ?? 0 持久化(0 = 默认标记)。
- 大小单位 MB(laravel OPENAI_AUDIO_FILE_SIZE_LIMIT_MB 同口径), LlmReplyGenerator 解析 * 1024 * 1024。
- LlmReplyGenerator 单点解析: maxDurationSeconds = audio.maxDurationSeconds ?? AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS(provider + CLI 两面同源); maxBytes = audio.maxBytesMb ? * 1024 * 1024 : AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES(仅 provider 面; CLI 本地 whisper 无 API 大小限制); maxChars 透传 transcribeInboundAudio(undefined → 内部 positiveIntOr 默认 500)。
- 渲染端: useAudioSettings 三 refs(number | undefined)+ load/save 通用 config 通道(五键并行); Settings.vue 限制行(el-input-number :controls="false" :min="0", 时长 step 60 / 大小 step 5 / 字数 step 100)+ hint 行 + save 行后移(save 覆盖全字段); i18n 四键(audioMaxDuration/audioMaxBytes/audioMaxChars/audioLimitsHint, zh/en)。
- 零新 IPC 通道(通用 config.get/set), 315 不变; 零 preload 改动。
- 语义: 用户正值可放宽或收紧(显式选择被尊重, laravel 先例同语义); 非法值诚实归默认。

## 五 偏离与如实声明

- 同名文件误覆盖: 实现时主进程测试误写入已存在的 tests/unit/audio-settings.test.ts(inc-343 渲染端 composable 测试), 立即自 git 恢复(零 diff), 主进程测试改名 audio-settings-limits.test.ts; 既有 composable 测试在 composable 补丁下继续全绿(定向回归验证)。教训: 写前验证文件存在性。
- openclaw 无 maxChars 配置(既有注释记录); 本面字数旋钮为独立增量。
- 默认常量不动(20 分钟 / 25MB / 500 字); UI hint 不硬编码数值(避免默认值变更时文案陈旧)。
- 渲染端无自动化测试(手动验收); 单测覆盖主进程解析(audio-settings-limits.test.ts 净 7 例) + generator 接线(LG-10 净 4 例)。
- setAudioSettings 无调用方(API 一致性保留), 本面同步扩展。
- 学术侧无直接对应(可配置限制属产品工程实践)。

## 六 测试

- 新测试文件 tests/unit/audio-settings-limits.test.ts 净 7 例(ConfigStore 全替身): 未配置归一 / 正值透传 / 0 负 NaN 归一 / ConfigStore 抛错回落 / set 持久化 0 标记 / 往返一致 / set 抛错 false。
- tests/unit/llm-reply-generator.test.ts 新 describe 'LG-10: 转写限制可配置面(inc-382)' 净 4 例: 配置限制 → provider 面收到解析后上限(60s / 10MB); provider 失败 → CLI 回退收到同一时长上限; 配置字数上限 → 转写文本截断(maxChars 50); 未配置 → 默认常量(1200 mock / 25MB 真实常量)。
- 既有 inc-343 渲染端 composable 测试(audio-settings.test.ts)在 composable 补丁下继续全绿(五键并行 load/save)。
- 定向回归: 6 文件 123/123 全绿(audio-settings-limits + audio-settings + llm-reply-generator + audio-transcription + audio-cli-transcription + inbound-audio-offload)。
- vue-tsc --noEmit 0 错; eslint 改动 8 文件 0 错 0 警。
- 全量 Vitest 8149 passed, 0 failed, 36 skipped, 574 文件, 时长 596.38s。

## 七 Backlog 增量

- 本面兑现: 转写时长/大小/字数用户可配置面(OPENAI_AUDIO_FILE_SIZE_LIMIT_MB 可配置先例 + sidetone sentenceMaxChars 取证)。
- 新挂账(优先序): wav 转码兼容面(ffmpeg 预归一 provider 面); 多段语音分块上传面(VAD 分段/prism 大文件建议方向)。
- 既有挂账(不变): echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。
