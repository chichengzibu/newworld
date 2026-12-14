# 调研报告: mediaUrl 远程加载 —— RemoteMedia 流式下载内核与附件远程面(inc-341)

日期: 2026-12-14
迭代: inc-341
主题: 对标 openclaw loadWebMedia / sendMediaFeishu mediaUrl 远程媒体面, 融合为本地优先的 http/https 流式下载内核, 打通 [[attach:<URL>]] 指令面与 FileTransferManager 媒体源二选一契约。

## 一 问题与动机

- inc-325 挂账兑现: openclaw sendMediaFeishu 支持 mediaUrl 远程加载(loadWebMedia)与 mediaBuffer 内存面; 本方 FileTransferManager 此前仅本地 filePath 面, [[attach:]] 指令只认根守卫内的本地路径。
- 用户价值: agent 回复携带 [[attach:https://...]] 时, 图像生成服务返回的 URL / TTS CDN 链接 / 任意 web 媒体可直接投递到 IM, 无需先落本地盘再转发; 这是 codex / openclaw 等平台的既有体验, 本方缺位即差距。
- 安全边界问题同步回答: 远程 URL 面不读本地文件, 根守卫(防提示注入外发任意本地文件)语义不变; 远程面以协议守卫 + 字节上限 + 超时治理。

## 二 取证

归档于 .tmp-build-logs/(既有归档复用, 无新增抓取):

- inc321-openclaw-feishu-media.ts sendMediaFeishu mediaUrl 分支(行 544-549): getFeishuRuntime().media.loadWebMedia(mediaUrl, buildOutboundMediaLoadOptions({ maxBytes: mediaMaxBytes, mediaAccess, mediaLocalRoots, mediaReadFile, optimizeImages: false })) → { buffer, fileName, contentType }; mediaBuffer 优先于 mediaUrl; 两者皆无 → throw。
- inc321-openclaw-feishu-media.ts normalizeMediaNameForExtension(行 392-398): new URL(raw).pathname, 解析失败退化 raw.split(/[?#]/, 1)[0]。
- inc279-openclaw-delivery.replies.ts(行 24/125/510): loadWebMedia 自 openclaw/plugin-sdk/web-media 导出; mediaLoader 注入缝 config.mediaLoader ?? loadWebMedia —— DI 纪律与本次 fetchImpl 缝同构; LocalMediaAccessError 存在证明其兼办 file:// 本地面。
- openclaw mediaMaxBytes 口径: min(account.mediaMaxMb ?? 30, FEISHU_MAX_FILE_UPLOAD_BYTES) —— 上限由调用方平台语义传入, 内核不预设; 本次同构: FileTransferManager 传 PLATFORM_LIMITS[platform]。

## 三 行业交叉参照

- 流式下载 + 实际字节计数上限: content-length 响应头不可信(可缺失/可造假), 以逐 chunk 实际累计为准, 超限即断 —— 与 ffmpeg -fs 自保上限(inc-340 封面)同一纪律族; 大载荷防护的工程通识。
- AbortController 超时: 与 FfmpegMedia 超时 kill、FTM request 60s abort 同族; 超时后 abort 转明确报错(timed out after Nms)而非裸 AbortError。
- 文件名推导: openclaw normalizeMediaNameForExtension 等价 + 本地文件系统消毒扩展(控制字符剔除 / Windows 非法字符替换 / 尾随点空格剔除 / 纯点名 remote-media 回退 / 截断保扩展名)—— Windows 桌面形态的诚实必要项, openclaw 无此面。
- 唯一临时目录 + wx 独占创建: 并发下载同名文件零碰撞; 失败路径 rmSync 尽力清理, 与 FfmpegMedia removeFileQuietly 同纪律。

## 四 设计与实现

1. 新内核 electron/core/media/RemoteMedia.ts(LF, 新增):
   - 常量: MEDIA_REMOTE_TIMEOUT_MS = 30s; MEDIA_REMOTE_MAX_FILENAME_LENGTH = 128。
   - isRemoteMediaUrl: http/https 协议守卫(trim 后 URL 解析; file:/data:/ftp:/畸形/非字符串一律 false)。
   - deriveRemoteMediaFileName: pathname basename → percent 解码(畸形保留原文) → 消毒 → 扩展名处理(URL 有扩展名截断保扩展; 无扩展名按 contentType 12 类映射推导; 空/纯点名 remote-media 回退)。
   - loadRemoteMedia: 参数守卫(maxBytes/timeoutMs 正有限数) → fetch(AbortSignal 超时, unref) → !ok → HTTP <status> 报错 → body 缺位报错 → mkdirSync 唯一 nw-remote-<ts>-<pid>-<seq> 目录 → openSync wx → for await 逐 chunk 累计(超 maxBytes 即断) → 空 body 报错 → 成功返回 { filePath, fileName, contentType, sizeBytes }; 任何失败 → removeDirQuietly + abort 态转 timed out 明确报错。
   - DI 缝: RemoteMediaFetch(url, { signal }) 结构兼容原生 Response; 缺省原生 fetch; 契约须尊重 AbortSignal(如实声明)。
2. FileTransferManager(LF):
   - UploadArgs.mediaUrl 增补; filePath 与 mediaUrl 二选一契约文档化(filePath 非空 → 本地面既有纪律不变; 空串 + mediaUrl → 远程面; 皆空 → attachment source required 诚实报错)。
   - uploadToIM 媒体源解析: 远程面以 PLATFORM_LIMITS[platform] 为 maxBytes 下载至临时目录 → effectiveArgs 走既有管线(图片/语音/视频路由, 转码, 封面, 时长探测全部天然复用); 协议不符/下载失败 ok:false 诚实回报不抛。
   - 既有管线原样抽出 uploadWithResolvedSource(行为同构声明); finally removeRemoteMediaDirQuietly 临时目录清理。
3. AttachDelivery(CRLF):
   - deliverAttachment 统一编排 helper: 远程 URL 面(isRemoteMediaUrl → filePath 空串 + mediaUrl 透传)与本地根守卫面(既有纪律)单代码路径; 首投与重投两面共用 —— AttachAutoRetry(inc-330)自动受益; 日志措辞按面前缀参数化保持逐字等价。
   - 头注释安全纪律增补远程面条目(张数封顶与平台上限约束如实声明)。
4. IPC/preload: fileChannels.uploadToIm 参数类型 += mediaUrl 透传(electron/ipc/file.ts + electron/preload/api/tasks.ts); 无新增通道, IPC invoke 通道仍 307。

## 五 偏离与如实声明

- openclaw loadWebMedia 兼办 file:// 与 mediaLocalRoots 本地面; 本方内核仅 http/https —— 本地文件另有 AttachDelivery 根守卫面, 不重复造键。
- openclaw mediaBuffer 内存面未做: 本方管线为文件路径版(与 FfmpegMedia 同纪律, 避免大媒体双份缓冲); 挂账。
- 优先级口径: openclaw mediaBuffer 优先 mediaUrl; 本方 filePath 优先 mediaUrl —— 语义同构(显式本地面优先)。
- fetchImpl 契约须尊重 AbortSignal: 原生 fetch 天然满足; 单测 fake 缝显式接线 abort(超时用例证明)。
- 远程 URL 面不受根守卫约束: 提示注入仍可诱导外发 web 内容, 受 ATTACH_MAX_PER_MESSAGE(3)与平台尺寸上限约束 —— 与 openclaw 同构, 如实声明。
- contentType 不可信: 扩展名推导仅路由友好命名; 飞书出站路由仍以文件头部嗅探(isOggOpusAudio)为最终口径, 不伪造。
- 重定向: 未显式声明 redirect 选项, 原生 fetch 默认 follow(openclaw buildOutboundMediaLoadOptions 亦未显式, 同缺省)。
- 下载阶段不回报 onProgress(下载完成后从 1 起跳); 挂账。

## 六 测试

- 新增 tests/unit/remote-media.test.ts 18 例: 协议守卫 2 例(http/https 通过与修剪 / 非 http 与畸形与非字符串拒绝); 文件名推导 6 例(basename 查询片段剥离 / percent 解码与畸形保留 / contentType 推导与不造扩展名 / 纯点名回退 / 非法字符与控制字符 / 超长截断保扩展名); 流式下载 10 例(成功拼接归一命名 / contentType 去参数 / DI 缝收 URL 与 signal / 协议守卫不建目录 / 非法 maxBytes 与 timeoutMs / HTTP 404 清理 / body 缺位 / 空 body 清理 / 超限清理与恰达上限 / 超时 abort 转明确报错清理)。
- FileTransferManager.test.ts +5 例: E2E(本地 mock 服务真实下载 → telegram 上传管线 → multipart 含推导文件名与字节 → 临时目录计数清理断言); 非 http 协议拒绝; 皆空诚实报错; 不可达 ok:false; filePath 非空优先(mediaUrl 忽略)。
- attach-delivery.test.ts +4 例: URL 透传(filePath 空串 + mediaUrl trim 保序); 非 http 协议根守卫拒绝不触上传; 本地+远程混合(双面对各走各的 + apiBaseUrl 透传); 远程失败 error 透传。
- attach-delivery-ledger.test.ts +1 例: 远程 URL 失败附件重投 → mediaUrl 面(根守卫不触发, kind resubmitted)。
- 定向 4 文件 82/82 通过; 门禁: eslint 改动 9 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest tests/unit 7517 passed, 0 failed, 16 skipped, 500 文件, 时长 484.87s。

## 七 Backlog 增量

- 继续挂账: 理解卸载体系; 音频转写; 视频抽帧(理解面); 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时。
- 本轮新增挂账: mediaBuffer 内存面(agent runtime 直接供 buffer 时); 下载进度 onProgress 接入; 重定向策略显式声明面; 远程面下载尺寸与通道粒度配置化。
