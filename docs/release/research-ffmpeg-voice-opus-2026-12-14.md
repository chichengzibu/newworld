# inc-339 调研报告 —— 语音转 opus: ffmpeg 媒体内核 + 飞书语音气泡(openclaw media-runtime 融合等价)

日期: 2026-12-14
迭代: inc-339
主题: 新内核 electron/core/media/FfmpegMedia.ts(isOggOpusAudio 容器嗅探 / probeMediaDurationMs 时长探测 / transcodeAudioToOpus 转码 / defaultMediaCommandRunner spawn 纪律) + FeishuOutboundMedia msgType audio 扩展与转码白名单 + IMConfig audioAsVoice 意图门控 + FileTransferManager 语音气泡路由与诚实降级 + ImManagement 语音气泡开关; 无新增 IPC 通道(invoke 仍 307)

## 一 问题与动机

- inc-325 FeishuOutboundMedia 头注释挂账: openclaw 另有 ffmpeg 语音转 opus/时长探测面, 因 ffmpeg 依赖挂账; 现状 mp3/wav/m4a 等常见音频发往飞书只能以需下载的文件发送, 无语音气泡内联播放体验.
- openclaw media-runtime 取证链(归档 .tmp-build-logs/): ffmpeg-limits(超时/时长上限/缓冲上限), audio-transcode(转码参数与 maxDurationSeconds 校验), ffmpeg-exec(spawn + 超时 + 输出上限纪律), feishu-media(isOggOpusAudio 精确算法 / audioAsVoice 门控 / durationMs 携带 / 语音意图失败诚实降级).
- 原生 ogg/opus 恒走语音气泡(openclaw 纪律: 无需门控); 非原生 Opus 需用户显式意图门控(audioAsVoice), 转码失败诚实降级文件发送, 不静默.

## 二 取证

- 新增归档 6 份: inc339-openclaw-ffmpeg-limits.ts(四常量), inc339-openclaw-audio-transcode.ts(transcodeAudioBufferToOpus 精确参数 + transcodeAudioBuffer 容器转码配方), inc339-openclaw-ffmpeg-exec.ts(requireSystemBin/runFfprobe/runFfmpeg), inc339-openclaw-media-runtime.ts, inc339-openclaw-media-services.ts, inc339-openclaw-audio-transcode.test.ts(上游测试纪律参照).
- 复用旧归档 inc321-openclaw-feishu-media.ts: isOggOpusAudio 精确算法(segmentCount=buffer[26] 非零 + OggS 魔数 + OpusHead@27+segmentCount), FEISHU_TRANSCODABLE_AUDIO_EXTS 12 项(.aac .aiff .alac .amr .caf .flac .m4a .mp3 .oga .wav .webm .wma), audioAsVoice 门控(原生或门控关闭即透传), durationMs 携带(仅 audio|media), 语音意图转码失败 warn + 诚实降级.
- 我方事实: core/voice 纯 TTS 播放无文件面; FileTransferManager.uploadFeishu 为 resolveOutboundMediaKind 唯一真实消费方; ImManagement openEditDialog 先清 formData 键(v-model 无陈旧值问题); handleSave 整体展开 formData 入 config(新字段自动持久, 无 d.ts/IPC 改动).

## 三 行业交叉参照

- ffmpeg 官方 CLI 纪律: -hide_banner -loglevel error -y 为非交互转码标准形态; -vn -sn -dn 去视频/字幕/数据流(纯音频意图); -f opus 强制容器; -t 时长截断防超长音频拖死发送面(20 分钟上限与 openclaw 一致).
- Opus 缺省参数 48kHz/64k/单声道 = openclaw 缺省, 亦为飞书语音气泡推荐规格 —— 参数级融合等价.
- openclaw withTempWorkspace 缓冲 IO ↔ 我方路径版(直接读写真实文件, 免双份拷贝) —— 偏离如实声明.
- openclaw requireSystemBin 信任目录 ↔ 我方 spawn ENOENT 诚实拒绝(信任目录语义退化, 调用方降级).
- ffprobe 时长参数 -v error -show_entries format=duration -of csv=p=0 与 openclaw 逐项一致; NaN/≤0 → undefined 与 Math.max(1, round) 均为 openclaw 纪律.

## 四 设计与实现

1. 新内核 electron/core/media/FfmpegMedia.ts: 常量钉死(MEDIA_FFPROBE_TIMEOUT_MS=10s / MEDIA_FFMPEG_TIMEOUT_MS=45s / MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS=20min / MEDIA_FFMPEG_MAX_BUFFER_BYTES=10MB / Opus 48k/64k/单声道); MediaCommandRunner DI 缝 + defaultMediaCommandRunner(spawn + windowsHide + 超时 kill + 输出上限 + timer.unref); isOggOpusAudio openclaw 精确算法; probeMediaDurationMs 路径版(失败 warn + 诚实缺位); transcodeAudioToOpus(参数逐项等价 + 非法 maxDurationSeconds throw + 缺省 tmpdir 唯一命名 + 失败尽力清理).
2. FeishuOutboundMedia.ts: msgType 并集 += audio; resolveOutboundMediaKind params += buffer 容器嗅探(图片扩展名白名单先行, inc-325 契约保留); FEISHU_TRANSCODABLE_AUDIO_EXTS 12 项 + FEISHU_VOICE_FILE_NAME 导出; 头注释挂账行改已融合(视频封面仍挂账).
3. IMConfigStore.ts: audioAsVoice?: boolean(openclaw audioAsVoice 等价, 飞书/Lark 语音气泡意图门控; 缺位 = 门控关闭).
4. FileTransferManager.uploadFeishu: readMediaHeadBytes 尽力读取前 64KB → 容器嗅探路由; audioAsVoice 门控(非 audio 且扩展名在白名单) → 转码 → 产物头部重走同一路由(单一代码路径) → effectivePath/effectiveName 切换; 失败 warn + 诚实降级文件发送; 时长探测(仅 audio)上传携带(失败诚实缺位); msg_type audio 透传; try/finally 临时产物尽力清理.
5. ImManagement.vue: 语音气泡开关表单项(仅飞书/Lark 显隐; 说明文案诚实声明失败降级文件发送与原生 ogg/opus 恒走语音气泡).
6. 无新增 IPC 通道(invoke 仍 307, 三守卫不动); 无 d.ts 改动(config 走既有 channelConfig.save).

## 五 偏离与如实声明

- voiceIntentDegradedToFile: openclaw 在结果面携带该标志; 我方仅 warn 日志, 未上 UploadResult —— 挂账 backlog(结果面显性化).
- 容器嗅探仅读前 64KB(openclaw 嗅探全量缓冲): OpusHead 位于首页包头部, 64KB 远足以判定; 读取失败退化为纯扩展名口径.
- 无临时工作区: openclaw 将缓冲写临时工作区再转码; 我方路径版直接读写真实文件; 缺省生成的输出文件失败时尽力清理.
- requireSystemBin 信任目录 → spawn ENOENT: 未做信任目录解析, 依赖 PATH; 调用方诚实降级不伪造.
- 路由次序: 图片扩展名白名单先于容器嗅探(inc-325 契约保留); openclaw 为缓冲 mime 嗅探先行 —— .png 扩展名 + ogg 容器冲突文件两者口径不同, 如实声明.
- openclaw transcodeAudioBuffer 通用容器转码(仅 caf 配方且限 darwin)本轮未移植 —— 语音气泡场景仅需 opus 配方.

## 六 测试

- 新增 tests/unit/ffmpeg-media.test.ts 16 例: 常量钉死 / isOggOpusAudio 正负例 + 段数偏移纪律 / probe 参数形状 + 诚实缺位 + 自定义超时透传 / transcode 参数逐项等价 + -t 位置 + 自定义透传 + 非法参数 throw + 显式输出 + default runner ENOENT 诚实拒绝.
- tests/unit/feishu-outbound-media.test.ts +4 例: buffer ogg → audio+opus / 扩展名白名单先行 / 非 ogg 诚实降级 / 12 项白名单与 voice.ogg 钉死.
- tests/unit/FileTransferManager.test.ts +2 集成例(既有 HTTP mock harness): 原生 ogg → msg_type audio + 上传面 opus + duration 诚实缺位; audioAsVoice + mp3(ffmpeg 缺位/失败) → 诚实降级 msg_type file + 原内容不伪造.
- ImManagement 对话框表单项无组件测试(与仓库惯例一致, 如实声明); voiceIntentDegradedToFile 未上结果面, 无对应断言面.
- 既有陈旧修正(如实披露, 与 inc-339 功能无关): tests/integration/im-full-roundtrip.test.ts 的 allowed_updates 期望仍为 [message], 而 inc-307 起 TelegramPoller(行 226)发送 [message, message_reaction] —— integration 作用域不在每轮门禁口径内, 该漂移先于本轮存在; 断言修正为诚实反映现状行为, 该文件 3/3 通过.
- 全量 Vitest tests/unit: 7482 passed, 0 failed, 16 skipped, 499 文件, 时长 477.32s
- 三门禁: eslint 改动 9 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错.

## 七 Backlog 增量

- 本轮已融合(自前轮 backlog 移除): 语音转 opus(ffmpeg), 时长探测.
- 新增挂账: voiceIntentDegradedToFile 结果面显性化.
- 继续挂账: 视频封面与 msg_type media; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面.
