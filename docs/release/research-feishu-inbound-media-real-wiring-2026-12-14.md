# inc-322 调研报告 —— 飞书入站媒体真实接线(tenant_access_token + 持久化目录 + 落盘)

日期: 2026-12-14
迭代: inc-322
主题: 入站媒体管道二期 —— openclaw client.ts 凭证缓存 + media.ts saveMessageResourceFeishu + bot-content.ts 逐资源降级融合等价

## 一 问题与动机

- inc-321 交付了键事实入站与可注入下载接缝, 但接缝无真实实现 —— 媒体消息只能以键事实入台账, 无本地路径, 消息查看器与理解 runner 无法消费媒体本体。
- openclaw resolveFeishuMediaList 为等待式下载(其走长连接无 3 秒约束); 我方为 HTTP 回调端点, 有 3 秒应答纪律 —— 需要不阻塞应答的异步下载面设计。
- 本轮融合三件真实接线: 凭证铸造(client.ts clientCache 凭证纪律) + 下载编排(saveMessageResourceFeishu REST 等价) + 落盘(media-store 根守卫等价)。

## 二 活体取证

- 本轮新增取证(api.github.com contents 活体实取, 归档 .tmp-build-logs):
  · inc322-openclaw-feishu-client.ts(14167B): createFeishuClient —— clientCache 以 appId/appSecret/domain/httpTimeoutMs 全字段核对, 不一致 → 重建客户端(凭证变更即失效); resolveSdkDomain: domain lark → Lark.Domain.Lark 否则 Feishu(双域同构, inc-251 已融合); tenant_access_token 由 SDK 内部持有(internal 端点铸造 + expire)。
  · inc322-openclaw-feishu-media-chunk-idle.ts(2009B): saveMediaStreamWithIdleTimeout —— 逐 chunk 空闲超时(raceWithTimeout), 停滞 → FeishuInboundMediaTimeoutError 并销毁流; saveMediaStream 流式 maxBytes 强制(inbound 方向)。
- 既有取证复用: inc321-openclaw-feishu-media.ts(22305B) messageResource.get REST 语义 = GET /open-apis/im/v1/messages/{message_id}/resources/{file_key}?type={image|file|media}, Bearer 鉴权; 502 file → media 重试已融合 FeishuMedia.downloadFeishuMessageResource。

## 三 行业交叉参照

- 凭证刷新窗口: 我方 FeishuChannel.getAccessToken 既有 60s 提前刷新纪律 —— 本轮入站媒体 store 沿用同口径(不另造语义)。
- 大小上限: 30MB 缺省 —— 对齐我方 FileTransferManager PLATFORM_LIMITS[im-feishu] 与 openclaw FEISHU_MAX_FILE_UPLOAD_BYTES 量级(入站下载侧 openclaw 无上限常量, 我方取上传侧量级为保守缺省, 可注入覆盖)。
- 落盘根守卫: openclaw writeExternalFileWithinRoot(写限定根内) ↔ 我方 messageId 与文件名均经外部键守卫(无斜杠/控制符/..), 路径构造性限定在根内 —— 等价语义不同实现, 如实声明。

## 四 设计与实现

1. 新模块 electron/channel/FeishuInboundMediaStore.ts: getAccessToken(缓存 + 60s 提前刷新 + appId 变更失效 + 并发去重 + 铸造失败 null 不抛); createFetcher(Bearer + 120s AbortController + Content-Length 预检早拒 + HTTP 错误 reject 附 status); saveResource(mediaRoot/<messageId>/<序号>-<文件名守卫>; 守卫失败 → 序号兜底名不编造; 同 messageId 重投同名覆写幂等); resolveResources(messageId 守卫 → token → resolveFeishuMediaFactsFromKeys 逐资源下载 + 落盘; 任一失败降级键事实不抛)。域: feishu → open.feishu.cn / lark → open.larksuite.com(双域同构)。
2. FeishuMedia.ts 扩展: resolveFeishuMediaFactWithFallback(单事实编排: 无键 → 原样; 下载/落盘失败 → 原样) + resolveFeishuMediaFactsFromKeys(facts 基编排: type 推导 kind image → image 其余 → file; 502 重试随之生效); resolveFeishuMediaFacts 重构复用同一编排(行为不变, 既有测试钉死)。
3. FeishuCallbackServer: resolveMedia 可选钩子 —— pushMessage 成功并应答后 fire-and-forget 触发(3 秒纪律); 钩子失败仅告警不影响 200; 缺位 = inc-321 键事实语义不变。
4. bootstrap: createInboundMediaResolver 工厂(im-feishu/im-lark 双实例接线; 凭证活读 IMConfigStore 热重载跟随); 下载成功 → 就地回写 message.media(台账同引用 —— 消息查看器可见)+ 发布 im:message:media-updated 事件; providerMessageId 缺位/下载失败 → 键事实保留。
5. main.ts: setInboundMediaRoot(userData/media/feishu-inbound) —— setPath userData 纪律之后, initChannels 之前注入。

## 五 偏离与如实声明

- openclaw 为等待式下载(长连接无 3 秒约束); 我方为推送后异步下载(fire-and-forget) —— HTTP 回调 3 秒纪律偏离, 下载结果经台账同引用回写 + im:message:media-updated 事件送达消费面。
- Buffer 基 fetcher(Content-Length 预检 + 120s abort) vs openclaw 流式 + 逐 chunk 空闲超时 —— 延续 inc-321 声明; 流式化挂账 backlog。
- 凭证缓存失效 = appId 核对 vs openclaw clientCache 全字段核对(我方无 proxy/timeout 配置字段, 以 appId 为凭证变更判据)。
- 落盘命名 = 序号前缀 + 外部键守卫 vs openclaw media-store SDK 内部命名; 守卫失败 → 序号兜底名(不编造文件名)。
- 消息查看器 UI 尚未消费 im:message:media-updated 事件(事件先行发布, UI 消费面挂账) —— 不编造已消费。
- 理解 runner 消费面仍挂账(纯媒体消息进 agent 循环为下一迭代)。

## 六 测试

- 新文件 tests/unit/feishu-inbound-media-store.test.ts +17 例: token 铸造 6 例(成功缓存/code!=0/HTTP !ok/凭证缺位不请求/appId 变更重铸/并发去重/expire 提前刷新) + resolveResources 11 例(messageId 缺位/无效降级/token 失败降级/空事实原样/成功 URL+Authorization+type 参数+落盘内容/序号前缀+中文文件名/守卫失败兜底名/Content-Length 早拒/HTTP 错误降级/502 media 重试/lark 域)+ maxBytes 常量钉死。
- tests/unit/feishu-media.test.ts +6 例: facts 基编排(type 推导四态/成功 path+contentType/fetch 失败降级/save 失败降级/无键不下载/502 重试随编排生效)。
- tests/unit/feishu-callback-server.test.ts +5 例: resolveMedia 钩子(媒体消息异步触发 + 200/同步抛错不影响/异步拒绝不影响/text 不触发/无钩子行为不变)。
- 定向(feishu-inbound-media-store + feishu-media + feishu-callback-server + feishu-post-content + feishu-mention-normalization)174 例全绿; 首轮 1 败为测试 stub 路由异步未 await(测试侧修正), 实现面零修正。
- 三道门禁: eslint 改动 8 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7341 passed, 0 failed, 16 skipped, 489 文件, 时长 476.45s

## 七 Backlog 增量

- 消息查看器 UI 消费 im:message:media-updated + 媒体路径渲染(图片预览/文件查看); InboundBridge 媒体消费面 + 理解 runner(纯媒体消息进 agent 循环); openclaw 出站媒体面 sendMediaFeishu(取证在手); 下载流式化(Buffer → 流 + 空闲超时); isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对与 chatId 回落; listPinnedMessages limit 契约扩展; 落盘防抖; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem created_by/created 第二时刻源。
