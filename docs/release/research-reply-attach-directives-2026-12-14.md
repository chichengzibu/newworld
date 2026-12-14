# inc-326 调研报告 —— 回复附件指令面: [[attach:<path>]] 根守卫投递 + 平台映射上传

日期: 2026-12-14
迭代: inc-326
主题: 回复附件指令面 —— LLM 回复可携带 [[attach:<path>]] 指令, InboundBridge 解析剥离, AttachDelivery 根守卫 + 平台映射, FileTransferManager 真实上传(openclaw reply-media-paths 出站附件纪律融合等价)

## 一 问题与动机

- inc-286 已给回复接入 [[reply_to*]] 投递指令面, 但附件(agent 生成的图片/文档)仍无出站路径 —— 模型只能描述文件, 不能发送文件。
- openclaw 出站媒体有完整纪律: reply-media-paths.ts 路径守卫(isPathInside) + scheme 检测(file:/盘符/协议前缀) + host-local file URL 诚实拦截 + 沙箱可读根 + 逐项失败 code/label 回报。
- 安全红线: 附件指令可能被提示注入诱导, 绝不可让根外任意文件外发 —— 根守卫是投递前置条件, 不是可选项。

## 二 活体取证

- 本轮新取证(归档): .tmp-build-logs/inc326-openclaw-reply-media-paths.ts(24892B) —— 出站附件准备面:
  · 守卫: isPathInside(infra/path-guards) + FILE_URL_RE/SCHEME_RE/WINDOWS_DRIVE_RE/HAS_FILE_EXT_RE 检测; host-local file URL 在常规回复被拦截(HOST_FILE_URL_BLOCKED 文案原文取证)。
  · 诚实失败: ReplyMediaFailure {code, label(<=180)} + dropping blocked reply media: reason=code 日志; 逐项失败不吞整体。
  · 根: allowHostWorkspace / workspaceMediaAccess localRoots 沙箱感知可读根; 无沙箱回落 managed media path(resolveAllowedManagedMediaPath, 即入站媒体根)。
- 本轮新取证: .tmp-build-logs/inc326-openclaw-agent-turn-attachments.ts(5668B) —— 入站轮次附件逐项诚实失败: skipping attachment #N (reason) 逐条留痕; AGENT_TURN_ATTACHMENT_MAX_BYTES 10MB; 超时 1000ms; 路径 normalizeOptionalString 归一。
- 检索归档: inc326-search-media-directive(MEDIA: 全库 596 命中) / inc326-search-auto-reply-attachment(59 命中) / inc326-search-outbound-media-directive(90 命中, 首命中 reply-media-paths.ts)。

## 三 行业交叉参照

- 指令语法: openclaw 用 MEDIA:<path> 行指令; 本方融合 inc-286 rich-output-protocol 标签纪律用 [[attach:<path>]] —— 同类不同形; 围栏 ```/~~~ 内不消费纪律与回复指令面一致。
- 根守卫语义: openclaw isPathInside 前缀守卫 ↔ 本方 isPathWithinRoots(resolve + 前缀; 根自身可; 同前缀目录拒)。
- 失败面: openclaw 逐项 {code,label} ↔ 本方 AttachDeliveryOutcome 逐路径 {ok,error} 诚实回报; 上传失败不反噬已送达文本。
- 上传能力复用: FileTransferManager 既有 token 供给(飞书/钉钉/企微铸造; telegram/discord/slack botToken/accessToken 回落)与平台端点零新建。

## 四 设计与实现

1. 新纯函数模块 electron/channel/ReplyAttachDirectives.ts: parseAttachDirectives —— 路径捕获上限 1024 码元(超长按畸形不消费); 围栏 ```/~~~ 行切换, 围栏内不消费; 路径 trim + 去重保序; consumed>0 才边界修剪; text.includes 快速路径。
2. 新模块 electron/channel/AttachDelivery.ts: ATTACH_MAX_PER_MESSAGE=3(防刷屏/防注入放大); UPLOAD_PLATFORM_BY_CHANNEL_KIND 平台映射(im-lark→im-feishu; im-qq/im-wechat/im-whatsapp/im-rocket 无上传面诚实跳过); resolveAttachAllowedRoots(入站媒体根恒在列 + config.attachAllowedRoots 显式扩展); createAttachDelivery(逐路径根守卫 → 上传 → 异常捕获 ok:false 回报)。
3. InboundBridge 接线: parseReplyDirectives 后解析 attach; 正文仅为附件指令时独立投递不发空消息; outbound 文本用剥离后正文; 投递位于失败治理之后 ack 移除之前; deliverAttachments 非致命(try/catch 仅日志); 投递面缺位诚实丢弃留痕。
4. bootstrap 接线: attachDelivery: createAttachDelivery({ resolveRoot: resolveInboundMediaRoot })。
5. 配置面: IMConfig.attachAllowedRoots?: string[](通道级显式扩展根; 配置 UI 挂账)。
6. 提示词面: LlmReplyGenerator SYSTEM_PROMPT 追加附件指令语义句(模型知晓语法与根约束)。

## 五 偏离与如实声明

- 语法偏离: openclaw MEDIA: 行指令 → 本方 [[attach:]] 标签(inc-286 标签面同类纪律融合; 围栏不消费防模型讲解语法误触发)。
- openclaw 常规回复拦截 host-local file: URL 且有 allowHostWorkspace 开关; 本方统一根守卫(入站媒体根 + 配置扩展), 无 file: URL 面 —— 注入面更窄。
- openclaw 沙箱 fsBridge 远程读取(SSH sandbox) —— 本方本地优先, N/A, 如实声明。
- openclaw 入站轮次附件有 10MB/1000ms 预检; 本方指令面不做尺寸预检, 由 FileTransferManager 既有检查承担(不存在/超限 → ok:false)。
- 单消息附件封顶 3 为本方新纪律(openclaw 取证面未见显式封顶; 防刷屏/防注入放大)。
- 附件投递结果当前仅日志面, 未上 IPC/UI(结果可见面挂账)。
- attachAllowedRoots 暂无配置 UI(配置文件可直接编辑; UI 挂账)。
- 本轮不触 IPC 面(通道数与工具数不变)。

## 六 测试

- 新文件 tests/unit/reply-attach-directives.test.ts +7 例: 恒等/单标签/多标签去重保序 + trim/畸形原样(未闭合/路径含右括号/空路径)/围栏不消费/超长不消费/边界修剪。
- 新文件 tests/unit/attach-delivery.test.ts +8 例: roots 纯函数 3 例(缺省根/扩展 + 非字符串丢弃) + 投递编排 5 例(im-lark→im-feishu 映射 + apiBaseUrl 透传/根外诚实丢弃/im-qq 无上传面跳过/封顶 3/异常 ok:false 回报)。
- tests/unit/inbound-bridge.test.ts +3 例(IB-A): 正文 + 附件(文本剥离发送 + 投递面收到正确参数)/仅附件无正文(不发空消息)/投递面缺位(诚实丢弃不崩)。
- 定向 85 例全绿(首轮 1 败为测试文件自身语法多一括号, 测试侧修正, 实现面零修正)。
- 三道门禁: eslint 改动 9 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7404 passed, 0 failed, 16 skipped, 495 文件, 时长 480.48s

## 七 Backlog 增量

- 附件根配置 UI; 附件投递结果 IPC 可见面; 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 落盘防抖; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem created_by/created 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
