# 调研报告: 部分结果披露面 —— 分块转写失败时已得文本不丢(inc-388)

## 一 问题与动机

inc-386/387 把超限长语音做成分块/切点转写, 但失败纪律是整体诚实: 任一段失败 → 整体
ok:false, 已成功段的文本一并丢失 —— 用户发一条 3 段语音, 第 2 段转写失败, 第 1 段的
文本也消失, 告知行只剩原因。流式 ASR 工业面早已把部分结果作为一等公民(salute-speech
proto enable_partial_results 显式开关 + eou final 标记; Twilio Transcription
partial_results 通道契约), 批量分块转写的失败披露(部分结果 + 诚实失败并存)无平台级
先例 —— 本面融合: 失败照旧诚实(ok:false), 但已得文本随失败披露, 不静默丢弃。

## 二 取证

(2026-12-15, GitHub API 检索 + raw 活体, 归档 .tmp-build-logs/inc388-*)

- salute-developers/salute-speech recognition/v2/recognitionv2.proto
  (inc388-salute-recognition-proto.txt 5411B 活体): `OptionalBool enable_partial_results
  = 7` —— 部分结果是显式一等开关; `bool eou = 3 // marks final result for this utterance`
  —— partial/final 双态契约工业先例。
- hyqibot/token-free-openclaw(openclaw 变体)twilio/twiml/voice_response.py
  (inc388-tfo-voice-response.py.txt 108352B 活体): Twilio `<Transcription partial_results>`
  "Indicates if partial results are going to be send to the customer" + partial_result_callback
  缝 —— openclaw 生态把部分结果披露作为通道契约面。
- 搜索面: "partial transcript" language:typescript total=5489; "partialContent" transcription
  total=392; "partial_result" transcription total=124(inc388-search-*.txt 归档)—— 生态
  活跃但均为流式实时面; 批量分块失败披露无平台级先例。
- 本仓既有面: inc-385 失败披露(openclaw marker 纪律: 失败不静默消失, 有界模型可见提示;
  200 字符截断 + 同因去重聚合 + 溢出折叠)—— 本面在同一告知行内融合部分结果, 预算纪律
  同源(部分文本 200 字符帽与 error 同量级)。

## 三 行业交叉参照

- salute-speech: partial/final 双态契约等价 —— 本方 LlmResponse.partialContent 仅失败时
  存在(非空才披露, 诚实缺位), 流式面为实时增量, 本方为失败快照披露(语义差异如实)。
- openclaw 生态(Twilio 契约): 部分结果发给客户是一等契约 —— 本方经失败告知行模型可见
  (userContent, 不进存档回合, inc-385 同纪律)。
- gbrain/whisperX: 无批量失败披露先例(如实)。Hermes/codex/deepseek harness/workbuddy:
  无公开证据(如实)。

## 四 设计与实现

- types.ts: LlmResponse.partialContent?: string —— 仅失败且部分文本非空时存在(成功响应
  无此字段, 零回归)。
- AudioTranscription.ts: transcribeChunkedViaProvider reject(error, partial?) 双参;
  两个披露点携带 texts.join(' '): 逐段上传失败(段 i 失败, 段 1..i-1 已得)与逐段大小
  复检失败; 分段前/分段中失败无部分可披露(不携带, 诚实缺位)。LlmClient 直传内核响应,
  partialContent 自动透传(零改动)。
- LlmReplyGenerator.ts: transcribe 回调非 ok 且无 CLI 回退 → throw 的 Error 挂
  partialContent 属性(类型守卫字符串); 有 CLI 回退 → CLI 全文重试(CLI 成功则部分结果
  无意义; CLI 亦失败则以 CLI 错误为准 —— v1 不在 CLI 路径披露 provider 部分结果, 如实
  声明挂账)。
- InboundAudioOffload.ts: InboundAudioFailure.partialContent?: string;
  INBOUND_AUDIO_FAILURE_PARTIAL_MAX_CHARS=200(与 error 帽同量级); transcribeInboundAudio
  catch 从 err 提取 partial(字符串守卫 + trim + 有界截断);
  formatInboundAudioFailureNotice 形态 '语音 label: 转写失败: <原因> (部分已得: <部分>)',
  去重键 (label, error) 不变(同因聚合 ×N 取首条部分结果, 有界), 溢出折叠不变, 告知行
  侧部分文本二次截断保险。
- 无用户旋钮(披露恒启用: 部分结果不丢是严格更优, 无关闭理由)。

## 五 偏离与如实声明

- CLI 回退路径不披露 provider 部分结果(v1; CLI 全文重试语义下部分结果无意义, 挂账可选面)。
- 部分结果进告知行 → 模型可见(userContent), 与 inc-385 同纪律; 长度有界(原因 200 +
  部分 200)。
- 同因去重聚合时部分结果取首条(不同部分文本不拆条 —— 有界预算纪律优先)。
- 单次转写面(非分块)无部分结果概念(整文件单请求)—— 字段不出现, 零回归。
- 既有 inc-385 测试 toEqual 精确对象断言不改而通过 = 披露形态对无部分失败零回归验证。

## 六 测试

- tests/unit/audio-transcription.test.ts 追加 inc-388 describe 净 4 例: 中段失败披露
  partialContent 'seg1' / 首段失败无 partialContent / 逐段大小复检失败披露 / 成功无
  partialContent 零回归钉死。
- tests/unit/inbound-audio-offload.test.ts 追加 inc-388 describe 净 6 例: 抛出错误挂
  partialContent 收集 / 无 partialContent 形态不变 / 200 字符有界截断(常量钉死) /
  告知行形态融合 / 去重聚合取首条 + 无部分形态不变 / 告知行二次截断保险。
- tests/unit/llm-reply-generator.test.ts 追加 LG-15 净 3 例: 告知行融合部分结果 /
  成功路径零回归 / CLI 回退路径部分结果不披露(v1 声明)。
- 定向回归: 7 文件 224/224 全绿(既有 inc-343/380..387 组不改而过 = 零回归验证)。
  vue-tsc --noEmit 0 错; eslint 改动 7 文件 0 错 0 警。
- 全量 Vitest 8265 passed, 0 failed, 36 skipped, 575 文件, 时长 600.04s。

## 七 Backlog 增量

- 本面兑现: 部分结果披露(分块失败已得文本不丢; 流式 partial/final 契约的批量失败快照融合)。
- 新挂账(优先序): CLI 回退路径 provider 部分结果披露(可选面); 段间上下文拼接
  (whisperX conditioning 方向); VAD 阈值每通道调优面; -c copy 无损分段选项(小文件快
  路径); CLI 面分块; 段间时间戳偏移拼接(字幕向)。
- 既有挂账(不变): 确定性告知面(不经 LLM 转述直达通道, 较重面); 失败 kind 进错误契约
  (枚举化); echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面;
  理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫;
  isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及
  归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit
  契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件
  面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览;
  EventBus 历史面持久化可选面; fsync 可选面。