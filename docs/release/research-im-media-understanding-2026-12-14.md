# inc-324 调研报告 —— 入站媒体理解面(纯媒体消息进理解循环 + 图片原生视觉路径)

日期: 2026-12-14
迭代: inc-324
主题: InboundBridge 媒体消费面 —— 纯媒体消息不再丢弃, 媒体事实行进理解提示, 已下载图片走 LlmMessage.images 视觉路径

## 一 问题与动机

- inc-321/322 交付了媒体事实入站与下载落盘, inc-323 交付了查看器消费面, 但理解链路有断点: InboundBridge.handle 在 cleanContent 为空时直接 return —— 用户发一张图片, 智能体毫无反应。
- 媒体事实只存在于台账契约(ChannelMessage.media), 回复生成器(LlmReplyGenerator)只见文本 —— 媒体对理解不可见。
- 项目已有完整多模态 LLM 链路(electron/llm/multimodal.ts: LlmMessage.images → toOpenAiMessages/toAnthropicParts, 四适配器统一), 缺的只是入站侧接线。

## 二 活体取证

- 本轮新增取证(api.github.com contents 活体实取, 归档 .tmp-build-logs):
  · inc324-openclaw-media-understanding-runner.ts(24604B): openclaw 媒体理解为独立子系统 —— provider registry + capability 匹配(matchesImageEntryCapability)+ 附件选择/处置(createAttachmentDispositions/selectAttachments)+ 缓存(MediaAttachmentCache)+ 自动模型路由(resolveAutoImageModel)。体量远超单轮生成器范畴 —— 理解卸载体系挂账 backlog。
  · inc324-openclaw-agent-turn-attachments.ts(5668B): 纯媒体消息照常分派(hasInboundMedia 判定, 无文本不拦截); 图片附件 → base64 { mediaType, data } 进 agent turn; AGENT_TURN_ATTACHMENT_MAX_BYTES 10MB + AGENT_TURN_ATTACHMENT_TIMEOUT_MS 1s; mime 必须 image/* 前缀才入视觉。
  · inc324-openclaw-harness-messaging-media.ts(2366B): 媒体键别名归一采集(media/mediaUrl/path/fileUrl/imageUrl 等多键) —— 我方契约单键 media(inc-321 定型), 无多键归一需求, 如实声明。
  · inc324-openclaw-media-understanding-doc.md(36403B): 媒体理解设计文档(vision-channel-offload 场景族) —— 能力路由/回落链参照。

## 三 行业交叉参照

- 分派纪律: openclaw hasInboundMedia 使纯媒体消息不拦截 —— 本方同口径(文本或媒体事实行任一非空即分派)。
- 视觉交付: openclaw agent-turn 为 base64 { mediaType, data }; 本项目 multimodal.ts 已定型 dataUrl 形态(LlmMessage.images), 沿用不造新形态。
- 守卫量级: openclaw 10MB/张 + 1s 超时 vs 本方复用 InboundMediaReader 5MB 上限 + 白名单(inc-323 纪律) —— 更严, 如实声明; 超时守卫挂账(读取为本地文件, 无网络面)。
- 张数纪律: openclaw 逐张经理解 runner 调度无单消息封顶; 本方主模型直达保守封顶 2 张/消息(INBOUND_REPLY_IMAGE_MAX_COUNT, 防 token/上下文爆炸)。

## 四 设计与实现

1. 新模块 electron/channel/InboundMediaUnderstanding.ts: describeInboundMediaFacts(媒体事实 → [入站媒体] 种类 标签(状态) 事实行; 空/非数组 → 空串诚实); collectInboundReplyImages(root 必填 + 仅 image 且有 path + 读取失败诚实跳过 + 张数封顶; read 可注入)。
2. InboundBridge: cleanContent 空但有媒体事实 → 照常分派(openclaw hasInboundMedia 等价); ReplyContext 新增 media 透传; 群历史两处记录 body 以事实行兜底(不留空条目); 无文本无媒体保持丢弃。
3. LlmReplyGenerator: createLlmReplyGenerator({ mediaRoot }) 惰性媒体根; 用户内容 = historyContext 优先, 否则 信封 + 文本 + 事实行(空白过滤拼接, 向后兼容逐字节等价); 已下载图片 → LlmMessage.images 视觉路径; 系统提示新增媒体事实行与图片语义声明(不编造图片内容纪律)。
4. bootstrap 接线: createLlmReplyGenerator({ mediaRoot: resolveInboundMediaRoot })(setInboundMediaRoot 注入后生效)。
5. contracts/types.ts media 字段注释如实更新(inc-322 挂账 → inc-324 已消费)。

## 五 偏离与如实声明

- openclaw 理解卸载为独立子系统(能力路由 + 专用视觉模型 + 处置留痕); 本方以主模型原生视觉直达 —— 用户所选模型非视觉时错误经既有失败提示面上报(不静默吞); 理解卸载/音频转写/视频抽帧挂账 backlog。
- 张数封顶 2/消息(openclaw 无此封顶, 其经 runner 逐张调度); 保守常量, 配置化挂账。
- 5MB/张上限与 svg 排除沿用 inc-323 reader 纪律(严于 openclaw 10MB); 本地文件读取无超时守卫(openclaw 1s 超时为网络读取面)。
- 群门控纪律不变: 纯媒体群消息在 requireMention=true 时仍被门控(媒体无提及证据, 保守如实)。
- 单轮生成器直连 multimodal 链路; 完整 agent 循环(工具/会话绑定)接线仍按既有架构决策不入 IM 面(LlmReplyGenerator 头注释纪律)。

## 六 测试

- 新文件 tests/unit/inbound-media-understanding.test.ts +9 例: 事实行(空诚实/单事实/多事实连接与回落链/空白 path 待下载)+ 视觉采集(root 必填/非图片与缺 path 跳过/读取失败跳过/张数封顶与显式封顶/非数组安全)。
- tests/unit/inbound-bridge.test.ts +4 例: 纯媒体分派(ctx.media 透传 + 正常回复)/文本+媒体并存/无文本无媒体保持丢弃/群历史 body 事实行兜底。
- tests/unit/llm-reply-generator.test.ts +4 例: 事实行并入用户内容 + root 缺位不附图/纯媒体内容即事实行/真实临时 png 经 mediaRoot 送达 dataUrl 视觉/系统提示语义声明。
- 定向 90 例全绿(首轮通过; eslint 首轮 1 警告为模块未用 type import, 删除后归零)。
- 三道门禁: eslint 改动 8 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7377 passed, 0 failed, 16 skipped, 492 文件, 时长 476.65s

## 七 Backlog 增量

- 理解卸载体系(能力路由 + 专用视觉模型, openclaw media-understanding runner 等价); 音频转写; 视频抽帧; 视觉张数/尺寸配置化; 读取超时守卫; openclaw 出站媒体面 sendMediaFeishu(取证在手); isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对与 chatId 回落; listPinnedMessages limit 契约扩展; 落盘防抖; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem created_by/created 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
