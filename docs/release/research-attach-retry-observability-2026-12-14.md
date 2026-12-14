# inc-332 调研报告 —— 附件自动重试开关与调度观测面: nextRetryAt 快照 + ConfigStore 开关 + 台账面板闭环(openclaw nextRetryAt 可观测纪律融合等价)

日期: 2026-12-14
迭代: inc-332
主题: 自动重试从黑盒升级为用户可感可控 —— AttachAutoRetry.status() 调度快照(id/attempt/nextRetryAt/在途) + channel:attach-retry-status 观测通道 + ConfigStore attachAutoRetryEnabled 开关 + IM 管理页台账面板开关与快照行

## 一 问题与动机

- inc-330/331 自动重试为纯后台黑盒: 用户看不到有几项在重试/何时重试, 也无法关闭 —— openclaw publication-retry 暴露 nextRetryAt()/nextRefreshAt() 可观测面, 本方等价能力缺位。
- 附件重投会产生真实上传副作用, 自动行为必须可停(用户控制权); openclaw 死信重试亦有配置窗(longer if configured)语义等价。
- 仓库内既有先例: 发送失败台账(inc-239/270)已有每分钟有界自动重投 + 面板可见纪律 —— 附件面应对齐同型用户可感体验。

## 二 活体取证

- 复用 inc-330 归档 .tmp-build-logs/inc330-openclaw-publication-retry.ts: nextRetryAt()/nextRefreshAt() 观测句柄; retryAt 在 schedule 时置位、触发时清除 —— 本方 status() 快照同语义(nextRetryAt 随 arm 置位/触发清除)。
- 复用 inc-330 归档同文件: initialDelay/maxDelay 可注入 + attempt 计数 —— 本方 status 快照暴露 attempt 让用户理解退避进度。
- 仓库内 Inc-239 发送失败台账面板(im-permission 域)为观测面板既有 UX 先例; 本方面板同型(台账表 + 头部操作区)。
- 如实声明: 本轮复用既有取证归档与仓库内先例, 未新增 GitHub 抓取(主题为既有调度器的观测/控制面补齐, 参照物已在案)。

## 三 行业交叉参照

- openclaw nextRetryAt() ↔ 本方 status() 数组快照: openclaw 单实例句柄, 本方多条目调度故为快照数组(id 键控), 语义超集。
- openclaw 配置窗(longer if configured) ↔ 本方 attachAutoRetryEnabled 开关(ConfigStore 通用键, 缺位=启用): openclaw 为窗长配置, 本方 v1 为开关, 窗长配置挂账。
- inc-239 发送失败自动重投(每分钟一轮有界) ↔ 本方指数退避窗: 两套自动重试纪律并存如实(消息面/附件面载荷与幂等性不同)。

## 四 设计与实现

1. AttachAutoRetry: RetryState += nextRetryAt(arm 置位/触发清除); 新 status() 快照(id/attempt/running/nextRetryAt 条件携带); AttachAutoRetryStatusView 导出。
2. IPC 五触点: channel:attach-retry-status(registry 常量 + AttachRetryStatusView + schema request:never, channel.ts 只读 handler, preload 常量 + API 方法, 渲染端类型镜像); 计数守卫三处同步: channel 域 22→23, 总通道 305→306, channel.ts 27→28(历史链注同步)。
3. 开关: ConfigStore 通用键 attachAutoRetryEnabled —— 主进程缺位/非 false 一律视为启用(openclaw 默认窗语义; 显式 false 才停), 配置面异常诚实退化保持启用不静默停摆; consider 与 resume 两入口同门控。
4. UI: 台账面板头部操作区 —— 自动重试开关(el-switch, config.set 持久化) + 快照行(自动重试中 N 项 + 下次时刻提示, 随台账刷新同 fetch 不加独立定时器); 面板提示文案同步持久化/重投/自动重试现状(过时文案清理)。

## 五 偏离与如实声明

- openclaw 为窗长可配置(longer if configured); 本方 v1 仅开关, 窗长(5 分钟)为常量 —— 窗长配置化挂账。
- 快照行随台账刷新/活桥事件刷新同步, 非逐秒 tick —— 时刻提示为静态快照语义, 精度到刷新粒度(如实声明)。
- 开关为全局粒度(非按通道) —— openclaw 亦为通道级配置, 本方按通道粒度挂账(附件上传面本就按通道映射, 粒度拆分成本低)。
- 开关关闭仅停新排期, 在途尝试不中断(一次上传不腰斩, 诚实语义)。

## 六 测试

- tests/unit/attach-auto-retry.test.ts +2 例: 排期后快照含 id/attempt/nextRetryAt 且 stop 后为空 / 退避续排后 attempt 递增快照同步。
- 计数守卫三处同步: registry channel 域 23 / 事件面金丝雀 306(历史链注续写) / channel.ts 域 28。
- 定向 5 文件 222 例全绿(调度/台账/三守卫), 实现面零修正。
- 三道门禁: eslint 改动 11 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7437 passed, 0 failed, 16 skipped, 497 文件, 时长 476.56s

## 七 Backlog 增量

- 重试窗长配置化(openclaw longer if configured 等价); 开关按通道粒度; attempt 计数跨重启累计; 落盘防抖与原子写; EventBus 历史面 UI; 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
