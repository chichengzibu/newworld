# inc-323 调研报告 —— 消息查看器活消费面(活桥推送 + 入站媒体渲染与根守卫内联预览)

日期: 2026-12-14
迭代: inc-323
主题: 消息查看器从静态拉取向活消费面演进 —— im:message:recorded / im:message:media-updated 活桥广播 + 媒体事实渲染 + 图片内联预览

## 一 问题与动机

- inc-321/322 交付了媒体事实入站与真实下载落盘, 并发布了 im:message:media-updated 事件, 但没有任何消费面 —— 事件发布即终点, 用户无感知。
- 消息查看器只在手动刷新/进入页面时拉取历史 —— 新消息到达与媒体落盘后界面静止, 与 竞品(openclaw UI 消息流活更新)相比缺少 活起来 的核心体感。
- 媒体消息在内容列显示为空(只有 text/subject), 媒体事实完全不可见 —— 数据在台账里, 用户看不到。

## 二 活体取证

- 本轮新增取证(api.github.com contents 活体实取, 归档 .tmp-build-logs):
  · inc323-openclaw-ui-attachment-payload-store.ts(5002B): openclaw UI 附件面 —— dataUrl ↔ blob ↔ objectURL 转换 + 尺寸守卫; 附件以 chip/缩略形态入列; 本方预览采 dataUrl 形态(img src 直用), 尺寸上限 5MB 内联(严于 openclaw blob 路径守卫, 保守取齐)。
  · inc323-openclaw-ui-message-normalizer.ts(22717B): 消息规范化附件字段消费面参照 —— 无附件不编造占位, 有附件给可扫读摘要。
- 项目内先例复用: gateway:onStatusChange 的 webContents.send 广播先例(ipc 层直推渲染端); system.ts onUpdateAvailable 的 preload onX 退订函数样式; inc-290 receipt-detail-panel 同族面板形态。

## 三 行业交叉参照

- 活更新形态: openclaw UI 为逐行增量更新(消息流 store 驱动); 本项目 IPC 面为整表拉取(messageHistory), 本轮以 300ms trailing 节流整表刷新等价活感(逐行增量需单消息推送通道, 挂账)。
- 预览安全: Electron 社区纪律 —— 渲染端不直接读盘(file:// 与 nodeIntegration 均禁), 媒体读取一律主进程守卫后以 dataUrl 交付; 根守卫 + 扩展名白名单 + 尺寸上限三道(等价 openclaw attachment payload store 的尺寸守卫语义)。
- svg 不内联: 脚本执行面风险, img src 交付亦不豁免 —— 白名单只收位图栅格格式。

## 四 设计与实现

1. 新模块 electron/channel/InboundMediaReader.ts: resolveInboundMediaPath(根守卫: resolve + 前缀, 根外/穿越/空 → undefined 不抛); mimeFromInboundMediaPath(位图扩展名白名单 → mime); readInboundMediaFile(根守卫 → 白名单 → stat isFile → 5MB 上限 → dataUrl; 拒绝形态 success:false + error 不抛)。
2. IPC: channelRegistry channelChannels 新增 readInboundMedia(channel:read-inbound-media)+ schema(request path / response dataUrl+mime+size); ipc/channel.ts handler 以 resolveInboundMediaRoot 为根调用 reader。
3. 活桥: registerChannelIpc 收尾订阅 EventBus im:message:recorded 与 im:message:media-updated → broadcastImLiveEvent 逐窗口 webContents.send(IpcServer 单次调用保证订阅唯一; 推送通道名 main 侧字面量, 仿 gateway:onStatusChange 先例)。
4. preload: channels.ts 新增 CHANNEL_READ_INBOUND_MEDIA + IM_MESSAGE_RECORDED/IM_MESSAGE_MEDIA_UPDATED 常量; agentRuntime.ts channel 域新增 readInboundMedia invoke + onMessageRecorded/onMessageMediaUpdated(返回退订函数, system.ts onUpdateAvailable 同款样式)。
5. 渲染端: 新 src/utils/inboundMediaDisplay.ts 纯函数(种类标签/事实标签回落链/下载态/可预览判定/摘要); ImManagement.vue 内容列文本优先-媒体摘要兜底-破折号诚实, 选中消息新增 入站媒体 面板(种类 tag + 标签 + 状态 + 图片预览按钮), 预览 dialog(dataUrl img); 两事件订阅 → scheduleMessageLiveReload 300ms trailing 节流整表刷新; onUnmounted 退订 + 清 timer。

## 五 偏离与如实声明

- 预览交付形态 = dataUrl(img src) vs openclaw blob + objectURL —— dataUrl 免去 revoke 生命周期管理, 5MB 上限内代价可接受; 大媒体流式化挂账。
- 内联上限 5MB(严于 openclaw 守卫量级); svg 一律不内联(白名单外)。
- 活桥同时广播 im:message:recorded(超出字面 backlog 的活力度增益 —— 新消息到达即刷新, 不止媒体落盘)。
- 节流为整表刷新而非逐行增量(无单消息 IPC 通道, 不编造增量语义); 200 条内整表刷新代价可接受。
- 推送通道(IM_MESSAGE_RECORDED/IM_MESSAGE_MEDIA_UPDATED)不计入 invoke 通道数口径(非 ipcMain.handle 面)。

## 六 测试

- 新文件 tests/unit/inbound-media-reader.test.ts +11 例: 根内 png dataUrl/根外拒绝/穿越拒绝/空路径拒绝/svg 拒绝/无扩展名与 exe 拒绝/目录拒绝/缺文件拒绝/5MB 超限拒绝/mime 大小写不敏感/resolveInboundMediaPath 根语义(真实 mkdtemp 临时目录, afterAll 清理)。
- 新文件 tests/unit/inbound-media-display.test.ts +8 例: 种类四态与回落/标签回落链/下载态/可预览判定/非数组与非对象项/事实映射/空白缺位诚实/摘要计数。
- 定向 19 例全绿(reader + display 首轮通过, 实现面零修正)。
- 首轮全量 5 败, 全部为守恒门禁的有意新增入账: wire 总数 302→303, channel 域 19→20, channel.ts 24→25(三处数字与历史链注释如实入账); 动态 send 站点审计点名 broadcastImLiveEvent 包装参数 —— 活桥改为字面量 wire 内联发送(不入 send 白名单, 审计面无盲区), 渲染端订阅缺口随之闭合。
- 三道门禁: eslint 改动 13 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7360 passed, 0 failed, 16 skipped, 491 文件, 时长 472.76s

## 七 Backlog 增量

- InboundBridge 媒体消费面 + 理解 runner(纯媒体消息进 agent 循环); openclaw 出站媒体面 sendMediaFeishu(取证在手); isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对与 chatId 回落; listPinnedMessages limit 契约扩展; 落盘防抖; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem created_by/created 第二时刻源; 媒体逐行增量推送通道(替代整表刷新); 大媒体流式预览(objectURL 化)。
