# inc-325 调研报告 —— 飞书出站媒体种类路由(图片内联 + 文档预览 file_type)

日期: 2026-12-14
迭代: inc-325
主题: 出站媒体面一期 —— FileTransferManager 飞书分支按 openclaw sendMediaFeishu 路由纪律分派: 图片走 im/v1/images + image_key 内联图泡, 文档带飞书预览 file_type

## 一 问题与动机

- FileTransferManager 飞书分支已具备真实上传 + 发消息(file 消息), 但所有文件一律 file_type stream —— 图片在飞书客户端呈现为文件附件而非内联图泡, 与 openclaw sendMediaFeishu 的图片路由体验差距明显。
- openclaw resolveFeishuOutboundMediaKind 按种类分派: 图片 → im/v1/images(image_type=message) → image_key → msg_type image; 文档/音视频 → im/v1/files 带语义 file_type(mp4/mp3/opus/pdf/doc/xls/ppt)供客户端预览。
- 图片端点有独立 10MB 上限(FEISHU_MAX_IMAGE_UPLOAD_BYTES), 严于文件 30MB —— 需要诚实拒绝面。

## 二 活体取证

- 取证复用(inc-321 归档, 本轮精读后半): .tmp-build-logs/inc321-openclaw-feishu-media.ts(22305B)
  · sendMediaFeishu(516-703 行): 加载(buffer/url) → resolveFeishuOutboundMediaKind 路由 → assertFeishuUploadWithinEnvelope 上限校验 → upload(image → im.image.create image_type message / file → im.file.create file_type+file_name+duration) → key 归一(image_key ?? data.image_key, 缺失抛错) → sendUploadedMediaFeishu(msg_type 按路由)。
  · 常量: FEISHU_MAX_FILE_UPLOAD_BYTES 30MB / FEISHU_MAX_IMAGE_UPLOAD_BYTES 10MB。
  · openclaw 进阶面(ffmpeg 语音转 opus + audioAsVoice / 视频封面 prepareVideoCover / probeMediaDurationMs 时长探测)依赖 ffmpeg 与视频理解面 —— 挂账 backlog, 如实声明。

## 三 行业交叉参照

- 图片端点语义: 飞书开放平台 im/v1/images(image_type=message, multipart image 字段) ↔ im/v1/files(file_type/file_name) —— 与 FileTransferManager 既有 request/json/token 重试纪律直接复用。
- 响应归一: openclaw key 归一(image_key ?? data.image_key, 空 → 抛错); 本方同口径(code !== 0 或 image_key 缺位 → 诚实抛错入 failure 面)。
- svg 纪律: 出站不内联 svg(与 inc-323 入站白名单同口径, 脚本执行面)。

## 四 设计与实现

1. 新模块 electron/channel/FeishuOutboundMedia.ts: resolveOutboundMediaKind 纯函数(栅格扩展名白名单 → image; svg → file; contentType image/*(非 svg mime)兜底; 文档扩展名 → pdf/doc/xls/ppt/mp4/mp3/opus 映射; 缺省 stream)+ FEISHU_MAX_IMAGE_UPLOAD_BYTES 10MB 常量钉死。
2. FileTransferManager.uploadFeishu: 入口按 basename 路由 —— image → 新私有方法 uploadFeishuImage(10MB 上限诚实拒绝 → im/v1/images(image 字段 + image_type message) → image_key → msg_type image 内联发出); file → 既有路径 file_type 从硬编码 stream 改为语义映射。
3. 行为兼容: 非图片文件路径行为逐字节不变(既有 report.txt 等测试钉死); token 铸造/重试/失效刷新纪律全程复用。

## 五 偏离与如实声明

- openclaw sendMediaFeishu 支持 mediaUrl 远程加载(loadWebMedia)与 mediaBuffer 内存面; 本方 FileTransferManager 为本地 filePath 面(既有 API 形态), 远程 URL 加载挂账。
- 音频转 opus(ffmpeg)/视频封面/时长探测未实现(openclaw 依赖 ffmpeg 二进制面); 音视频当前按 file/stream 发出 —— 诚实声明, 挂账。
- audio/video 的 msg_type audio/media 分派未做(需 opus 编码与封面配套); 仅 image/file 两态路由。
- 图片上限拒绝发生在上传前(statSync 预检), 错误经既有 failure 面回报(ok:false + error), 不吞。
- 本轮不触 IPC 面(file:uploadToIM 通道既有), 通道数与工具数不变。

## 六 测试

- 新文件 tests/unit/feishu-outbound-media.test.ts +6 例: 栅格白名单全量+大小写/svg 不内联/contentType 兜底与 svg mime 例外/文档 file_type 映射全量/未知与缺位 stream/10MB 常量钉死。
- tests/unit/FileTransferManager.test.ts +3 例(真实 HTTP mock server): png → im/v1/images + image_key + msg_type image 内联(content 嵌套转义断言)/超 10MB 诚实拒绝不触图片端点(forcedFileSizes 强制尺寸)/pdf 带 file_type pdf 且 txt 照旧 stream。
- 定向 23 例全绿(首轮 1 败为测试断言未计 content 嵌套 JSON 转义, 测试侧修正, 实现面零修正)。
- 三道门禁: eslint 改动 4 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7386 passed, 0 failed, 16 skipped, 493 文件, 时长 475.11s

## 七 Backlog 增量

- 语音转 opus(ffmpeg 面)与 audioAsVoice; 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; agent 回复媒体指令面(回复携带出站媒体); 其余既有挂账(isMentionForwardRequest / extractMentionTargets / TG DC 提及归一 / 多账号身份键路由 / fetchMessage 作者核对 / listPinnedMessages limit / 落盘防抖 / 企微 QQ 事件面取证 / 永久模式表通道口径 / 断点续投声明 / 置顶事件面板自动刷新 / PinnedItem 第二时刻源 / 媒体逐行增量推送 / 大媒体流式预览 / 理解卸载体系 / 音频转写 / 视频抽帧)。
