# inc-319 调研报告 —— bot 身份后台退避重试族融合(五段退避 + 同通道去重 + 耗尽可见)

日期: 2026-12-14
迭代: inc-319
主题: 飞书/Lark bot open_id 身份探测失败恢复 —— openclaw monitor.bot-identity.ts 五段退避重试族融合(inc-313 挂账关闭)

## 一 问题与动机

- inc-313 建立身份面时如实挂账「退避重试族不融合」: bootstrap 初次探测失败后无恢复路径, 身份停留在缓存或空 —— wasMentioned 精确核对长期回落存在性启发直至重启/热重载。
- 启动期网络抖动是常态场景; openclaw 以五段后台退避覆盖该场景, 本轮融合并关闭挂账。

## 二 活体取证

- 本轮新增取证(api.github.com contents 活体实取, 归档 .tmp-build-logs):
  · inc319-openclaw-monitor-bot-identity.ts(3016B, openclaw/openclaw extensions/feishu/src/monitor.bot-identity.ts 全文): BOT_IDENTITY_RETRY_DELAYS_MS = [60_000, 120_000, 300_000, 600_000, 900_000]; retryBotIdentityProbe 逐段 waitForAbortableDelay → fetch(allowCachedFallback false) → provider 事实成功即 apply + return; 失败 log 下一次延迟; 五段耗尽 log exhausted 并明示 requireMention 群消息可能被门控直至重启(失败可见纪律); startBotIdentityRecovery 启动链并对缓存源/未知源分别如实提示。
  · code search repo:openclaw/openclaw fetchBotIdentityForMonitor 命中 6 源(monitor.startup/monitor/monitor.bot-identity/monitor.account + 双测试文件) —— 该形态为 openclaw 官方身份恢复全链。

## 三 行业交叉参照

- 五段序列 [60s,120s,300s,600s,900s] 为 openclaw 显式常量, 原样融合(不做本地化改动, 保持对标可比性)。
- openclaw 重试探测 allowCachedFallback false(provider 事实语义) —— 我们 refreshBotIdentity 每通道独立探测 + 持久化, 语义等价(缓存回落只发生在启动加载路径, inc-313 已达成)。
- 耗尽日志明示后果(openclaw 'may be skipped until restart') —— 我们耗尽日志同纪律明示「精确提及核对回落存在性启发直至重启或配置热重载」。

## 四 设计与实现

1. 新模块 electron/channel/BotIdentityRetry.ts: BOT_IDENTITY_RETRY_DELAYS_MS(openclaw 常量等价) + runBotIdentityRetrySequence(逐段 sleep → probe → 成功即停/耗尽回调; probe 抛错按失败处理; sleep/delays 可注入测试接缝) + scheduleBotIdentityRetry(同通道活跃链去重登记表, 链终态自动释放)。
2. bootstrap.refreshFeishuFamilyBotIdentities: 初次探测失败 → scheduleBotIdentityRetry 后台链; 每次探测经 router.get 重解析通道实例(配置热重载后探测最新实例, 而非过期实例引用)。
3. FeishuBotIdentity.ts 头注释偏离声明更新(不融合 → 已融合 + 新偏离如实声明)。

## 五 偏离与如实声明

- 无 AbortSignal: openclaw 多账号长驻进程可中断等待; 本项目重试链有界自终止(五段耗尽即止, 最长 ~48 分钟), 不引入全局取消面。
- 同通道去重为本项目新增(openclaw 单账号单链无此需求): 热重载会再次触发初次探测, 活跃链在时跳过新链, 防双链并发探测。
- 耗尽后不自我重启: 恢复路径 = 重启或配置热重载(与 openclaw 一致 —— 其耗尽后同样等待外部事件)。

## 六 测试

- 新文件 tests/unit/bot-identity-retry.test.ts +5 例(五段序列常量 / 失败后恢复即停 + sleep 序列 / 耗尽回调 / probe 抛错按失败 / 同通道去重 + 终态释放 + 跨通道独立)。
- 定向(feishu-bot-identity + bot-identity-retry)16 例全绿; 三道门禁: eslint 改动 4 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7253 passed, 0 failed, 16 skipped, 486 文件, 时长 468.87s

## 七 Backlog 增量

- extractMentionTargets 出站 at 渲染; isMentionForwardRequest 转发治理; 提及渲染归一 Telegram/Discord 侧对称盘点; 多账号身份键路由; fetchMessage 作者核对与 chatId 回落; listPinnedMessages limit 契约扩展; 落盘防抖合并写; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投能力声明扩展; 置顶事件面板自动刷新; PinnedItem created_by/created 第二时刻源。
