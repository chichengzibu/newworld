# 调研报告: 理解卸载体系 —— 入站媒体理解卸载与原生视觉优先(inc-342)

日期: 2026-12-14
迭代: inc-342
主题: 对标 openclaw 媒体理解卸载纪律(原生视觉优先 + 卸载覆盖 + 保守封顶 + 诚实降级), 融合为本地优先的入站媒体理解面: 内联上限内图片原图直达主模型, 超上限已下载图片经独立视觉模型描述为理解文本, 未配置视觉时诚实降级。

## 一 问题与动机

- inc-324/325 挂账兑现: openclaw 把媒体理解作为独立子系统(provider registry + capability 匹配 + 附件选择/处置 + 缓存 + 自动模型路由); 本方 inc-324 仅落地事实行 + 内联图片直达(上限 2) —— 超出上限的图片只能以事实行(kind/标签/下载状态)表达, 模型无法理解其内容, 是理解盲区与信息丢失面。
- openclaw 纪律(取证 inc324-openclaw-media-understanding-doc.md): 原生视觉优先 —— 主模型原生支持视觉时跳过摘要块, 原图直接入模; 卸载覆盖 —— 主模型 text-only 或图片超内联上限时, 附件不丢失而保留为卸载引用, 由配置的 image model 继续检查; image maxChars 500 / timeoutSeconds 60 / attachments policy maxAttachments —— 保守封顶。
- 用户价值: 用户在 IM 发多张图片(>2)时, 第 3 张起不再失明 —— 经视觉模型描述后并入理解行, 助手可如实转述; 未配置视觉模型时诚实降级(不编造), 事实行兜底。这是 codex / openclaw 等平台的卸载覆盖体验, 本方缺位即差距。

## 二 取证

归档于 .tmp-build-logs/(既有归档复用, 无新增抓取):

- inc324-openclaw-media-understanding-doc.md: openclaw 媒体理解子系统文档。原生视觉 skip 纪律: 主图像模型原生支持视觉时跳过摘要块, 原图直接入模。卸载引用纪律: 图片附件保留为卸载引用, 配置的 image model 仍可检查而非丢失附件。保守封顶: image maxChars 500 / timeoutSeconds 60; attachments policy maxAttachments。
- inc324-openclaw-media-understanding-runner.ts(24604B): 独立理解 runner(provider registry + capability 匹配 + 缓存 + 自动路由) —— 体量远超本轮; 本轮融合其纪律(原生视觉优先 + 卸载覆盖 + 诚实降级), 非其架构。
- inc324-openclaw-agent-turn-attachments.ts(5668B): 纯媒体消息照常分派; 图片 base64 进 agent turn; 10MB 上限 + 1s 读取超时; mime 必须 image/* —— 本方复用 InboundMediaReader 白名单与 5MB 上限(更严, 如实声明)。
- 本方既有面: InboundMediaUnderstanding(inc-324 事实行 + collectInboundReplyImages 内联上限 2); InboundMediaReader(root 守卫 → 扩展名白名单 → 尺寸上限 → dataUrl, 拒绝形态 success:false 不抛); LlmClient.visionComplete(视觉模型单轮描述, 复用 chat 管线, 行 215); visionSettings(显式视觉 provider+model 配置 + hasVisionConfig 门控)。

## 三 行业交叉参照

- 原生视觉优先: openclaw native vision skip ↔ codex / claude 图片直入 —— 与本方内联上限内图片原图直达主模型同一纪律族; 原图信息量远高于任何描述, 描述只是超上限面的兜底。
- 卸载覆盖而非丢弃: openclaw offloaded refs ↔ 本方卸载候选 —— 附件的理解价值被保留而非丢失; 诚实降级纪律同构(失败/超时/空描述跳过, 事实行兜底, 永不编造)。
- 保守封顶: maxChars 500 / 超时 60s / 封顶 3 张 —— 与 ATTACH_MAX_PER_MESSAGE, INBOUND_REPLY_IMAGE_MAX_COUNT 同纪律族(token/上下文爆炸防护); 超时为逐项 Promise.race, 单张慢图不挂起整批。
- 零双读: split 对每图恰读一次(内联/卸载共用读取结果) —— 与 FTM 单读单用同一工程通识; 双读浪费 IO 且引入不一致面。
- 门控比 openclaw 更严: hasVisionConfig 显式配置视觉模型才执行卸载 —— openclaw text-only primary 卸载默认路由由文本 provider 兼任描述, 存在幻觉风险; 本方选择不强制(如实声明)。

## 四 设计与实现

1. 新 electron/channel/InboundMediaOffload.ts(LF, 新增):
   - 常量: INBOUND_MEDIA_OFFLOAD_MAX_COUNT = 3(openclaw maxAttachments 同纪律); INBOUND_MEDIA_OFFLOAD_TIMEOUT_MS = 60s(openclaw timeoutSeconds 60 等价); INBOUND_MEDIA_OFFLOAD_MAX_CHARS = 500(openclaw image maxChars 500 等价)。
   - splitInboundImages 单读单遍分拆: root 守卫必填(不放任 cwd); 仅 kind image 且 path 非空; read 注入缝(单测 DI); 前 inlineLimit 张可读图(clamp 至 INBOUND_REPLY_IMAGE_MAX_COUNT 2) → inline; 其余 → 卸载候选(label 经 mediaFactLabel + dataUrl); 读取失败诚实跳过不占额; 卸载封顶 3 且提前退出(6 图只读 5 次)。
   - offloadInboundImageDescriptions 逐项卸载描述: describeImage 缝(单测 DI, 生产接线 visionComplete); 逐项 Promise.race 超时(超时 reject, timer 清理); 抛错/超时/空描述 → 诚实跳过永不编造; maxChars 截断; maxCount 封顶 3; 不抛(调用方拿到的永远是可用结果)。
   - formatInboundMediaUnderstanding 理解行文本化: 结果 → [入站媒体理解] 图片 a.png: 描述 / ...; 空结果/空 → 空串(诚实不编造); label 回落 未知资源。
2. InboundMediaUnderstanding.ts: mediaFactLabel 改导出(卸载模块复用, 挂 inc-342 注释); collectInboundReplyImages 原样保留(inc-324 测试钉; 生产断流, 清理评估挂账)。
3. LlmReplyGenerator.ts(CRLF):
   - 生成主体接线 split: 内联原图经 LlmMessage.images 直达主模型(原生视觉优先, 零回归); split.offload 非空且 hasVisionConfig() → LlmClient.visionComplete 逐项描述(prompt 要求客观描述主体/文字/场景, 禁编造无法确认细节; maxTokens 512; provider/model 条件展开 —— 未配置视觉时跟随激活 provider)。
   - textParts = [cleanContent, factsText, understandingText] 三路并入; SYSTEM_PROMPT 增卸载理解行语义: 视觉模型生成, 非原图直读; 可如实转述作为辅助理解, 不得冒充对原图的直接观察。
4. hasVisionConfig 门控(本方融合点): 显式配置视觉 provider+model 才执行卸载 —— 防 text-only 主模型被强制产出幻觉描述(openclaw 显式 image model 条目同构)。

## 五 偏离与如实声明

- openclaw 理解子系统为独立 runner(provider registry + capability 匹配 + 缓存 + 自动路由); 本轮为纪律融合(原生视觉优先 / 卸载覆盖 / 保守封顶 / 诚实降级), 非架构引入 —— 缓存面与自动路由面挂账。
- hasVisionConfig 门控严于 openclaw text-only primary 卸载默认路径: 未配置视觉时本方不强制文本 provider 兼任描述(幻觉风险 > 信息收益); 事实行仍完整覆盖信息面(kind/标签/下载状态)。
- collectInboundReplyImages(inc-324)生产断流: 生成侧已改走 splitInboundImages; 函数与测试保留(公开面兼容); 清理评估挂账。
- historyContext 路径不含理解行: 与 factsText 同口径(inc-278 historyContext 由桥接侧构造, 生成侧不二次拼接) —— 卸载理解仅覆盖信封路径; 历史面挂账。
- 音频转写 / 视频抽帧执行器挂账: 本轮仅覆盖图片面; 音频/视频媒体以事实行诚实表达(待下载), 不编造理解面。
- 卸载描述非原图直读: 系统提示显式声明该语义, 模型不得冒充直接观察 —— 诚实纪律延伸至提示词治理。
- 视觉读取超时: visionComplete 复用 chat 超时口径; 卸载面另有逐项 60s race 守卫(双保险)。

## 六 测试

- 新增 tests/unit/inbound-media-offload.test.ts 15 例: 常量 1 例(封顶 3 / 超时 60s / 500 字); splitInboundImages 5 例(root 缺位/非数组双空 / 4 图内联 2 卸载 2 零双读 / 读取失败不占额 / 非图片缺 path 空白 path 非对象忽略 / inlineLimit 钳制与 offloadLimit 封顶提前退出); offloadInboundImageDescriptions 6 例(成功路径 / 抛错跳过 / 逐项超时跳过 / 空描述跳过 / maxChars 截断与 maxCount 封顶 / 非数组无效项空 dataUrl 缺 label 回落); formatInboundMediaUnderstanding 3 例(前缀与 / 连接 / 空非数组全无效空串 / 缺 label 回落 未知资源)。
- llm-reply-generator.test.ts +4 例(LG-7): 超上限图片 → 理解行 + 内联直达 + 视觉恰 1 次 / 视觉未配置 → 不卸载不生成理解行 / 卸载失败 → 诚实跳过主回复不受影响 / 系统提示声明卸载语义。
- 定向 3 文件 42/42 通过; 门禁: eslint 改动 5 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest tests/unit 7536 passed, 0 failed, 16 skipped, 501 文件, 时长 488.73s。

## 七 Backlog 增量

- 继续挂账: 音频转写; 视频抽帧(理解面); 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明。
- 本轮新增挂账: 理解缓存面(同图同描述, openclaw 缓存等价); 理解自动路由面(capability 匹配, openclaw runner 等价); 历史面理解行覆盖(historyContext 路径); collectInboundReplyImages 生产断流清理评估; 卸载封顶/超时配置化; 多图描述批量面(单次视觉调用多图, openclaw 批量等价)。
