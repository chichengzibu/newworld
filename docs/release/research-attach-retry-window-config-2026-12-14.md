# inc-333 调研报告 —— 附件重试窗长可配置: 动态窗解析 + 诚实归一 + 面板窗长输入(openclaw longer if configured 语义融合等价)

日期: 2026-12-14
迭代: inc-333
主题: 自动重试窗从常量升级为用户可配置 —— resolveMaxDelayMs 动态注入(每次排期/恢复取最新值) + normalizeAttachRetryWindowMinutes 诚实归一(1..1440 整数分钟, 缺位/非法回落 5) + ConfigStore attachRetryWindowMinutes + 面板窗长输入

## 一 问题与动机

- inc-330 窗长为常量(初始 2s / 封顶 5 分钟): openclaw 死信文案明言 retries within 5 minutes by default (longer if configured) —— 可配置面缺位。
- inc-332 已交付开关(停/启); 本轮补齐窗长维度, 与 openclaw 配置语义对齐闭环。
- 配置面必须诚实归一: 误配置(0/负数/小数/字符串)不得让调度崩溃或无限空转。

## 二 活体取证

- 复用 inc-330 归档 .tmp-build-logs/inc330-openclaw-publication-retry.ts: initialDelayMs/maxDelayMs/refreshMs 全部为可注入参数(PublicationRetryParams), 默认常量仅兜底 —— 窗长可配置为 openclaw 原生形态而非本方发明。
- 复用 inc-330 归档 inc327-openclaw-dead-letters.ts 死信文案: default (longer if configured) 为本轮语义锚点。
- 如实声明: 复用既有取证归档, 未新增 GitHub 抓取(参照物 publication-retry 参数化形态已在案)。

## 三 行业交叉参照

- openclaw 构造期参数注入 ↔ 本方 resolveMaxDelayMs 函数注入: openclaw 为实例创建期定值, 本方为每次排期动态解析(配置改后无需重启即生效) —— 动态性为超集。
- openclaw 无归一化函数(调用方保证) ↔ 本方 normalizeAttachRetryWindowMinutes 显式导出可测: 归一责任下沉到调度边界, 防御纵深。
- 24 小时封顶(ATTACH_RETRY_WINDOW_MAX_MINUTES=1440)为本方新增防误配置护栏, openclaw 无对应物(如实声明超集)。

## 四 设计与实现

1. AttachAutoRetry.ts: ATTACH_RETRY_DEFAULT_WINDOW_MINUTES=5 / ATTACH_RETRY_WINDOW_MAX_MINUTES=1440 常量 + normalizeAttachRetryWindowMinutes(仅接受 1..1440 整数分钟, 其余回落默认) + options.resolveMaxDelayMs 注入点; maxNow() 每次 delayFor/resume 动态解析, 非法/缺位回落常量。
2. channel.ts: resolveAttachRetryWindowMs 读 ConfigStore attachRetryWindowMinutes → 归一 × 60000; 配置面异常回落 ATTACH_RETRY_MAX_MS 不停调度; 注入调度器 options。
3. UI: 面板头部开关旁新增窗(分) el-input-number(1..1440, step 1), 变更即 config.set 持久化并诚实文案回报; 加载随台账刷新同 fetch; 越界归一 5 与主进程同语义。
4. 无新增 IPC 通道(复用 config:get/set 通用键) —— 三处计数守卫不动(306 保持)。

## 五 偏离与如实声明

- openclaw 窗长为实例创建期定值; 本方为每次排期动态解析 —— 超集(改配置即生效, 无需重启), 已在排期粒度内自然生效(在途定时器不重算, 如实声明)。
- 24h 封顶护栏为本方新增(openclaw 无); 超出归一 5 分钟不抛错(配置面异常不停调度)。
- 窗长变更只影响后续排期与 resume 判定, 已排定定时器不腰斩不重算(与开关同语义)。
- 初始延迟(2s)与尝试上限(5)仍为常量 —— 本轮仅窗长维度, 其余可配置化挂账。

## 六 测试

- tests/unit/attach-auto-retry.test.ts +3 例: normalizeAttachRetryWindowMinutes 诚实归一七分支 / resolveMaxDelayMs 注入延迟封顶与 resume 窗取动态值(3600ms 窗: 1s 前入窗 4s 前超窗) / 非法窗(-5)回落默认常量延迟不变。
- 定向 attach-auto-retry 14 例全绿, 实现面零修正。
- 三道门禁: eslint 改动 4 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7440 passed, 0 failed, 16 skipped, 497 文件, 时长 479.99s

## 七 Backlog 增量

- 初始延迟与尝试上限可配置化; 开关按通道粒度; attempt 计数跨重启累计; 落盘防抖与原子写; EventBus 历史面 UI; 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
