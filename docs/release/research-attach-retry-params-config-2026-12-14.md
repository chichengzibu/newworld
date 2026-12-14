# inc-334 调研报告 —— 附件重试参数族可配置: 初始延迟与尝试上限动态注入(与 openclaw PublicationRetryParams 参数族对齐)

日期: 2026-12-14
迭代: inc-334
主题: 调度参数族补全 —— resolveInitialDelayMs / resolveMaxAttempts 动态注入 + normalizeAttachRetryInitialSeconds / normalizeAttachRetryAttemptCap 诚实归一 + ConfigStore attachRetryInitialSeconds / attachRetryMaxAttempts + 面板初始(秒)/次数输入

## 一 问题与动机

- inc-333 后窗长可配置, 但初始延迟(2s)与尝试上限(5)仍为常量 —— openclaw PublicationRetryParams 三参数(initialDelayMs/maxDelayMs/refreshMs)全为可注入形态, 参数族不对齐。
- 尝试上限是本方对无 retryable 标志的诚实收口(inc-330 声明) —— 收口强度理应可由用户调节(快收口省流量 / 慢收口多机会)。
- 三参数同族同归一纪律: 缺位/非法一律回落默认, 配置面异常不停调度。

## 二 活体取证

- 复用 inc-330 归档 .tmp-build-logs/inc330-openclaw-publication-retry.ts: PublicationRetryParams 全参数可注入(initialDelayMs/maxDelayMs/refreshMs + random), 常量仅兜底 —— 参数族可配置为 openclaw 原生形态。
- openclaw 无尝试上限参数(以 retryable 标志收口) ↔ 本方 attempt 上限为本方语义(inc-330 偏离声明的延续), 可配置化为超集。
- 如实声明: 复用既有取证归档, 未新增 GitHub 抓取(参照物参数化形态已在案)。

## 三 行业交叉参照

- openclaw 构造期三参数 ↔ 本方三 resolve 函数动态注入: 同族且动态性超集(改配置即生效)。
- openclaw random 注入 ↔ 本方 random 注入(inc-330 既有): 抖动可测试性纪律一致。
- 上界护栏(初始 300 秒 / 次数 50 次)为本方新增防误配置护栏, openclaw 无对应物(如实声明)。

## 四 设计与实现

1. AttachAutoRetry.ts: 常量 ATTACH_RETRY_DEFAULT_INITIAL_SECONDS=2 / ATTACH_RETRY_INITIAL_MAX_SECONDS=300 / ATTACH_RETRY_ATTEMPT_CAP_MAX=50 + 两 normalize 导出可测; options.resolveInitialDelayMs / resolveMaxAttempts 注入点; initialNow()/attemptCapNow() 动态解析(非法/缺位回落常量); delayFor 用 initialNow, fire 收口判定用 attemptCapNow。
2. channel.ts: resolveAttachRetryInitialMs(秒 × 1000)与 resolveAttachRetryAttemptCap 读 ConfigStore 通用键, 异常回落默认常量; 注入调度器 options(与 inc-333 窗长同型)。
3. UI: 面板头部新增 初始(秒) 1..300 与 次数 1..50 两个 el-input-number, persistAttachRetryConfig 统一持久化 + 诚实文案; 加载随台账刷新同 fetch; 越界归一 2/5 与主进程同语义。
4. 无新增 IPC 通道(复用 config:get/set) —— 三处计数守卫不动(306 保持)。

## 五 偏离与如实声明

- openclaw 无尝试上限(retryable 标志收口); 本方 attempt 上限可配置化为 inc-330 诚实收口的用户可调延伸 —— 语义超集。
- 上界护栏(300 秒 / 50 次)为本方新增; 超出归一默认不抛错(配置面异常不停调度)。
- 参数变更只影响后续排期与收口判定, 已排定定时器不重算(与窗长同语义)。
- 抖动因子(±20%)仍为公式常量 —— openclaw 亦为公式常量(random 可注入测试), 对齐无需配置化。

## 六 测试

- tests/unit/attach-auto-retry.test.ts +4 例: normalizeAttachRetryInitialSeconds 七分支 / normalizeAttachRetryAttemptCap 六分支 / 双注入动态延迟(500ms 起)与动态上限(2 次)收口 / 非法上限(-1)回落默认 5 次收口。
- 定向 attach-auto-retry 18 例全绿, 实现面零修正。
- 三道门禁: eslint 改动 4 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7444 passed, 0 failed, 16 skipped, 497 文件, 时长 480.61s

## 七 Backlog 增量

- 开关按通道粒度; attempt 计数跨重启累计; 落盘防抖与原子写; EventBus 历史面 UI; 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
