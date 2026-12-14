# inc-327 调研报告 —— 附件投递结果可见面: 台账 + IPC + UI 面板 + 附件允许根配置面

日期: 2026-12-14
迭代: inc-327
主题: 附件投递结果从日志面升级为可见面 —— AttachDeliveryLedger 有界台账 + channel:attach-delivery-ledger IPC + IM 管理页台账面板; 附件允许根(attachAllowedRoots)从配置文件升级为平台配置 UI

## 一 问题与动机

- inc-326 附件投递([[attach:<path>]] 指令 → 根守卫 → 上传)结果仅日志面 —— 用户看不到投递结果: 根守卫丢弃 / 无上传面平台 / 上传失败均静默不可见, 与诚实可见纪律有差距。
- 附件允许根(attachAllowedRoots)只能改配置文件 —— 用户不可达, 能力等于缺位。
- openclaw dead-letter 可见性纪律: 有界列表(CLI list, limit 默认 100)+ 空态诚实文案 + 逐项 id/reason/attempts/age 可见 + runtime 无原语时诚实报错 —— 融合参照。

## 二 活体取证

- 本轮新取证(归档): .tmp-build-logs/inc327-openclaw-dead-letters.ts(3532B) —— openclaw 死信可见命令面:
  · channelsDeadLettersListCommand: channel/account 作用域必填 + limit 默认 100 + --json 机读选项; runtime 无 listFailed 原语时诚实抛错 does not support。
  · 空态诚实: No dead-lettered ingress events. 逐项展示 id + reason + attempts + 人类可读 elapsed。
  · channelsDeadLettersResubmitCommand: 重投独立命令 + result.kind 状态机(reconciled/resubmitted/failed/not-found/unrecoverable)。
- 检索归档: inc327-search-dead-letter(dead-letter 30 命中) / inc327-search-delivery-status(delivery-status 2 命中)。

## 三 行业交叉参照

- openclaw CLI 死信列表 ↔ 本方 IPC 台账 + UI 面板(桌面应用等价可见面; CLI 消费端不存在, 如实)。
- limit 默认 100 有界 ↔ ATTACH_LEDGER_MAX_ENTRIES = 100 有界环(超限逐出最旧, 内存有界)。
- 空态诚实 ↔ 面板 empty-text 诚实文案(暂无附件投递记录 —— 模型回复尚未携带附件指令)。
- 无原语诚实报错 ↔ 无上传面通道诚实跳过且入账(ok:false + error 可见)。

## 四 设计与实现

1. 新模块 electron/channel/AttachDeliveryLedger.ts: 有界环台账(record 新在前 / list(limit?) / clear); 条目含 requestedCount(回复携带附件指令全数)与 outcomes(实际尝试结果) —— 超封顶未尝试部分诚实可见。
2. AttachDelivery.ts 两处入账: 无上传面跳过入账 + 正常投递入账; recordDelivery 异常非致命(可见面不反噬投递本身)。
3. IPC 五触点: channelRegistry 常量 + AttachDeliveryLedgerEntryView 视图类型 + schema 条目; channel.ts handler; preload channels.ts 字面量; preload agentRuntime API 方法; 渲染端 electron-api.d.ts 类型镜像 —— registry 三方一致性守卫 channel 域 20→21。
4. UI(ImManagement.vue): 附件投递台账面板(时间/通道/结果标签 全部投递|部分投递|投递失败/逐路径 已投递|失败 + 错误文案/超封顶提示); 附件允许根配置(平台配置 textarea 每行一个绝对路径, 仅有上传面平台显示, 空 = 删除键跟随缺省仅入站媒体根)。

## 五 偏离与如实声明

- openclaw 死信是入站事件台账且带重投能力; 本方台账为投递结果记录, 只读面(附件重投需本地文件仍存在, 预检与重投面挂账)。
- 内存面不跨重启持久化(附件为本地文件引用, 重放价值低; 持久化挂账, 与 openclaw 跨重启死信面存在差距, 如实)。
- openclaw CLI json/终端双输出面 ↔ 本方 IPC + UI 单面(桌面应用无 CLI 消费端)。
- 附件允许根为平台级配置(与 channelConfig.save 同构), 非通道实例级(同平台多实例共享根; 实例级挂账)。
- 渲染端 ATTACH_UPLOAD_KINDS 与主进程 UPLOAD_PLATFORM_BY_CHANNEL_KIND 双常量并存(渲染端不引入主进程模块; 注释钉死同步维护)。
- 本轮 BUILTIN_TOOLS 不变; IPC invoke 通道 303→304(+channel:attach-delivery-ledger)。

## 六 测试

- 新文件 tests/unit/attach-delivery-ledger.test.ts +8 例: 有界环 4 例(新在前 + id/atMs 生成 / 超限逐出最旧 / list(limit) 前 N / clear) + 入账 4 例(根内成功 ok:true + messageId / 根外丢弃入账不触上传 / 无上传面入账 / 超封顶 outcomes 截断 + requestedCount 全数)。
- ipc-channel-registry 三方一致性(registry ↔ handler ↔ preload 字面量)channel 域 21 通道通过。
- 定向 257 例全绿(首轮 1 败为逐出断言计数错误: 105 条封顶 100 逐出最旧 5 条, 最旧留存应 /p5 非 /p4; 测试侧修正, 实现面零修正)。
- 首轮全量 2 败为 IPC 守卫计数钉(channel:attach-delivery-ledger 使事件面金丝雀 303→304 与 channel.ts 域 25→26), 按历史链惯例追加注记同步; 实现面零修正, 复跑全量全绿。
- 三道门禁: eslint 改动 10 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7412 passed, 0 failed, 16 skipped, 496 文件, 时长 478.42s

## 七 Backlog 增量

- 附件台账持久化(跨重启); 附件重投面(文件存在性预检 + 重投编排); 附件允许根通道实例级; 附件投递事件面(im:channel:attach:delivered/failed 事件发布); 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 落盘防抖; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
