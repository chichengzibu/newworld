# inc-340 调研报告 —— 视频封面与 msg_type media: ffmpeg 首帧提取 + 飞书视频消息(openclaw prepareVideoCover 融合等价)

日期: 2026-12-14
迭代: inc-340
主题: 新内核 extractVideoCoverFrame(-frames:v 1 -vf scale -c:v mjpeg -f image2 -fs 参数逐项等价) + FeishuOutboundMedia 视频路由(.mp4/.mov/.avi 或 video mp4/quicktime/x-msvideo → media) + FileTransferManager 封面上传与 media && !imageKey → file 诚实降级 + uploadFeishuImageKey 缝复用 + 时长探测扩 media; 死映射 .mp4 清理

## 一 问题与动机

- inc-325 FeishuOutboundMedia 头注释挂账: 视频封面与 msg_type media; .mp4 此前仅以文件发送, 飞书视频无封面缩略图与视频气泡体验.
- openclaw prepareVideoCover 取证(inc321 归档): ffmpeg 首帧提取 + 1280:720 等比缩放 + mjpeg + -fs 尺寸守卫 + 5s 超时; 视频消息 content = { file_key, image_key }; 无封面 → 诚实降级文件(media && !imageKey → file).
- 用户价值: 发往飞书的视频获得带封面缩略图的视频气泡, 而非需下载才能打开的文件.

## 二 取证

- 复用 inc321-openclaw-feishu-media.ts: resolveFeishuOutboundMediaKind video 分支(.mp4/.mov/.avi 或 video/mp4, video/quicktime, video/x-msvideo → fileType mp4 + msgType media); prepareVideoCover 全参数; sendUploadedMediaFeishu msgType 透传 + media && !imageKey → file; media = { file_key, ...(imageKey ? { image_key } : {}) }; durationMs 携带 audio|media.
- 我方事实: FeishuOutboundMedia 的 .mp4 此前映射 file/mp4(inc-325); uploadFeishuImage 已有 10MB 上限与图片上传流程(可抽缝复用); PLATFORM_LIMITS['im-feishu']=30MB 已由 uploadToIM 强制(openclaw mediaMaxBytes 30MB 等价).

## 三 行业交叉参照

- ffmpeg 首帧提取 CLI 纪律: -frames:v 1 仅取首帧; -vf scale=1280:720:force_original_aspect_ratio=decrease 等比缩放不裁切; -c:v mjpeg -f image2 输出 JPEG 封面; -fs maxBytes+1 由 ffmpeg 自身保证上限(超限直接失败).
- openclaw 封面 5s race + 失败 warn + 诚实降级 ↔ 我方 extractVideoCoverFrame 失败 throw + 调用方 catch warn + 按文件发送: 语义同构.
- 飞书开放平台视频消息规格: msg_type media, content { file_key, image_key }(image_key 为视频缩略图); 无缩略图时飞书显示默认图标 —— 我方降级文件为显式口径(openclaw 等价), 不静默伪造.

## 四 设计与实现

1. 内核 electron/core/media/FfmpegMedia.ts: MEDIA_VIDEO_COVER_TIMEOUT_MS=5s + VIDEO_COVER_SCALE_FILTER 常量; extractVideoCoverFrame(参数逐项等价 + 路径版 + 缺省输出失败尽力清理; DI 缝与缺省 runner 复用).
2. FeishuOutboundMedia.ts: msgType 并集 += media; VIDEO_EXTENSIONS(.mp4/.mov/.avi)与 video mime 三类 → media/mp4; 头注释挂账改已融合; FEISHU_FILE_TYPE_BY_EXTENSION 死映射 .mp4 移除(视频先路由 media, 到不了 file 映射).
3. FileTransferManager.ts: 抽出 uploadFeishuImageKey(图片上传仅返回 image_key; 10MB 上限与错误口径同图片分支); uploadFeishuImage 重构复用该缝(单一代码路径); uploadFeishu 视频封面分支(提取 → stat 守卫 → 封面上传 → 失败 warn + 降级); sendMsgType 口径(media && !imageKey → file); content 仅在有封面时携 image_key; 时长探测 audio → audio|media; try/finally 封面临时文件清理.
4. 无 UI 改动(视频路由自动生效, 无新配置); 无新增 IPC 通道(invoke 仍 307).

## 五 偏离与如实声明

- 封面成功路径未端到端测试: 测试环境 ffmpeg 缺位/输入为垃圾字节, 集成例钉死降级路径; 成功路径(提取 + 封面上传 + media 发送)由内核参数级单测与图片缝既有集成例覆盖, 未端到端 —— 如实声明.
- 路由次序: 图片扩展名白名单与 ogg 容器嗅探先于视频路由(inc-325/inc-339 契约保留); openclaw 为缓冲 mime 嗅探先行 —— .png 扩展名 + 视频容器冲突文件两者口径不同, 如实声明.
- 封面尺寸守卫双重: -fs 由 ffmpeg 自身保证上限 + 提取后 stat 守卫(≤0 或 >10MB 视为不可用); openclaw 同为双重守卫(length 检查).
- openclaw 封面上传另有 5s race 超时: 我方依赖请求层 60s 超时与封面提取 5s 超时, 未对封面上传单独 race —— 如实声明(差异仅上传超时上限).
- video/avi 等非 openclaw 列明视频 mime 不扩 media(口径诚实, 防误路由).

## 六 测试

- tests/unit/ffmpeg-media.test.ts +3 例: 封面参数序列钉死(-frames:v 1 -vf scale -c:v mjpeg -f image2 -fs maxBytes+1) + 缺省命名 + code≠0/超时 throw + 显式输出.
- tests/unit/feishu-outbound-media.test.ts +3 例: .mp4/.mov/.avi → media/mp4; video mime 三类 → media/mp4; 非视频 mime(video/avi)不误入; 文档映射例的 .mp4 移出改钉 media 侧.
- tests/unit/FileTransferManager.test.ts +1 集成例: 视频 → media 路由; 封面提取失败(ffmpeg 缺位/垃圾输入) → 诚实降级 msg_type file + content 无 image_key + duration 诚实缺位.
- 既有图片集成例(png 内联 + 10MB 诚实拒绝)重构后零改动通过(uploadFeishuImageKey 缝等价).
- 全量 Vitest tests/unit: 7489 passed, 0 failed, 16 skipped, 499 文件, 时长 485.05s
- 三门禁: eslint 改动 6 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错.

## 七 Backlog 增量

- 本轮已融合(自前轮 backlog 移除): 视频封面与 msg_type media.
- 继续挂账: mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧(理解面); 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时.
