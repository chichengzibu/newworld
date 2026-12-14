# inc-329 调研报告 —— 附件投递事件面: 台账入账事件化 + 事件桥 + IM 管理页活桥节流刷新

日期: 2026-12-14
迭代: inc-329
主题: 附件投递台账入账从被动查询升级为主动推送 —— record() 单源发布 im:channel:attach:recorded + channel.ts 事件桥全窗口推送 + preload onAttachRecorded + ImManagement 300ms trailing 节流自动刷新

## 一 问题与动机

- inc-327/328 台账与重投已可见可处置, 但均为拉取面: 投递或重投发生后需手动点刷新才能看到新条目 —— 活感缺位。
- inc-323 消息活桥(im:message:recorded / media-updated)已建立同型纪律: EventBus 订阅 → 全窗口 webContents.send → 渲染端节流刷新; 附件台账应对齐。
- openclaw src/agents/sessions/event-bus.ts 为最小 EventEmitter 总线(emit/subscribe 退订/safeHandler/removeAllListeners); 本方 EventBus topic + 有界 history(100) + source 标记为超集。

## 二 活体取证

- .tmp-build-logs/inc329-openclaw-event-bus.ts(841B): openclaw 事件总线最小面 —— subscribe 返回退订函数, handler 异常隔离, removeAllListeners 清理; 无历史面。
- 检索归档: inc329-search-event-bus(0 命中 GitHub 代码)/ inc329-search-eventbus(12)/ inc329-search-delivery-receipt(2) —— 投递回执事件面业界多以 bus + 拉取台账混合形态存在。

## 三 行业交叉参照

- openclaw event-bus emit/subscribe 纪律 ↔ 本方 EventBus.subscribe/publish + 退订函数: 同构; 本方额外有界 history 100 与 source 标记(超集, 见偏离声明)。
- openclaw 无投递回执事件(拉取面) ↔ 本方 record() 单源事件化: 投递/重投同源发布一个 topic, 渲染端一个订阅面, 避免 delivered/failed 双 topic 口径分叉。
- inc-323 消息活桥既有纪律 ↔ 本方完全对齐: wire 字面量内联 + 300ms trailing 节流 + onUnmounted 退订。

## 四 设计与实现

1. AttachDeliveryLedger.record(): 入账即发布 im:channel:attach:recorded —— 投递与重投同源单点(不分散到 AttachDelivery/AttachResubmit 两处); 轻量 payload(id/atMs/channelKind/channelId + sourceId 条件携带), outcomes 不随事件携带防载荷膨胀, 渲染端收后查台账取详情。
2. channel.ts 事件桥: 第三个事件桥订阅(inc-323 两个之后) → 全窗口 webContents.send; wire 字面量内联同纪律。
3. preload: IpcChannels.IM_CHANNEL_ATTACH_RECORDED 常量(事件推送通道段, 注释声明不计 invoke 口径); channel.onAttachRecorded API(IpcCallback 模式, 返回退订函数)。
4. ImManagement.vue: scheduleAttachLedgerReload(300ms trailing 节流) + onMounted 订阅 + onUnmounted 清理(timer + 退订) —— 与 scheduleMessageLiveReload 同型。

## 五 偏离与如实声明

- openclaw event-bus 无历史面, 本方 EventBus 有界 history(100)+source 为超集; 事件 payload 本身不带历史依赖, 偏离不影响口径。
- 事件名未拆分 delivered/failed —— 逐路径结果由渲染端查台账(attach-delivery-list)获得, 事件仅承担唤醒职责, 避免双份结果口径。
- 事件推送通道不计 invoke 口径: IPC invoke 通道数保持 305 不变(三处守卫计数钉住不动)。
- UI 刷新为整表刷新而非逐行增量 —— 300ms trailing 节流下成本可接受, 逐行增量推送通道挂账 backlog。

## 六 测试

- tests/unit/attach-delivery-ledger.test.ts +2 例: record → 事件 payload 轻量字段不含 outcomes/sourceId; 重投入账事件带 sourceId 血缘(原始投递订阅前发布不可见)。beforeEach 增加 EventBus clear 隔离。
- 定向 4 文件 206 例全绿(台账 + ipc-event-channel-guard + ipc-channel-registry + ipc-split-guard), 事件面守卫 wire 配对即过, 实现面零修正。
- 三道门禁: eslint 改动 6 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7421 passed, 0 failed, 16 skipped, 496 文件, 时长 479.48s

## 七 Backlog 增量

- 自动重试窗(openclaw 默认 5 分钟等价); 台账持久化; 附件重投 in-flight 互斥; EventBus 历史面 UI; 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 落盘防抖; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
