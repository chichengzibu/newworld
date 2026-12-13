# inc-320 调研报告 —— 飞书 post 富文本入站映射融合(parseFeishuPostContent)

日期: 2026-12-14
迭代: inc-320
主题: 飞书 post 富文本入站缺口填补 —— openclaw extensions/feishu/src/post.ts parsePostContent 渲染族融合等价

## 一 问题与动机

- FeishuCallbackServer 此前只映射 text 消息, post 富文本(title + 段落 + 行内元素)被静默 ignored —— 飞书群内发送的富文本消息在入站面完全丢失。
- openclaw extensions/feishu/src/post.ts 具有完整 parsePostContent/renderPostContent 渲染族(十一 tag 分支 + 行内样式 + 转义 + 围栏自适应 + locale 载荷 + 回落字面量), 本轮融合等价补缺。
- isMentionForwardRequest(转发治理)经 inc-319 耦合分析判定与 openclaw 去抖合并 + ctx.mentionTargets 架构深耦合, 单独移植单薄; 如实挂账, 转做本更实缺口。

## 二 活体取证

- 本轮新增取证(api.github.com contents 活体实取, 归档 .tmp-build-logs):
  · inc320-openclaw-feishu-post.ts(9653B, openclaw/openclaw extensions/feishu/src/post.ts 全文): FALLBACK_POST_TEXT = [Rich text message]; MARKDOWN_SPECIAL_CHARS 转义字符集; wrapInlineCode 围栏自适应(最长反引号串 + 1, 首尾反引号加空格); applyInlineStyles 四样式包裹(bold/italic/underline/lineThrough, bold 先 italic 后); renderLinkElement 三形态(text+href / 仅 href 回落 / 仅 text)与 href 特殊字符转义(括号反斜杠 空白 URL 编码); renderMentionElement user_name → user_id → open_id 优先序; renderElement 十一 tag 分支(text/a/at/img/media/emotion/md/lark_md/br/hr/code/code_block+pre); code_block 语言白名单 + matchAll 围栏自适应 + CRLF 归一 + 尾部换行不重复; toPostPayload/resolveLocalePayload locale 载荷解析; renderPostContent 外层 try/catch 永不抛。
  · inc320-openclaw-feishu-message-content.ts(10270B)与 inc320-openclaw-feishu-monitor-message-handler.ts(16786B): 消息内容分发与 handler 消费面取证 —— post 与 text 并列处理, 消费面走同一入站管道(无 post 专属分支)。

## 三 行业交叉参照

- 回落字面量取 openclaw 原文 [Rich text message](对标可比性优先, 不做本地化)。
- markdown 转义字符集为 openclaw 原正则同字符类(反斜杠 反引号 星号 下划线 花括号 方括号 圆括号 井号 加号 减号 感叹号 竖线 大于号 波浪号)。
- 围栏自适应语义: 行内代码围栏 = 最长反引号串 + 1 且首尾反引号加空格; 代码块围栏自 3 起取 max(串长 + 1)。openclaw 以 matchAll 取完整匹配串 —— 我方初次转写误以 match 字符串数组的 run[0] 为单字符, 致围栏自适应失效, 被新增测试捕获后修正为 run.length(与 matchAll 语义等价)。

## 四 设计与实现

1. 新模块 electron/channel/FeishuPostContent.ts: FEISHU_POST_FALLBACK_TEXT + parseFeishuPostContent(纯函数无 IO)。渲染覆盖 text/a/at/img/media/emotion/md/lark_md/br/hr/code/code_block/pre; style 四样式; markdown 特殊字符转义; locale 载荷解析(直接形态 → parsed.post → 嵌套值逐一探测); JSON 解析失败/无有效载荷/空渲染/内部渲染异常 → 回落字面量(openclaw renderPostContent 外层 try/catch 等价 —— 永不抛)。
2. FeishuCallbackServer.parseFeishuEventPayload: message_type text + post 双类型分支; post → parseFeishuPostContent(content).text; 其余类型诚实保持 ignored(无媒体管道)。下游共享守卫(text 非空 ≤ MAX_TEXT_LENGTH)与 inc-318 normalizeFeishuMentionText 不变(post 文本无占位键 → 原样直通)。
3. 测试捕获并修正实现 bug 一处: renderCodeBlockElement 围栏自适应 run[0].length → run.length(见三)。

## 五 偏离与如实声明

- attachments 面不移植: img/media 仅渲染占位符 ![image] / [media](openclaw renderMediaPlaceholders 缺省 true 等价), image_key/file_key 不收集 —— 本项目 v1 无媒体管道, 收集键是死数据; 媒体管道挂账 backlog(post 占位符真实化的前置)。
- mentionedOpenIds 不收集(openclaw 消费面 = 出站 at 渲染; 我方消费面挂账 backlog, 与 extractMentionTargets 同源)。
- CommandSource at 区间保护不移植(与 inc-318 同偏离声明: 无命令源管道, 区间元数据无消费方)。
- isMentionForwardRequest 转发治理本轮不做: 与 openclaw 去抖合并 + ctx.mentionTargets 深耦合, 单独移植单薄 —— 挂账并待续找我方真实消费面。

## 六 测试

- 新文件 tests/unit/feishu-post-content.test.ts +20 例: 回落字面量 / title 段落纪律(空行相接 段落换行 整体 trim) / text 转义 / 四样式 + bold italic 组合 / 链接三形态 + href 转义 / at 优先序 + 转义 / img media 占位符 / emotion 优先序 / md lark_md 直通 / code 围栏自适应三形态 / code_block 语言白名单 + 围栏自适应 + CRLF 归一 + 尾部换行 / 未知 tag + 非对象元素 / 非数组段落跳过 / locale 两形态 / 六失败回落(坏 JSON 空串 数组 无 content 空段落 空段落组) / 结果仅 text 键(偏离钉死)。
- tests/unit/feishu-callback-server.test.ts 追加 describe inc-320 +4 例: post 富文本渲染入站(群回复目标 chat_id 核对) / JSON 解析失败回落字面量 / 空渲染回落字面量 / image 仍 ignored(诚实缺位钉死)。
- 定向(feishu-post-content + feishu-callback-server + feishu-mention-normalization)110 例全绿; 三道门禁: eslint 改动 4 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7277 passed, 0 failed, 16 skipped, 487 文件, 时长 468.21s

## 七 Backlog 增量

- 媒体管道(image/file 附件下载面, post img/media 占位符真实化); extractMentionTargets 出站 at 渲染; isMentionForwardRequest 转发治理(消费面待找); 提及归一 Telegram/Discord 侧对称盘点; 多账号身份键路由; fetchMessage 作者核对与 chatId 回落; listPinnedMessages limit 契约扩展; 落盘防抖合并写; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投能力声明扩展; 置顶事件面板自动刷新; PinnedItem created_by/created 第二时刻源。
