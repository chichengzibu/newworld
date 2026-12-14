# 调研报告: 入站语音理解面 —— 音频转写执行器(inc-343)

日期: 2026-12-14
迭代: inc-343
主题: 对标 openclaw 入站语音转写纪律(provider 优先 + 空/损坏守卫 + 保守封顶 + 诚实降级), 融合为本地优先的入站语音理解面: 入站语音消息经显式配置的 ASR 模型(OpenAI 兼容转写面)转写并入理解行, 未配置时诚实降级。

## 一 问题与动机

- inc-342 挂账兑现: 语音消息此前仅以事实行(kind/标签/已下载与否)表达, 模型无法理解其内容 —— 与 inc-342 前的图片同类理解盲区, 是信息丢失面。
- openclaw 纪律(取证 inc324-openclaw-media-understanding-doc.md, 既有归档复用): audio 按能力键 maxBytes 20MB / timeoutSeconds 60 / language 提示 / maxChars audio 未设; provider 优先(如 openai gpt-4o-mini-transcribe)→ 本地 whisper CLI 回退; <1024 字节视为空/损坏直接跳过(固定占位转写); echoTranscript 出站回显(默认 false)。
- 用户价值: 用户在 IM 发语音时, 助手能"听到"并回应(转写文本并入理解行); 未配置转写模型时诚实降级(不编造), 事实行兜底。这是 openclaw 等平台的语音理解体验, 本方缺位即差距。

## 二 取证

归档于 .tmp-build-logs/(既有归档复用, 无新增抓取):

- inc324-openclaw-media-understanding-doc.md: openclaw 媒体理解子系统文档。audio 能力键纪律: maxBytes 20MB / timeoutSeconds 60 / language 提示 / maxChars 未设; provider 优先 → 本地 whisper CLI 回退; <1024B 空/损坏跳过; echoTranscript 默认 false。
- 本方既有面: InboundMediaUnderstanding 事实行(语音标签, inc-324); InboundMediaReader 根守卫纪律; visionSettings + hasVisionConfig 显式门控模式(inc-342, 同构镜像源); LlmClient.visionComplete 卸载辅助面同构模式; LlmConfigStore 密钥面(转写复用同 provider 密钥)。
- 本轮实证归档(新增, 运行时校准): probe-strings-inc343.cjs —— 本运行时 String.prototype.trimEnd 带参调用为 no-op(不带参正常, replace 正则正常); probe 另证 jsdom 测试环境全局 Uint8Array 与 node realm Buffer 跨 realm, instanceof 为 false, Object.prototype.toString 内部槽标签 realm 无关。probe-bodyinit-inc343.ts —— tsconfig.node.json 无 DOM lib 时 undici BodyInit 拒 Uint8Array<ArrayBufferLike>, Uint8Array<ArrayBuffer> 可通过。

## 三 行业交叉参照

- OpenAI /audio/transcriptions multipart 面为事实标准: whisper.cpp server / faster-whisper server / LocalAI 等均提供 OpenAI 兼容转写面 —— 本方内核直接同构该面, 用户可用 OpenAI 官方或本地自托管端点。
- provider 优先 + 本地 CLI 回退: openclaw audio 纪律 ↔ whisper.cpp / faster-whisper 生态; 本方首轮为 provider 面(显式门控), 本地 CLI 面挂账(如实声明)。
- 空/损坏守卫: openclaw <1024B 跳过 ↔ 本方 reader 同量级拒绝(success:false), 事实行覆盖信息面, 不伪造占位转写(openclaw 为固定占位转写, 本方选择更诚实的拒绝形态)。
- 诚实降级: 失败/超时/空转写跳过, 事实行兜底 ↔ inc-342 图片卸载面同构 ↔ codex/harness 工具失败如实报告纪律族; 逐项 Promise.race 超时, 单条慢语音不挂整批。
- 显式门控比 openclaw 更严: hasAudioConfig 显式配置才转写, 不回落文本 provider —— 转写 API 面仅与 openai/openai-compatible 同构, 强制文本 provider 兼任 ASR 存在幻觉风险(与 inc-342 hasVisionConfig 同纪律族)。

## 四 设计与实现

1. 新 electron/llm/AudioTranscription.ts(LF, 新增):
   - AUDIO_TRANSCRIPTION_TIMEOUT_MS = 60s(openclaw audio timeoutSeconds 60 等价)。
   - sanitizeTranscriptionFileName: 控制字符/引号/反斜杠/路径分隔符剔除(code<32/127/34/92/47), 空回落 audio.bin, 截断 128。
   - buildTranscriptionForm: multipart 纯函数(model/file/language 字段, 字节级确定性便于单测; boundary 单请求单用; language 缺省不发 —— 自动检测)。
   - transcribeAudioWithConfig 内核: provider 门控(openai/openai-compatible)→ model 回落 defaultModel → 空 bytes 守卫(realm-safe)→ URL 尾斜杠剥离(charAt/slice 逐剔, 不依赖 trimEnd 带参)→ multipart POST → { text } 解析; AbortController 超时; !ok 取 status + 截断 body 300; 非 JSON/no text 诚实报错; fetchImpl 注入缝(单测无真实网络)。
   - body 类型 Uint8Array<ArrayBuffer>(undici BodyInit 兼容面, 见五节声明)。
2. 新 electron/channel/InboundAudioOffload.ts(LF, 新增):
   - 常量: INBOUND_AUDIO_MIN_BYTES = 1024(openclaw 空/损坏守卫等价); INBOUND_AUDIO_MAX_BYTES = 20MB(openclaw maxBytes 等价); INBOUND_AUDIO_OFFLOAD_MAX_COUNT = 3(inc-342 图片面同纪律); INBOUND_AUDIO_OFFLOAD_TIMEOUT_MS = 60s; INBOUND_AUDIO_OFFLOAD_MAX_CHARS = 500(openclaw audio maxChars 未设, 保守取 500 与图片面同口径, 如实声明)。
   - readInboundAudioFile: 根守卫(resolveInboundMediaPath)→ 9 条音频扩展名白名单(.oga/.ogg/.opus/.mp3/.wav/.m4a/.aac/.flac/.webm; .silk/.amr 挂账)→ 常规文件 → 字节界 [MIN, MAX] → bytes; 拒绝形态 success:false + error 不抛。
   - splitInboundAudio: 单读单遍采集(零双读); 仅 kind audio 且 path 非空; read 注入缝; 读取失败诚实跳过不占额; 封顶提前退出。
   - transcribeInboundAudio: 逐项 Promise.race 超时; 失败/超时/空转写诚实跳过; maxChars 截断; maxCount 封顶; 不抛(调用方拿到的永远是可用结果); realm-safe bytes 守卫。
   - formatInboundAudioUnderstanding: 结果 → [入站语音理解] 语音 a.opus: 转写 / ...; 空结果/空 → 空串; label 回落 未知资源。
3. electron/llm/audioSettings.ts + src/composables/useAudioSettings.ts(LF, 新增):
   - nova.audio.provider / nova.audio.model 显式配置; get/set/hasAudioConfig(provider && model)。
   - 镜像 visionSettings 模式; API Key 复用 LlmConfigStore 同 provider 已配密钥 —— 不重复存密钥, 不扩大攻击面。
   - 选项列表如实只列 openai / openai-compatible 两家(转写面同构范围)。
4. LlmClient.transcribeAudio(CRLF): provider 解析与 chat() 同构(inline 配置或 LlmConfigStore 激活项 + isProviderReadyForRequest); 委托 transcribeAudioWithConfig; 不走总线事件面(卸载辅助链路, 如实声明)。
5. LlmReplyGenerator.ts 接线(CRLF): splitInboundAudio → hasAudioConfig 门控 → getAudioSettings → transcribeInboundAudio(transcribe 缝 → LlmClient.transcribeAudio, provider/model 条件展开)→ formatInboundAudioUnderstanding; textParts 四路并入(语音理解先于图片理解); SYSTEM_PROMPT 增转写语义: ASR 模型生成非人工听录; 可如实转述作为辅助理解; 转写可能有误差, 不得编造语音内容。
6. Settings.vue(CRLF): models 标签页增入站语音转写配置簇(复用 vision-config 样式类, 无新 CSS); zh-CN/en-US 各 8 个 i18n 键; onMounted 加载。

## 五 偏离与如实声明

- openclaw 本地 whisper CLI 回退面未实现: 首轮为 provider 面(显式门控), CLI 面挂账。
- language 提示未发: 内核 buildTranscriptionForm 支持 language 字段(纯函数面已测), 生成器缺省不发(openclaw language 为提示; 缺省自动检测; 配置化面挂账)。
- maxChars 500 为本方保守选择: openclaw audio maxChars 未设(图片面为 500, 同口径对齐)。
- 不伪造占位转写: openclaw <1024B 用固定占位转写; 本方 reader 直接拒绝(success:false), 事实行覆盖信息面 —— 更诚实的拒绝形态。
- wav 转码兼容面挂账: 当前原样字节投递(OpenAI 兼容面一般接受 wav; 非标准容器兼容性取决于端点能力); ffmpeg 预归一面挂账。
- echoTranscript 出站回显面挂账(openclaw 默认 false; 本方首轮不回显)。
- anthropic/zhipu 转写面挂账: 选项列表如实只列 openai/openai-compatible 两家, 不假装支持。
- LlmClient.transcribeAudio 无直接单测: 经 transcribeAudioWithConfig 内核单测 + 生成器缝(LG-8)覆盖; 总线事件未走(卸载辅助链路)。
- audioSettings.ts 主进程侧无直接单测: 与 visionSettings 同状态(UI 侧 audio-settings.test.ts 6 例覆盖 composable)。
- 运行时校准(本轮实证, probe 归档 .tmp-build-logs): 本运行时 String.prototype.trimEnd 带参调用为 no-op(不带参正常), 内核改 charAt/slice 逐剔尾斜杠; jsdom 测试环境全局 Uint8Array 与 node realm Buffer 跨 realm instanceof 为 false, 守卫改 Object.prototype.toString 内部槽标签(保留 instanceof 快路径); undici BodyInit(tsconfig.node.json 无 DOM lib)拒 Uint8Array<ArrayBufferLike>, body 类型收窄 Uint8Array<ArrayBuffer>。仓库既有 trimEnd 用法均为不带参(不受影响, 已盘点)。

## 六 测试

- 新增 tests/unit/inbound-audio-offload.test.ts 19 例: 常量 1 / reader 5(根守卫 / 白名单 .opus → audio/ogg / <1024B 拒 / >20MB stat 拒 / 目录拒) / split 4 / transcribe 6 / format 3。
- 新增 tests/unit/audio-transcription.test.ts 12 例: sanitize 2 / form 2 / 内核 8(默认超时 60s / provider 门控 anthropic 拒 / 成功路径 URL 尾斜杠剥离 + Authorization + multipart 体 + { text } 解析 / defaultModel 回落 / HTTP !ok / 非 JSON / 超时 abort / 无 apiKey)。
- 新增 tests/unit/audio-settings.test.ts 6 例(composable 镜像: 初始选项 1 / 加载 3 / 保存 2, 与 useVisionSettings 6 例同构)。
- llm-reply-generator.test.ts +4 例(LG-8): 配置转写模型 → 理解行 + provider/model 显式透传 / 未配置 → 不转写不生成理解行(事实行兜底) / 转写失败 → 诚实跳过主回复不受影响 / 系统提示声明转写语义。
- 定向 6 文件 83/83 通过; 门禁: eslint 改动 13 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest tests/unit 7577 passed, 0 failed, 16 skipped, 504 文件, 时长 489.95s。

## 七 Backlog 增量

- 本轮兑现: 音频转写执行器(provider 面)—— inc-342 挂账清理。
- 继续挂账: wav 转码兼容面(ffmpeg 预归一)+ 时长上限; language 提示配置化; echoTranscript 出站回显面; 理解缓存面; 理解自动路由面; 视频抽帧(理解面); 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面。
- 本轮新增挂账: 音频转写本地 whisper CLI 回退面; .silk/.amr 格式支持(QQ/企微生态常见); audioSettings 主进程侧直接单测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面。
