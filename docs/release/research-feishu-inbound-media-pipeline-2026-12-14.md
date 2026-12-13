# inc-321 调研报告 —— 飞书入站媒体管道第一期(媒体事实入站 + post 附件收集 + 下载编排接缝)

日期: 2026-12-14
迭代: inc-321
主题: 飞书入站媒体缺口填补 —— openclaw resolveFeishuMediaList/saveMessageResourceFeishu/外部键守卫族融合等价

## 一 问题与动机

- ChannelMessage.attachments 是占位字段(仅 webhook 透传), InboundBridge 对空 cleanContent 消息直接丢弃 —— 图片/文件/语音/视频消息在入站面完全丢失, 用户视角即 静默失联。
- openclaw extensions/feishu 具有 resolveFeishuMediaList(白名单收集)/saveMessageResourceFeishu(资源下载与 disposition 解码)/外部键守卫(external-keys)三件套, 本轮融合等价补缺第一期(键事实 + 下载编排接缝)。
- 本地盘点定位真实消费面: 消息查看器(IMMessageStore 台账)对放行消息一律入账, IMSecurityManager 对 text 宽容(text ?? 空串) —— 媒体事实入台账不是死信, 是查看器可见的真实事实; 理解 runner 消费面挂账 inc-322。

## 二 活体取证

- 本轮新增取证(api.github.com contents 活体实取, 归档 .tmp-build-logs):
  · inc321-openclaw-feishu-bot-content.ts(5662B): resolveFeishuMediaList 白名单(image/file/audio/video/media), post 内嵌资源按 kind:key 去重, 无键资源 [{kind}] 降级保留。
  · inc321-openclaw-feishu-media.ts(22305B): saveMessageResourceFeishu 下载编排(Content-Disposition 解码/UTF-8 RFC5987 扩展参数/502 file 端点 → media 端点重试/120s 超时); 后半含出站 sendMediaFeishu(上传 + 类型路由 + 音频转码 + 视频封面) —— inc-322+ 出站面取证已在手。
  · inc321-openclaw-feishu-external-keys.ts(372B): 外部键守卫 —— trim + 禁 .. + 禁控制字符与斜杠 + 长度上限 512。
  · inc321-openclaw-channel-inbound-roots.ts(4483B): 入站根与资源落盘目录结构背景参照。

## 三 行业交叉参照

- 媒体类型白名单与 openclaw 同字符集(image/file/audio/video/media); kind 映射: image → image, video 与 media → video, 其余 → document(openclaw resolveFeishuMediaList 语义)。
- 资源键解析: image 类型取 image_key; video/media 取 file_key 回落 image_key; 其余取 file_key —— openclaw 等价。
- 下载失败端点回落语义: 502 时 file 端点重试 media 端点(openclaw saveMessageResourceFeishu 等价), 重试仍败保留原错误。
- 文件名解码: Content-Disposition filename 优先, 其次 RFC5987 UTF-8 扩展参数, 再 latin-1 头还原 UTF-8(openclaw 同族语义); 键守卫 trim 后校验(openclaw external-keys 等价, 我方 trim 为如实偏离, 见五)。

## 四 设计与实现

1. 新模块 electron/channel/FeishuExternalKey.ts: FEISHU_EXTERNAL_KEY_PATTERN + normalizeFeishuExternalKey(openclaw external-keys 等价: trim + 禁 .. + 禁控制字符与斜杠 + 长度 512 上限, 无效返回 undefined 不抛)。
2. 新模块 electron/channel/FeishuMedia.ts: resolveFeishuMediaKind(image/document/audio/video, 缺省 document)/parseFeishuMediaResource(类型分键 + fileName trim)/recoverUtf8FileNameFromLatin1Header/decodeContentDispositionFileName/readHeaderValue/readHttpStatusFromError/downloadFeishuMessageResource(无效键抛, maxBytes 超限抛, 502 file → media 重试, 重试失败抛原错误, 可注入 fetcher 接缝)/collectFeishuMediaResources(白名单 + post kind:key 去重 + 无键 [{kind}] 降级)/resolveFeishuMediaKeyFacts(同步键事实, 本轮接线路面)/resolveFeishuMediaFacts(异步: download 接缝 {fetcher, messageId, maxBytes, save}, 成功 → path + contentType, 失败 → 键事实保留)。
3. electron/channel/FeishuPostContent.ts 扩展: FeishuPostAttachment {kind, key, fileName?, origin?}; renderPostElement img/media 元素收集(键守卫); appendTopLevelPostFiles 顶层 files 收集(is_folder 跳过 + 同键去重); parseFeishuPostContent 所有返回点带 attachments(payload.files + 内嵌解析双源); 头注释偏离声明同步更新。
4. electron/contracts/types.ts: InboundMediaInfo {kind, key?, fileName?, path?, contentType?} + ChannelMessage.media 可选字段(subject 与 attachments 之间) —— 媒体事实成为入站契约一等公民。
5. electron/channel/vendor/FeishuCallbackServer.ts: DIRECT_MEDIA_MESSAGE_TYPES(image/file/audio/video/media) + isDirectMedia 分支; mediaFacts(isDirectMedia 或 post 附件事实); 放行结果 text 字段条件化 + media 字段; 其余类型诚实保持 ignored。

## 五 偏离与如实声明

- fetcher 接缝为 Buffer 基(fetch 响应一次性读体 + maxBytes 上限) vs openclaw 流式读取 + 空闲超时 —— 第一期以可注入接缝换取纯函数可测性, 流式化挂账 inc-322 下载接线。
- 落盘面为 save 接缝注入(调用方提供) vs openclaw media-store roots 目录族 —— 真实落盘目录与 tenant_access_token 鉴权接线挂账 inc-322。
- 下载失败保留键事实(key 字段存活) vs openclaw 仅 kind —— 我方多保留可追溯性(重试与查看器可见), 如实声明。
- fileName 统一 trim(openclaw 取原值) —— 防尾随空白污染台账, 如实声明。
- mentionedOpenIds 仍不收集(延续 inc-320 声明: 消费面 = 出站 at 渲染, 挂账)。
- 下载侧真实接线本轮不做(bootstrap 真实 fetcher + 媒体持久化目录), 挂账 inc-322 —— 本轮交付为键事实入站 + 编排接缝, 不编造未接线的落盘路径。

## 六 测试

- 新文件 tests/unit/feishu-media.test.ts +27 例: 键守卫(trim/禁 .. /禁控制字符与斜杠/长度上限/无效降级)/类型映射四态 + 缺省/资源解析(image 取 image_key; video media 取 file_key 回落 image_key; 其余取 file_key)/disposition 解码(plain filename + RFC5987 UTF-8 扩展参数 + 坏编码回落)/响应头读取(大小写不敏感)/响应错误状态提取/下载编排七例(无效键抛 + maxBytes 超限抛 + 502 file → media 重试 + 重试失败抛原错误 + 成功 path contentType + fetcher 缺省)/资源清单(post kind:key 去重 + kind 映射 image → image + 顶层 → document + 内嵌文件 → video)/resolveFeishuMediaFacts 三态(成功 + 失败键事实保留 + 无 download 接缝)。
- tests/unit/feishu-post-content.test.ts 尾部替换 +3 例: text + 附件事实(keys 恰为 text 与 attachments; img 收集; at 渲染转义钉死)/media + 顶层 files 收集(is_folder 跳过 + 同键去重)/键守卫拒绝 + 坏 JSON 回落。
- tests/unit/feishu-callback-server.test.ts: inc-320 时代 image ignored 旧测试改为 system 类型(诚实反映 inc-321 行为变更: image 改走媒体事实入站); 新 describe inc-321 直连媒体类型媒体事实入站 +6 例(image → 媒体事实 + 群回复目标 oc_1 / file → document + file_name / audio video media 映射(eventId 各异防去重) / image 坏 content → [{kind}] 降级 / post 内嵌 img → text + media / post 无附件 → 无 media 字段); sticker 仍 ignored 例保留(媒体白名单外诚实缺位)。
- 定向(feishu-media + feishu-post-content + feishu-callback-server + feishu-mention-normalization)146 例全绿; 首轮两败均测试侧修正(at 转义期望串反斜杠单双; image ignored 旧测试未随行为更新), 实现面零修正。
- 三道门禁: eslint 改动 8 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7313 passed, 0 failed, 16 skipped, 488 文件, 时长 475.40s

## 七 Backlog 增量

- 下载侧真实接线(bootstrap 真实 fetcher: tenant_access_token + 媒体持久化目录 + save 落盘); InboundBridge 媒体消费面 + 理解 runner(纯媒体消息进 agent 循环); openclaw 出站媒体面(sendMediaFeishu 上传 + 类型路由 + 音频转码 + 视频封面, 取证已在手); isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对与 chatId 回落; listPinnedMessages limit 契约扩展; 落盘防抖; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem created_by/created 第二时刻源。
