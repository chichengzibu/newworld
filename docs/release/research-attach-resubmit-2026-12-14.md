# inc-328 调研报告 —— 附件重投面: kind 状态机 + sourceId 血缘台账 + UI 重投闭环

日期: 2026-12-14
迭代: inc-328
主题: 附件投递台账从只读升级为可处置 —— createAttachResubmit(kind 诚实状态机 + 根守卫重校验 + 血缘入账) + channel:attach-delivery-resubmit IPC + UI 重投按钮闭环

## 一 问题与动机

- inc-327 台账为只读面: 失败附件可见但不可处置 —— 闭环断在最后一步。
- openclaw 死信带 resubmit 命令面(channelsDeadLettersResubmitCommand, kind 状态机 + 各 kind 诚实文案); 本方等价能力缺位。
- 附件重投与消息重投不同: 载荷为本地文件引用, 文件可能已删除/允许根配置可能已变 —— 必须重校验 + 诚实失败, 不假装。

## 二 活体取证

- 取证复用(inc-327 归档, 本轮精读重投段): .tmp-build-logs/inc327-openclaw-dead-letters.ts channelsDeadLettersResubmitCommand(59-100 行):
  · runtime 无 resubmit 原语诚实抛错 does not support(不制造假成功)。
  · kind 状态机: resubmitted(成功 + 默认 5 分钟自动重试窗声明) / completed(已完成不可重投) / active(进行中) / unrecoverable(无保留载荷) / 缺省 not-found。
  · json/终端双输出面, 每 kind 配诚实文案。
- 如实声明: 复用 inc-327 取证归档并精读重投段, 本轮未重复新抓取。

## 三 行业交叉参照

- openclaw resubmit kind 状态机 ↔ 本方 AttachResubmitKind 六态: resubmitted / upload-partial / upload-failed / not-found / nothing-to-resubmit(≈completed) / no-upload-surface(≈unrecoverable)。
- openclaw active(并发保护) ↔ 本方无 in-flight 互斥(UI 按钮 loading 态为缓解, 如实声明); 自动重试窗未实现(挂账)。
- openclaw 重投按原载荷幂等 ↔ 本方重传本地文件, 根守卫每次重投重新校验(注入面更窄), 文件缺位由 FileTransferManager 既有检查面诚实回报。

## 四 设计与实现

1. AttachDeliveryLedger: get(id) 查找 + sourceId 血缘字段(重投尝试指向原条目, 原条目保留 —— 历史诚实)。
2. AttachDelivery.ts 新 createAttachResubmit: 条目缺位→not-found; 无失败附件→nothing-to-resubmit(不新增条目); 无上传面→no-upload-surface; 根守卫重校验; 上传失败/异常→ok:false; 重投尝试以独立条目入账(sourceId 血缘); kind 按逐路径结果判定(全部成功/部分/全部失败)。
3. IPC 五触点: channel:attach-delivery-resubmit(registry 常量/AttachResubmitView/schema, channel.ts handler + 工厂, preload 字面量, API 方法, 渲染端类型镜像); registry 守卫 channel 域 21→22, 总通道 304→305。
4. UI: 台账面板操作列(有失败附件才显示重投按钮 + 重复上传风险诚实确认框 + kind 状态机诚实文案); 通道列 sourceId 血缘标记(重投标签)。

## 五 偏离与如实声明

- openclaw 默认 5 分钟自动重试窗未实现 —— 手动重投面先行(自动重试挂账)。
- 无 in-flight 互斥: 并发重投可能重复上传(UI 按钮 loading 态为缓解, 如实声明)。
- 文件存在性预检未单独做 —— 由 FileTransferManager 既有检查面承担(不存在/超限 → ok:false), 避免双重口径。
- 台账仍为内存面(持久化挂账) —— 重启后条目缺位 not-found 诚实声明。
- 本轮 BUILTIN_TOOLS 不变; IPC invoke 通道 304→305。

## 六 测试

- tests/unit/attach-delivery-ledger.test.ts +7 例: get 查找与缺位 / 条目缺位 not-found 不触上传 / 无失败附件 nothing-to-resubmit 不新增条目 / 重投成功 resubmitted + sourceId 血缘入账原条目保留 / 根守卫重校验根外仍诚实失败不触上传 / 无上传面 no-upload-surface / 部分成功 upload-partial 逐路径诚实。
- IPC 守卫三处同步: registry 三方一致性 22 通道 / 事件面金丝雀 305 / channel.ts 域 27 —— 全过。
- 定向 15 例全绿(台账模块首轮即过, 实现面零修正)。
- 首轮全量 6 文件 66 例失败: channel.ts 新增顶层工厂在注册期即时求值 bootstrap 绑定 resolveInboundMediaRoot, 而这些测试的 bootstrap mock 未提供该导出(vi.mock 工厂代理在访问时抛错); 修正为惰性求值包装 () => resolveInboundMediaRoot()(与 AttachDeliveryOptions 惰性契约 + 单测 mock 面纪律兼容), 测试侧零改动, 复跑全绿。
- 三道门禁: eslint 改动 12 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7419 passed, 0 failed, 16 skipped, 496 文件, 时长 475.66s

## 七 Backlog 增量

- 自动重试窗(openclaw 默认 5 分钟等价); 台账持久化; 附件重投 in-flight 互斥; 附件投递事件面; 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 落盘防抖; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
