# inc-338 调研报告 —— EventBus 历史面: IPC 投影与 UI 面板(超出 openclaw 的观测扩展面)

日期: 2026-12-14
迭代: inc-338
主题: channel:event-history invoke 通道(invoke 总数 306→307) + EventBusHistory 纯函数投影模块(载荷超限诚实截断) + ImManagement 事件总线历史面板(主题过滤/最新在前/截断标记); EventBus 内核零改动(historyOf 有界环为既有事实)

## 一 问题与动机

- inc-329 活桥只推送单事件(im:channel:attach:recorded 轻量 payload), EventBus 内核 historyOf(topic, limit) 有界环(100 条)为既有能力但零观测面 —— 事件发完即忘, 用户看不到事件总线的活跃与流向。
- openclaw event-bus 活体取证(2026-12-14, 归档 .tmp-build-logs/inc338-openclaw-event-bus-live.ts): 仍仅 emit/on/clear + handler 错误隔离, 无历史缓冲 —— 历史面为本方超出竞品的扩展面。
- IPC 边界不可放任大载荷: 主题 payload 可能大, 无截断纪律会拖垮渲染面且 structured clone 开销不可控。

## 二 活体取证

- 活体抓取 2026-12-14: openclaw/openclaw src/agents/sessions/event-bus.ts(841 字节) —— emit/on/clear, 无历史语义; 检索 historyOf 2 命中(knowledge-conversation-scribe / 测试文件, 均与事件总线无关); 检索 eventHistory 0 命中 —— 上游无历史面, 如实声明为扩展而非同构融合。
- 复用 inc-329 归档 inc329-openclaw-event-bus.ts: 与活体一致(归档与现状零漂移)。
- 新增归档: .tmp-build-logs/inc338-openclaw-event-bus-live.ts / inc338-search-history-of / inc338-search-event-history。

## 三 行业交叉参照

- Redux DevTools action log 纪律: 有界环 + 超大载荷守卫(不使超大载荷入日志) —— 边界截断纪律(preview + truncatedChars 标记)的交叉参照。
- openclaw event-bus 无历史面 ↔ 本方 historyOf 有界环 + IPC 投影 + UI 面板: 观测扩展面超出竞品(如实声明为扩展)。
- EventBus 内核 maxHistory=100 既有事实: 本轮零内核改动, 只开投影面与 UI —— 最小 diff 纪律。
- openclaw safeHandler try/catch 错误隔离 ↔ 本方 EventBus.publish handler try/catch 既有同构事实。

## 四 设计与实现

1. 新模块 electron/runtime/bridge/EventBusHistory.ts: toEventHistoryViews 纯函数投影 —— 载荷超限(>2000 字符 JSON 序列化口径) preview + truncatedChars 诚实截断; 循环引用 unserializable 标记; payload 缺位原样保留不假标; source 缺位不造键。
2. 新 IPC invoke 通道 channel:event-history(registry 单一真源 + schema 编译期契约; request { topic?, limit? } limit 诚实归一 1..200 缺省 50)。
3. 全链接线: registry → channel.ts handler → preload(channels + agentRuntime) → electron-api.d.ts 投影; preload-api-dts-guard 单向子集断言通过。
4. UI 面板(ImManagement.vue 事件总线历史): 时间/主题/来源/载荷四列; 主题过滤选项 = 附件入账主题固定 + 已加载观察集去重(不编造未观察主题); 最新在前; 截断标记; 空态诚实; 同频联动刷新(台账刷新联动, 不加独立定时器) + 活桥事件驱动自动刷新 + 手动刷新按钮。
5. 守卫同步: registryWires 306→307(金丝雀链追加) / channel 域 23→24 / channel.ts 28→29(历史链追加)。

## 五 偏离与如实声明

- 历史面为进程内内存环(100 条), 不跨重启持久 —— 面板提示如实说明; 台账(持久)与事件历史(内存)各司其职不混同。
- 截断为 preview 口径(JSON 序列化字符串切片): 可读但不保证为合法 JSON —— 面板按纯文本呈现, 不伪装结构。
- 主题过滤为客户端过滤(拉全量再滤): 有界环 ≤100 条载荷可控, 未引入服务端过滤分页(收益递减)。
- UI 复用 deadletter-panel 样式容器(布局一致), 未新增视觉语言。

## 六 测试

- 新增 tests/unit/event-bus-history.test.ts 6 例: 常规透传 / 超限截断口径 / 循环引用标记 / 缺位不假标 / maxChars 注入 / source 缺位不造键。
- ImManagement.test.ts +1 例: 挂载联动读取 eventHistory({ limit: 100 }) + 面板标题与主题选项渲染; 共享 mock 增 eventHistory 空数据(既有用例零影响)。
- 定向 6 文件 312 例全绿; 三道门禁: eslint 改动 12 文件 0 错 0 警(2 处模板换行警告当场修复), vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7460 passed, 0 failed, 16 skipped, 498 文件, 时长 480.58

## 七 Backlog 增量

- EventBus 历史面持久化可选面(收益递减挂账); fsync 可选面; 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
