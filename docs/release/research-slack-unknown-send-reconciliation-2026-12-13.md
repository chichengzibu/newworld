# 调研: Slack 未知发送对账(inc-280)

日期: 2026-12-13. 主题: SlackDeliveryReconcile 未知发送对账 —— 持久投递元数据标记 + 会话历史扫描 + 证明已发视为成功(inc280 归档: send.ts / delivery-queue-reconciliation.ts / channel.ts, openclaw 融合等价).

## 一、问题与动机

- 投递确定性分类器(inc-241)能回答「重投会不会重复」, 但歧义失败(HTTP 5xx / 网络中断)仍有两个坏结局: 平台实际已投递(假失败 —— 用户看到失败提示, 消息实际已在会话; 人工重投制造重复)或确实未投递(用户需重投才能送达).
- openclaw 的做法: 发送时为每条消息挂持久投递元数据标记(delivery_id + 分块坐标 + 签名), 未知发送失败时扫描会话历史对账标记 —— 证明已发(全部 part 齐)→ 视为已发, 不再重投; 该机制不依赖本地发送状态, 不需要额外存储.
- 本项目价值: Slack 歧义失败不再制造假失败; 死信重投的歧义条目从「先确认防重复」升级为「先对账证明」, 重复投递风险从源头消除.

## 二、活体取证(本轮 api.github.com contents 端点实取, 归档 .tmp-build-logs/inc280-*)

1. extensions/slack/src/send.ts(37482B, sha 6363b2b): 常量族(L71-79) —— 元数据事件名 openclaw_delivery + 四标记键 delivery_id / part_index / part_count / signature + SLACK_RECONCILE_LOOKBACK_MS = 30s / CLOCK_SKEW_MS = 5min / LIMIT = 100 / MAX_PAGES = 10; createSlackDeliveryMetadataId = sha256(queueId).base64url(公开标记与秘密键分离 —— 标记对会话可见, 原始 queueId 不入元数据); createSlackDeliveryMetadataSignature = HMAC-SHA256(key=queueId, data=JSON.stringify([event, channelId, threadTs ?? 空串, partIndex, partCount])).base64url(签名绑定通道/线程/分块坐标 —— 伪造标记须持原始 queueId); withSlackDeliveryMetadata: 无 queueId → 元数据原样(诚实无标记), 有 → marker 合入 event_payload; 发送端挂载 L905 块路径(partCount 1) / L1010 分块路径(partCount = messages.length, 签名 threadTs = 实际发送 threadTs); scanSlackConversationForDelivery: 分页扫描(limit 100, cursor, 页预算 10) conversations.replies(线程) / conversations.history(通道), include_all_metadata 查询; 标记匹配 = delivery_id 相等 + part 坐标整数有效(0 <= partIndex < partCount, partCount > 0) + 签名 safeEqualSecret 常量时比较; 证据序 none(0) < partial(1) < conflict(2) < complete(3); 冲突(同 partIndex 异 messageId 或 partCount 不一致) → unresolved 不可重试; 完整(全部 part 齐) → sent(首 part messageId + 线程 ts 取首 part 或扫描线程); 耗尽 → partial/none unresolved 可重试(retryCount < 2); 页预算尽 → unresolved 可重试; reconcileSlackUnknownSend: deliveryId 必备(缺 → unresolved 不可重试); 扫描窗 = 发送时刻 - lookback - skew .. + skew; 读/写双客户端先读后写取证据序最优; 外层 catch → unresolved 可重试(retryCount < 3); formatSlackTimestampFromMs = (max(0,ms)/1000).toFixed(6).
2. src/infra/outbound/delivery-queue-reconciliation.ts(3811B, sha 11a856d): 平台对账基座 —— needsUnknownSendReconciliation(recoveryState = send_attempt_started / unknown_after_send); buildUnknownSendContext(queueId = 队列条目 id, 跨重试稳定); reconcileUnknownQueuedDelivery(能力门控 reconcileUnknownSend === true; 对账自身失败 → warn + unresolved 可重试); buildReconciledSentResult(证明已发 → 构建已发结果, 不再重投).
3. extensions/slack/src/channel.ts(28325B): 钩子注册 reconcileUnknownSend: true + kinds {text: true} + handler 委派 reconcileSlackUnknownSend.
4. 代码搜索(search/code, 令牌鉴权): reconcileSlackUnknownSend 命中 3 文件(send/channel/专门测试); ChannelMessageUnknownSendContext 命中 8 文件(平台基座 + 通道适配器 + plugin-sdk 契约面) —— 对账面为平台级完整机制.

## 三、行业交叉参照

- 持久标记优于本地状态: openclaw 不在本地存储记「我发没发」, 而把身份写进平台消息元数据, 对账时看平台事实 —— 本地状态丢失(崩溃/重启)不影响对账.
- 公开身份与秘密键分离: delivery_id = sha256(queueId) 公开标记(会话历史可见, 仅自产自扫); 签名密钥 = 原始 queueId 秘密(伪造标记须持秘密); 签名再绑定通道/线程/分块坐标, 防坐标移植.
- 证据序裁决: none < partial < conflict < complete; 冲突不可重试(数据矛盾比数据缺失更危险, 重试只会加剧重复); 不完整/耗尽可重试(retryCount 有界).
- 时间窗纪律: 扫描窗 = 发送时刻 - lookback - 时钟偏移 .. + 时钟偏移 —— 覆盖平台与本机时钟漂移, 不全量扫历史(页预算 10).
- 读写双客户端: 先读后写取证据序最优(openclaw 双 token 模型).

## 四、设计与实现

- SlackDeliveryReconcile.ts(新, 纯函数 + 可注入 lookup): SLACK_DELIVERY_METADATA_EVENT = newworld_delivery + 四键族(newworld_delivery_id / _part_index / _part_count / _signature); 常量 LOOKBACK 30s / CLOCK_SKEW 5min / LIMIT 100 / MAX_PAGES 10 同口径; createSlackDeliveryIdentity(sha256 base64url, 空 → undefined); createSlackDeliverySignature(HMAC-SHA256 坐标绑定); withSlackDeliveryMetadata(marker 合入 event_payload, 无身份原样); formatSlackTimestampFromMs; safeEqualStrings(timingSafeEqual); scanSlackConversationForDelivery(openclaw 全语义: 分页 / 坐标校验 / 签名比较 / 证据序 / 冲突裁决 / 页预算); reconcileUnknownSlackSend(窗口 + 扫描 + 异常可重试 retryCount < 3); SLACK_RECONCILE_REQUEST_TIMEOUT_MS = 10s(本项目加项: 对账请求有界超时).
- SlackChannel.ts 发送边界对账: identity = 每次 send() 内 randomUUID()(通道内部事实, 不入 ChannelMessage 契约); sentAt 每次尝试记录; 每块 body 挂 metadata(withSlackDeliveryMetadata, partIndex/partCount 绑定实际坐标); 失败边界 classifyDeliveryCertainty(inc-241 单一真源) != definitely-not-delivered → reconcileUnknownSlackSend; 证明已发 → 视为成功(warn 日志 + 线程参与记录 + send:ok 发布 + info 日志 + return, 不抛错); unresolved → 原错误保留; 对账自身异常一律非致命(warn).
- 触发点单一真源: inc-241 分类器决定「要不要对账」(5xx/网络歧义/平台业务错误 → 对账; 4xx/连接未建立 → 不对账), 本模块决定「到底发没发」—— 两层各司其职.

## 五、偏离与如实声明

- 无持久队列: openclaw queueId = 队列条目 id(跨重试稳定, 重投对账可延续原身份); 本项目单进程直接发送, 身份 = 每次 send() 内 randomUUID(), 死信重投为新身份新尝试 —— 跨尝试身份对账(重投前先对账原尝试)记 backlog(需台账级集成).
- 对账触发点 = 发送边界: openclaw 队列在 send_attempt_started / unknown_after_send 态对账; 本项目在 SlackChannel.send 失败边界对账(时机等价: 失败已发生, 平台状态未知).
- 单 token 模型: openclaw 读/写双 token 双客户端; 本项目单 botToken(扫描与发送同 token) —— 缺读取 scope 时扫描失败 → unresolved(诚实降级, 与 openclaw 缺读 token 同路径).
- 有界超时替代 DNS 重试: openclaw withSlackDnsRequestRetry —— 本项目对账请求 10s 硬超时(有界纪律同精神).
- 标记命名 newworld_* 族(openclaw openclaw_* 同位): 标记仅本系统自产自扫, 命名不影响对账语义.
- 平台业务错误也触发对账: channel_not_found 等业务错误经 inc-241 落 unknown → 触发对账(有界成本: 一次分页扫描; 无标记则原错误保留, 行为不变).

## 六、测试

- slack-delivery-reconcile.test.ts +35 新增(SR-1 身份 3: 确定性 / 空 → undefined / 异身份互异; SR-2 签名 5: 确定性 / 绑定 channelId / 绑定 threadTs / 绑定分块坐标 / 绑定身份; SR-3 元数据 3: 创建 / 合入既有 / 无身份原样; SR-4 时间戳 2: 6 位小数 / 负值归零; SR-5 常量时比较 4: 相等 / 不等 / 长度异 / 非字符串; SR-6 扫描 12: 单 part 完整 / 多 part 完整排序 / partial 可重试 / 耗尽 retryCount 纪律 / 冲突不可重试 / 分页 cursor / has_more 无 cursor / 页预算尽 / 非法坐标跳过 / 签名不匹配跳过 / 错误 delivery_id 跳过 / 非数组缺 ts 容忍; SR-7 入口 6: 扫描窗 / 身份缺位不发扫描 / threadTs 作用域 / 异常可重试 retryCount<3 / sent 传递 / 证据序单调), 0 → 35.
- slack-channel.test.ts +6(SI: SI-1 元数据标记挂载四键 / SI-2 HTTP 500 + 历史证明已发 → 视为成功不抛错 + 线程参与记录 / SI-3 无标记 → 原错误保留 / SI-4 HTTP 404 确定失败不对账 / SI-5 多块 part 坐标互异签名 / SI-6 对账异常非致命), 10 → 16; 5 处严格 toEqual 改 toMatchObject(body 现携带 metadata 字段, 行为语义不变).
- 投递身份钉住方法如实: 文件级 vi.mock node:crypto 经 importOriginal 保留真实 crypto 原语, 仅 stub randomUUID 返回固定身份(真实 createHash/createHmac/timingSafeEqual 参与标记构造与校验).
- 定向 3 文件 104 passed 绿(SR 35 + slack-channel 16 + inbound-bridge 53 回归).
- channel-send-guard.test.ts inc-236 用例断言更新(行为变化如实): 第二块平台拒绝场景 fetch 次数 2 → 3 —— 歧义失败(ChunkSendError sentChunks > 0 → possibly-delivered)增加一次 inc-280 对账历史扫描, 无标记 → 原错误保留, ChunkSendError / sentChunks / 错误消息语义不变, 用例名相应更新.
- 过程修复如实: tsc -p tsconfig.node.json 报 TS2345(config.botToken 闭包内 string | undefined) —— 守卫后 const botToken 捕获再入闭包.

## 七、全量

- 全量: 7034 passed / 0 failed / 36 skipped(7070 例; 519 文件: 517 passed + 2 既有环境门控 skip, 542.05s; 较 inc-279 基线 6993/0/36 位移恰为 +41 例净增 —— SR 35 + SI 6, 零回归; 文件数 518 → 519).
