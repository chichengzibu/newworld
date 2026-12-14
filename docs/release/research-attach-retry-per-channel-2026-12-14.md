# inc-335 调研报告 —— 附件自动重试通道级开关: 三态解析(通道显式布尔优先, 缺位跟随全局) + 判定收敛调度器(openclaw 通道级配置粒度融合等价)

日期: 2026-12-14
迭代: inc-335
主题: 自动重试开关粒度细化 —— IMConfig.attachAutoRetryEnabled 三态字段(缺位跟随全局/true 强制启用/false 强制停用) + 调度器 resolveEnabled 按条目 channelKind 判定 + 通道对话框三态选择器

## 一 问题与动机

- inc-332 开关为全局粒度: 个别通道(如测试通道/低频通道)无法单独停重试 —— openclaw 通道配置按 channels.<channel> 粒度组织, 附件重试理应可通道级定制。
- 三态语义必要: 缺位(跟随全局) / 显式启用(全局关也重试) / 显式停用(全局开也不重试) —— 与仓库内 inc-274 requireMentionInBotThreads 三态先例同纪律。
- 判定收敛: 门控从 channel.ts 两处调用点下沉到调度器 considerEntry 内部 —— 单一判定点, 事件驱动与启动恢复天然同语义。

## 二 活体取证

- 复用 inc-329 归档 .tmp-build-logs 检索记录 inc329-search-eventbus: openclaw 配置按通道域组织(channels.<channel>.*)的既有证据链。
- 仓库内先例: inc-248 implicitMentions 三可选布尔(缺位 = 允许, openclaw unset flags preserve defaults 一致) + inc-274 线程提及三态('' = 跟随通道删除键) —— 本方三态 UI/存储纪律有双先例。
- 如实声明: 复用既有取证归档与仓库内先例, 未新增 GitHub 抓取(通道级配置粒度参照物已在案)。

## 三 行业交叉参照

- openclaw channels.<channel> 配置粒度 ↔ 本方 IMConfig per-channelKind 字段: 同构; openclaw account/defaults 两层解析本方无对应物(单账号通道, 历史声明沿用)。
- openclaw 布尔开关缺位保留默认 ↔ 本方 attachAutoRetryEnabled 缺位跟随全局: unset 语义一致。
- 强制启用(全局关仍重试)为本方三态延伸 —— openclaw 为通道覆盖全局两层, 本方通道显式值直接覆盖, 语义等价形态不同(如实声明)。

## 四 设计与实现

1. IMConfig += attachAutoRetryEnabled?: boolean(三态字段, 注释声明消费方); IMConfigStore 持久化面(safeStorage 加密)自动承载。
2. AttachAutoRetry options += resolveEnabled?: (channelKind) => boolean; considerEntry 在全成功检查后判定 —— 解析器缺位 = 全启用(向后兼容), resume 逐条目经 considerEntry 天然同判定。
3. channel.ts: isAttachAutoRetryEnabled(全局)重构为 resolveAttachAutoRetryEnabled(channelKind) —— 通道显式布尔优先, 缺位回落全局 ConfigStore, 异常诚实退化启用; consider/resume 两处外层门控移除(判定收敛调度器); 注入 resolveEnabled。
4. UI: 通道对话框附件区新增 附件自动重试 三态 el-select(跟随全局开关/强制启用/强制停用), 仅上传面平台显隐(与附件允许根同 v-if 纪律); hydrate/sync 与 attachAllowedRoots 同模式(跟随 = 删除键)。
5. 无新增 IPC 通道(通道配置走既有 channel-config 域) —— 三处计数守卫不动(306 保持)。

## 五 偏离与如实声明

- 通道级粒度仅覆盖开关维度; 窗长/初始延迟/尝试上限仍全局 —— 参数族通道化挂账(收益递减, 如实评估)。
- 三态 UI 为 el-select 而非三态 switch —— Element Plus 无原生三态开关, select 为诚实形态(不伪造拨杆语义)。
- resolveAttachAutoRetryEnabled 的通道覆盖/全局回落两层解析在 channel.ts(bootstrap mock 面测试纪律) —— 调度器侧判定行为已单测, 解析层组合逻辑经类型检查与人工核对(如实声明)。

## 六 测试

- tests/unit/attach-auto-retry.test.ts +2 例: 通道禁用不排期不重试且解析器收到条目 channelKind / 解析器缺位全启用向后兼容 + resume 逐条目判定。
- 定向 attach-auto-retry 20 例全绿, 实现面零修正。
- 三道门禁: eslint 改动 5 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7446 passed, 0 failed, 16 skipped, 497 文件, 时长 479.11s

## 七 Backlog 增量

- 重试参数族通道化(窗长/初始/上限); attempt 计数跨重启累计; 落盘防抖与原子写; EventBus 历史面 UI; 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
