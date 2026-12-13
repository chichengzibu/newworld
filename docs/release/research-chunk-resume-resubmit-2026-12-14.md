# inc-292 调研报告 —— 逐块断点续投(openclaw final-text-replay 全量回放的超越面, inc-291 证据链闭合)

日期: 2026-12-14
迭代: inc-292
主题: 逐块断点续投 —— resendFailed 消费部分失败证据 sentChunks 计数, 通道声明 supportsChunkResume 后跳过已投递前缀块不重复投递(openclaw 无对应物, 超越面融合)

## 一 问题与动机

- inc-291 立 sentChunkIds 块级身份证据并持久化台账, 但重投仍全量回放载荷: 部分失败(前 N 块已投递)条目重投时, 已到达平台的 N 块会被原样重发 —— 收件人看到重复消息, 台账证据(已投递至第 N 块)与重投行为脱节.
- inc-291 报告如实挂账: "resendFailed 不消费 sentChunkIds: 逐块跳过已发块需重投路径更深重设计(平台幂等键/逐块断点), 记入 backlog". 本轮闭合该挂账.
- 证据链闭环视角: inc-288 回执全集(哪些块到了平台) → inc-291 部分失败 id 证据(失败时已发块可核对) → 本轮断点续投(证据直接驱动重投行为, 不重复投递). 三层证据从"可核对"升级为"可执行".

## 二 活体取证

本迭代经 api.github.com 代码搜索与 contents 抓取新鲜取证(fetch-inc292r*.cjs, 归档于 .tmp-build-logs):

- 代码搜索 sentChunkIds(repo:openclaw/openclaw): 命中 0 —— openclaw 无块级已发 id 概念.
- 代码搜索 resumeAfter path:src/infra/outbound: 命中 0; skipSent path:src/infra: 命中 0; partial-batch: 命中 0 —— openclaw 恢复面无断点续投/部分批次语义.
- 抓取归档 inc292r-openclaw-src-infra-outbound-delivery-queue-recovery.ts(46791B): 恢复路径为 final-text-replay 全文重放(检索命中 delivery-queue.final-text-replay.test.ts 佐证), 无任何逐块跳过逻辑; 部分发送条目以 unknown_after_send 保留(partially sent before recovery failed; preserving unknown_after_send, L955)后交对账/人工, 不自动跳过已发部分.
- 抓取归档 inc292r-openclaw-src-infra-outbound-delivery-queue-recovery-policy.ts(3336B): canReplayAmbiguousFinalText 以尝试计数上界(FINAL_TEXT_RECOVERY_MAX_ATTEMPTS)有界盲放; resolveUnknownSendReplay blind/proven 二态; isPermanentDeliveryError 永久错误模式表(chat not found / user not found / bot was blocked / forbidden: bot was kicked 等)停止无效重试 —— 后者为我方无对应物, 记入 backlog.
- 结论: 逐块断点续投在 openclaw 无对应物, 本轮为超越面实现; 其可行性前提是分块器输出确定性(同文重分块块边界一致), 我方 MessageChunker 行优先 + 围栏闭合-重开为纯函数确定算法, 满足前提.

## 三 行业交叉参照

- AWS SQS Partial Batch Failure / 幂等生产者实践: 批次中途失败须可识别成功项, 重投只补失败项; 无平台幂等键时, 生产者侧断点(已发前缀)是避免重复投递的最小充分机制.
- Checkpoint/Resume 通用模式: 长序列副作用操作以单调进度标记(此处 = 已投递前缀块数)持久化, 恢复时从标记后续作; 标记必须是绝对位置而非相对计数, 跨多次尝试方可累进.
- 我方栈既有证据面: SendFailureRecord.sentChunks/totalChunks(inc-236 计数) + sentChunkIds(inc-291 id 全集) —— 本轮消费 sentChunks 绝对计数作断点标记, sentChunkIds 继续作人工核对证据不参与续投判定(id 与位置解耦, 通道无 id 回报能力时断点续投仍可用).
- 结论: openclaw 以对账门(inc-282)防重复, 我方在证据齐备时以断点续投直接消除重复源, 对账门保留作无证据/未声明能力通道的回落.

## 四 设计与实现

1. MessageChunker.ts(断点原语):
   - normalizeResumeAfterChunks(value): 仅正整数可信, 其余(undefined/NaN/负数/小数/非数字)归一 0(全量发送, 诚实回落); 纯函数无 IO, 通道与路由共用.
   - sendChunksSequentially 第三参数 options.resumeAfterChunks: 跳过前 N 块不调用 sendOne; 块序号与 ChunkSendError 索引仍按原始位置(sentChunks = 绝对前缀位置: 跳过块 + 本次成功块, 跨尝试累进); N >= 总块数 → 零次调用按成功返回(无剩余可发).
2. 契约(electron/contracts/types.ts):
   - Channel.supportsChunkResume?: boolean —— 可选能力声明(与 typing/reaction/reconcileUnknownSend 同族 opt-in 纪律): 出站文本经确定性分块的通道声明 true; 未声明的通道不接收断点参数.
   - ChannelMessage.resumeAfterChunks?: number —— 仅重投携带, 常规发送不携带(opt-in 消费纪律, deliveryIdentity 同构).
3. 三通道消费(TelegramChannel / DiscordChannel / SlackChannel):
   - 声明 supportsChunkResume = true(chunkForChannelLimit 确定性输出, 同文重分块块边界一致);
   - send() 内 normalizeResumeAfterChunks(msg.resumeAfterChunks) 后传入 sendChunksSequentially;
   - 回复锚首块挂附纪律(Telegram reply_parameters / Discord message_reference / Slack thread_ts 均 index === 0 挂附)在续投下自然满足: 锚已随首块投递, 续投块不再挂附, 不产生重复锚;
   - Slack 投递元数据 partIndex/partCount 仍按原始块位置(证据口径不变).
4. ChannelRouter.resendFailed(断点决策):
   - 条目 partial 且 sentChunks 为正数且通道声明 supportsChunkResume → 发送载荷携带 resumeAfterChunks = sentChunks; 无证据/未声明能力 → 全量回放(旧行为不变, 诚实回落);
   - 成功返回增 resumedChunks 字段(断点续投如实回报跳过块数);
   - 续投再失败: 常规失败路径入记新条目, 新条目 sentChunks 为绝对位置(含跳过块), 下轮重投据此继续累进 —— 断点单调向前, 不回头.
5. 死信面板 UI(src/views/ImManagement.vue):
   - 部分投递条目重投确认框追加断点说明("上次已投递前 N 块, 重投将跳过它们只发送剩余块");
   - 成功提示区分断点续投("已从第 N 块断点续投(前 N 块已投递未重复)")与全量重投.
6. 受益面: DeadLetterAutoRetry 有界自动重投复用 resendFailed, 自动获得断点续投能力, 零改动.

## 五 偏离与如实声明

- 超越面而非融合等价: openclaw 无逐块断点语义(取证 0 命中), 本轮为其缺口实现; 对账门(inc-282)与全量回放保留为回落路径, 不删除.
- 断点标记用 sentChunks 计数而非 sentChunkIds: id 供人工核对, 计数供机器判定; 通道无 id 回报能力(WhatsApp/企微/公众号)时断点续投仍成立 —— 但本轮仅 Telegram/Discord/Slack 三通道声明能力(其余通道同样确定性分块, 声明扩展留 backlog, 避免一轮铺开未逐一取证发送路径).
- sentChunks >= 总块数的病态记录(理论上不出现, 错误只在循环内抛出): 通道侧零次调用按成功返回, 条目移除, 不编造语义.
- 平台幂等键未引入: Telegram/Discord/Slack 均无消息幂等键原语, 断点续投以生产者侧证据为最小充分机制; 跨设备双开等并发发送场景不在本轮范围(单进程模型, inc-280 已声明).
- UI 确认框/提示文案无自动化测试面(el-message-box 与 ElMessage 在视图测试 stub 不渲染), 由类型门禁与人工查看保证.

## 六 测试

- message-chunker.test.ts 追加 5 例(归一仅正整数 / 跳过不调用且索引原始 / N 超界零调用 / 非法 N 回落全量 / 续投中途失败 sentChunks 绝对位置 + sentChunkIds 仅本次已发块).
- ChannelRouter.test.ts 追加 3 例(部分失败 + 能力声明 → resumeAfterChunks 携带 + resumedChunks 回报 + 条目移除 / 未声明能力 → 全量回放 / 无部分失败证据 → 全量回放).
- telegram-channel.test.ts 追加 2 例(真实 HTTP server: 跳过前 2 块只发 1 次请求 + 回执仅本次 id / 非法 N 全量发送).
- DiscordChannel.test.ts 与 slack-channel.test.ts 各追加 2 例(fetch 桩: 跳过前 1 块只发剩余 + 回执仅本次 id / supportsChunkResume 能力声明).
- 定向: 5 测试文件 144 passed / 0 failed / 5 skipped(149 例), 零回归.
- 门禁: eslint 改动 12 文件 0 错 0 警 / vue-tsc 0 错 / tsc(node) 0 错; 全量 Vitest tests/unit 473 文件 7018 passed / 0 failed / 16 skipped.

## Backlog 增量

- openclaw isPermanentDeliveryError 永久错误模式表融合: 永久错误(会话不存在/用户不存在/bot 被拉黑/被踢)停止有界自动重投, 省无效尝试(取证已归档 inc292r-...-recovery-policy.ts).
- 断点续投能力声明扩展至 WhatsApp/企微/公众号(同为确定性分块, 需逐一取证发送路径无首块特挂状态).
- 平台幂等键面(Telegram/Discord/Slack 均无原语, 上游提案跟踪).
- 断点续投与跨尝试对账门的协同可视化(台账条目展示"可断点续投"徽标).
