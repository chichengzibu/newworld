# 调研报告: 入站语音转写失败披露面 —— 失败事实不再静默消失(inc-385)

## 一 问题与动机

inc-384 把转写失败分类(format/auth/rate/server/other)与可操作指导装进了错误契约,
但指导止步于 main 进程: transcribeInboundAudio 逐项 catch 静默跳过(诚实降级纪律),
告知行从未抵达用户 —— 用户发语音后 bot 毫无反应, 与 bot 宕机不可区分。

生态同构痛点(本轮活体取证): zeroclaw#11764 "WhatsApp Web drops an untranscribed
voice note without telling the sender"(五种 None 形态仅日志, 发送者永远等不到回复);
wacrm#8 "show why a transcription failed"(真实错误只写服务器日志 → 难排查, 修复 =
注记携带真实错误文本 200 字符封顶)。openclaw 以 media-understanding 标记族闭合了
同构缺口(失败/跳过音频仍有模型可见标记, 有界预算, 不进存档回合)。

本面目标: 失败事实(含 inc-384 分类指导)成为有界、模型可见的告知行进用户内容,
通道用户经回复如实获知"哪条语音未能转写与原因"; 不新增 IPC/UI 面(桌面聊天面不
转写, 如实)。

## 二 取证

(2026-12-15, GitHub API 活体/检索, 归档 .tmp-build-logs/inc385-*)

- openclaw/openclaw master 活体实取(标记族四件):
  - docs/nodes/media-understanding.md(36416B, inc385-oc-media-understanding-doc.md):
    至多 5 个 skip marker/消息, 超出折叠中性汇总 [<n> more attachments skipped];
    文件/图片/音频/视频共享预算("junk attachments cannot grow the prompt without
    bound"); 未处理媒体获有界模型可见标记, 失败/跳过音频仍有标记; 标记进模型输入、
    不进存档回合。
  - packages/media-understanding-common/src/format.ts(6556B, inc385-oc-mu-format.ts):
    renderMediaAttachmentDisposition 封闭处置枚举 → 标记文本, failed → [Audio
    attachment could not be analyzed (HTTP <status> code=<code>)] —— 状态码/错误码
    结构化进标记; applyAttachmentMarkerBudget MAX_SKIPPED_FILE_MARKERS=5 + 溢出汇总;
    normalizeDecisionReason/summarizeDecisionReason 原因归一(剥前缀/按 : 截断)。
  - src/media-understanding/file-attachment-outcomes.ts(5600B): 封闭 outcome 枚举
    (unsupported-format/policy-rejected/read-failure 等 8 类); 标记安全化
    (sanitizeMimeType 正则白名单 <=100 / markerSafeLocalPath 字符白名单 <=300 +
    .. 段拒收); 可操作指导(unsupported-format 标记告诉模型恢复路径, "do not ask
    the user to paste the contents")。
  - src/media-understanding/apply.ts(12666B) + audio-preflight.ts(4130B): mediaMarkers
    由 disposition 渲染 consumesMarkerBudget 后进 ctx.agentText/Body; 转写失败
    logVerbose 日志面(用户面经标记族)。
- zeroclaw-labs/zeroclaw #11764(open, inc385-issue-zeroclaw-drop-voice.json): 期望
  行为 = 同聊天回一句短说明带原因(未配置/过长/下载失败/转写失败/无识别), 风格参照
  #10620 channel-telegram-voice-drop-*; 告知只发正常回复会去的会话(门控对齐)。
- shubi92/wacrm #8(open, inc385-issue-wacrm-show-why.json): 注记携带真实错误文本
  200 字符封顶, API key 永不进注记; 5xx 重试一次 4xx 不重试。
- inc385-issues-voice-fail-issues.json: "transcription failed" voice message bot
  total=1097; inc385-search-ts-transcribe-fail.json: total=1898 —— 静默丢弃是生态
  普遍痛点。
- 本仓既有面: FailureCauseClassifier(inc-265/269 分类签名纪律) + FailureNoticeGuard
  (inc-263..272 回复级失败回执治理) —— 转写失败非回复级失败, 不复用守卫仅复用纪律。

## 三 行业交叉参照

- openclaw: 标记族纪律(封闭处置枚举 + 有界预算 + 溢出中性汇总 + 原因归一 + 标记
  安全化 + 可操作指导)→ 本面逐项等价(失败收集缝 + 3 行封顶 + 溢出汇总 + ×N 聚合
  + 200 字符截断 + 指导随 inc-384 hint 进原因面)。
- zeroclaw: "一句短说明带原因" + 门控对齐 → 本面经 LLM 转述等价(系统提示钉住语义;
  门控由 InboundBridge 入站门承担, 告知行仅随正常回复路径)。
- wacrm: 200 字符封顶 + 真实错误进注记 → 本面同构(INBOUND_AUDIO_FAILURE_ERROR_MAX_CHARS=200);
  其 5xx 重试一次本方未做(riffado permanent 纪律, 挂账)。
- ActiveHarness: 错误映射文档(inc-383/384 归档)→ 分类指导已在错误契约, 本面送达。
- Hermes/codex/deepseek harness: 无公开入站语音失败披露面证据(如实)。

## 四 设计与实现

- InboundAudioOffload.ts: transcribeInboundAudio 新增 onFailure?: (failure:
  InboundAudioFailure) => void 收集缝(可选, 缺位零回归); catch 分支收集
  {label, error}(err.message 兜底 'transcription failed'; 空转写非失败保持跳过)。
  InboundAudioFailure 接口 + INBOUND_AUDIO_FAILURE_ERROR_MAX_CHARS=200 +
  INBOUND_AUDIO_FAILURE_NOTICE_MAX=3 常量。
- formatInboundAudioFailureNotice 纯函数: 空列表 → 空串; 单条原因 200 字符截断
  (生成侧已截断, 第二道保险); 同 (label, 原因) 去重聚合 ×N(openclaw 原因归一纪律);
  3 行封顶 + 溢出折叠中性汇总 '还有 N 条语音失败提示未展示'(openclaw 预算纪律);
  形态 [入站语音失败提示] 语音 <label>: 转写失败: <原因> / ...。
- LlmReplyGenerator.ts: audioFailures 收集 → audioFailureText → textParts(仅入
  userContent, 不进存档回合 —— openclaw marker 同纪律); SYSTEM_PROMPT 增失败告知行
  语义(如实转述原因与建议, 不得假装已收到并理解语音); provider 面与 CLI 面同缝
  收集(CLI 失败错误文本同纪律进告知行)。
- 不做: 5xx 重试(wacrm#8 有先例, riffado permanent 纪律挂账); 确定性注入回复
  (单轮 chat 架构, LLM 转述 + 系统提示钉住); 空转写(CLI ok 空文本)入失败面(挂账)。

## 五 偏离与如实声明

- openclaw 标记为封闭处置枚举渲染(8 类 kind); 本方失败面为错误文本透传(inc-384
  错误契约已结构化 status+hint) —— 语义等价, 结构未枚举化(挂账: 失败 kind 进契约)。
- openclaw 预算 5 marker/消息(多能力共享); 本方 3 行封顶 = 本模块 maxCount 3 天花板
  对齐(候选至多 3, 溢出为防御缝)。
- 告知行经 LLM 转述而非确定性消息: 单轮 chat 回复架构下 textParts 是唯一注入缝;
  系统提示钉住"如实转述"语义, LLM 仍可能省略 —— 诚实声明, 挂账: 确定性告知面。
- 空转写(CLI 面 ok:true 空文本)不入失败面(openclaw 视成功空 text 为 '无语音');
  语义差异挂账不擅动。
- 桌面聊天面不转写(rg src 无 transcribeAudio 调用方, 如实) —— 本面仅 IM 通道回复侧。
- 告知行不进存档回合: textParts 仅入 userContent(与事实行/理解行同纪律)。

## 六 测试

- tests/unit/inbound-audio-offload.test.ts 追加两个 describe 净 12 例: 失败收集缝 5
  例(失败 → onFailure 收集 label+error, 成功/空转写不收集; 超时亦收集; onFailure
  缺位零回归; 空 bytes/无效项不触发; 缺 label 回落 未知资源) + 告知行 7 例(单条
  形态; 多失败 / 连接 + ×N 聚合; 200 字符截断; 缺/空白 label 回落 + 空 error 跳过;
  空/非数组/全无效 → 空串; 溢出中性汇总; 常量钉住)。
- tests/unit/llm-reply-generator.test.ts 追加 LG-12 净 4 例: provider 转写失败 →
  告知行进用户内容(原因与建议如实); 成功 → 无告知行(零回归); CLI 转写失败 → 同
  纪律收集; 系统提示声明失败告知行语义。
- 定向回归: 2 文件 68/68 全绿(inbound-audio-offload + llm-reply-generator)。
- vue-tsc --noEmit 0 错; eslint 改动 4 文件 0 错 0 警。
- 全量 Vitest 8189 passed, 0 failed, 36 skipped, 575 文件, 时长 602.79s。

## 七 Backlog 增量

- 本面兑现: 转写失败原因 UI 提示面(聊天面) —— 失败事实经告知行进用户内容。
- 新挂账(优先序): 确定性告知面(不经 LLM 转述的直达通道, 较重面); 失败 kind 进错误
  契约(枚举化, openclaw 封闭处置等价); 多段语音分块上传面(VAD 分段/prism 大文件
  建议方向); 5xx 瞬态重试面(riffado/wacrm 交叉, 需谨慎)。
- 既有挂账(不变): echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式
  探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫;
  isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及
  归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit
  契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件
  面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览;
  EventBus 历史面持久化可选面; fsync 可选面。