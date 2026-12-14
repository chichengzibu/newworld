# 调研报告: 历史行展开完整 findings 面 —— 行级展开 + 活动面板呈现合流(inc-357)

## 一 问题与动机

inc-355/356 建成的历史时间线只呈现计数与差分(N 个问题 + 新增/修复), 当次完整 findings 内容不可见 —— 排障时想知道「当时到底什么问题」, 只能靠差分行反推或重跑诊断。活动面板已有成熟的 findings 呈现方言(message severity 着色 + fixHint 次要色), 历史面缺这份「全量可见」纪律。

本迭代让历史行可展开: 点击行展开当次完整 findings, 与活动面板呈现合流(不造第三方言)。用户价值: 排障时直接核对每条历史运行的完整诊断细节, 与 inc-356 来源标签配合, 一眼分清「自动记的 vs 我跑的」与「当时到底什么问题」。

对标结论: Windows 事件查看器「选中事件 → 详细信息窗格」(master-detail)的列表内轻量同构(就地展开, 无独立窗格); W3C ARIA APG 披露模式(button + aria-expanded + 受控区域显隐)。

## 二 取证

- 本地证据(Settings.vue 现状, 行号为改动前基线):
  - 活动面板 findings 呈现(L509-523): message(error --el-color-danger / 其余 --el-text-color-regular) + fixHint(--el-text-color-secondary)—— 唯一 findings 呈现方言, 展开面合流目标;
  - 轻量动作按钮惯例: el-button size="small" text(L408 停用/刷新, L679 MCP 启停, L1084+ 备份操作);
  - aria 先例: settings-nav role=tablist / aria-selected / aria-controls / aria-label(L8-35), el-icon aria-hidden。
- 外部证据(api.github.com 活体抓取, 2026-12-14): element-plus/element-plus packages/components/button/src/button.ts(ref=dev, 归档 .tmp-build-logs/element-plus-button-props.ts 5253 bytes): text?: boolean "determine whether it's a text button"(L64) + link?: boolean(L68)—— text prop 为官方 API 非样式 hack。
- 调研笔记: .tmp-build-logs/inc357-research-notes.md。

## 三 行业交叉参照

- Windows 事件查看器: 选中事件 → 详细信息窗格(master-detail)—— 行级就地展开是列表内轻量同构(20 条封顶下无独立窗格必要)。
- VS Code 问题面板: 树形分组展开 —— 同向; 诊断按文件分组, 我们按时间行无分组维度(封顶平铺可扫)。
- SonarQube 历史分析: 每分析独立页平铺清单(无行级展开)—— 信息架构不同(页面级 vs 就地), 如实声明不适用; 取「当次 findings 全量可见」纪律。
- openclaw doctor / Chrome DevTools Issues: 均无历史行展开面(DevTools Issues 有分组展开但无历史时间线)—— 竞品缺口, 本迭代先行。

## 四 设计与实现

1. composable 状态面: cliHistoryExpandedRows(number[] 索引集)+ toggleCliHistoryRow(rowIdx)(展开加入 / 再切换移出, 多行共存按切换序)—— 可测性优先(本仓 UI 纪律: composable 级单测, Settings.vue 无组件级测试)。
2. 展开态随行生命周期: 加载成功清空(行被替换, 旧索引失效); 加载失败保持(行未动, 现有时效不丢)。
3. 切换按钮: el-button size="small" text(循文件惯例, element-plus 官方 text prop), 仅 findings > 0 行渲染(健康/未配置行无展开物, 不渲染死按钮); :aria-expanded 对齐 W3C APG 披露模式(文件已有 aria 先例同口径)。
4. 展开块: 与活动面板呈现合流 —— message severity 着色(error --el-color-danger / 其余 --el-text-color-regular)+ fixHint 次要色; key 'cli-hist-finding-' + rowIdx + '-' + findingIdx 避免与面板 key 冲突; 位于差分行之后(先比较摘要后全量细节)。
5. i18n: models.cliHistoryExpand / cliHistoryCollapse 两键 zh/en 对称(展开详情/收起详情, Expand details/Collapse details)。
6. 无 IPC / 无通道 / 无金丝雀变更(311 不变): 条目形状本就含完整 findings(inc-354 持久化面全量落盘), 纯渲染端 + composable 改动。

## 五 偏离与如实声明

- 无独立详细窗格(Windows 事件查看器 master-detail): 20 条封顶下就地展开足够, 窗格属过度设计。
- 展开面不呈现 path/category: 与活动面板同口径(面板亦不呈现); 如需展示另挂「展开面 path 显示面」backlog。
- W3C APG 披露模式依知识引用(w3.org 本机不可达, 同 inc-356 freedesktop.org/raw.githubusercontent.com 声明口径); 文件已有 aria-selected/aria-controls 先例, aria-expanded 保持同口径。
- 展开态不持久化(会话级): 历史是低频观测面, 跨会话记忆展开状态无意义。
- 无动画无虚拟滚动: 20 条封顶原生 v-if 足够 —— 每个特效每个动画都要有存在的意义, 此处没有存在的意义。

## 六 测试

- use-audio-cli-settings.test.ts 新增 5 例: 初始展开集合为空 / toggle 加入移出与多行共存按切换序 / 加载成功清空(行被替换旧索引失效) / 加载失败保持(行未动时效不丢) / 空历史加载成功亦清空。
- 定向: 5 文件 80 例全绿(含 audio-cli-diagnostic-history, audio-cli-startup-diagnostic, nova-audio-cli-history-handler, config-store-change 回归)。
- 门禁: eslint 改动 5 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7951 passed, 0 failed, 36 skipped, 564 文件, 时长 604.64s。

## 七 Backlog 增量

- 本轮兑现: 历史行展开完整 findings 面(inc-356 backlog 首项兑现)—— 行级展开 + 活动面板呈现合流 + 披露模式 aria-expanded。
- 新增候选(优先序): 历史导出面(userData JSON 一键导出, 排障附证); finding 过滤面(checkId/severity, openclaw skip/only 等价); 展开面 path 显示面(如需 path/category 展示)。
- 既有 backlog 如实顺延: finding CI 白名单面; docsUrl 字段面; warning 级检查面; severity 启动行为面(需产品决策); 启动诊断时间戳显示面(历史时间线已消费 recordedAt, 当次结果时间戳仍缺); 安全模式请求取消面; RecoveryBanner i18n 化面; 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面; 诊断结果面板中文化映射面; prompt 长度截断面; 模型在位检测面; 占位符模板极端形态 hazard 盘点面。