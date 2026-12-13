# inc-293 调研报告 —— 永久投递错误识别(openclaw isPermanentDeliveryError 融合等价, 自动重投止损)

日期: 2026-12-14
迭代: inc-293
主题: 永久投递错误识别 —— 平台明确拒绝(会话不存在/bot 被拉黑/被踢等)入记 permanentError 标记, 有界自动重投失去资格转人工裁决(openclaw delivery-queue-recovery-policy isPermanentDeliveryError 融合等价)

## 一 问题与动机

- inc-242 立有界自动重投: 确定未投递条目每分钟自动重投至多 3 次。但「确定未投递」不等于「重投有意义」—— 会话已注销、bot 被拉黑/被踢出群、目标用户不存在这类平台明确拒绝, 3 次自动重投全部必然失败: 消耗有界重试预算、每轮尝试留痕刷台账、冷却计数被无意义失败推高(可能臂冷却拖累同通道其他正常消息)。
- openclaw 以此为恢复前置门: isPermanentDeliveryError 命中即停止恢复重放(平台事实已定, 重试不改变结果), 把重试预算留给瞬态错误。
- 人工重投面同样受益: 死信面板对永久失败条目应可见标记, 重投前如实警示「大概率再次失败」, 由运营者裁决(改目标/放弃)而非盲投。

## 二 活体取证

取证材料为 inc-292 轮已归档活体实取(本轮复核消费, 无新增抓取必要):

- .tmp-build-logs/inc292r-openclaw-src-infra-outbound-delivery-queue-recovery-policy.ts(3336B): PERMANENT_ERROR_PATTERNS 十条正则(均 /i):
  no conversation reference found / chat not found / user not found / bot.*not.*member /
  bot was blocked by the user / forbidden: bot was kicked / chat_id is empty /
  recipient is not a valid / ambiguous .* recipient / User .* not in room;
  isPermanentDeliveryError(error) 对错误文本逐模式 test, 命中即永久 —— 恢复策略据此停止重放。
- 消费位置交叉核对: delivery-queue-recovery.ts(46791B, inc292r 归档)恢复扫描以永久错误短路重试预算消耗(skippedMaxRetries 同族有界纪律)。
- 我方错误文本形态核对(TelegramChannel.ts L119/L124 实取): 通道抛错含平台 description 原文
  ("Telegram {method}: API {error_code} {description}"), Telegram 系措辞可直接被模式表命中 —— 融合有真实消费面, 非纸面对齐。

## 三 行业交叉参照

- AWS SQS / SNS 退避纪律: 不可投递目标(.endpoint 永久 4xx)应从重试环摘除进 DLQ, 重试预算只服务瞬态故障; 永久错误分类是退避体系的标准前置判定。
- SMTP RFC 5321 增强状态码族: 5.x.x 永久失败 vs 4.x.x 瞬态失败的二分是数十年投递系统共识; openclaw 模式表即该共识在 IM bot 语境的实例化。
- 我方栈既有分层: DeliveryCertainty(inc-241 传输层: 发没发出去) / DispatchAccounting(inc-270 终端核算) / 本轮 permanentError(平台事实层: 值不值得再发) —— 三轴正交, 自动重投资格 = 确定未投递 且 非永久 且 预算未尽。

## 四 设计与实现

1. 新模块 electron/channel/PermanentDeliveryError.ts:
   - PERMANENT_DELIVERY_ERROR_PATTERNS: openclaw 十条模式原文融合等价(均 /i);
   - isPermanentDeliveryError(error): 纯函数无 IO; 字符串/Error(取 message)/其余输入, 空文本一律 false(诚实不猜)。
2. ChannelSendGuard(台账标记):
   - SendFailureRecord 增可选 permanentError?: boolean(缺位 = 旧记录无判定/非永久);
   - recordFailure: isPermanentDeliveryError(error) 命中才挂 true(非永久字段缺位 = 诚实缺位);
   - markResubmitAttempt: 重投失败命中永久模式 → 标记升级, 只升不降(一次证明即事实, 历史证明不被单次瞬态结果抹除)。
3. SendFailureLedger(持久化):
   - save 序列化 permanentError(有值才写); load 逐条校验仅 true 可信(磁盘是不可信输入纪律, 非 true 一律缺位 = 旧记录语义)。
4. DeadLetterAutoRetry(自动重投门):
   - isAutoRetryEligible 增 permanentError === true → false: 平台明确拒绝的条目失去自动重投资格, 转人工裁决;
   - 与 inc-241 分级确认纪律协同: 自动面只碰「确定未投递且非永久且预算未尽」, 两个保守轴同时收紧。
5. ChannelRouter(事件面): im:channel:send:fail 事件非永久不带 permanent 字段(缺位诚实), 永久携带 permanent: true。
6. 死信面板 UI(src/views/ImManagement.vue):
   - 错误列永久条目前置 danger 标签「永久」(自动重投已弃, 状态可见);
   - 重投确认: 永久条目即使确定未投递也先确认(原逻辑直接重投), 警示文案如实说明「平台已明确拒绝, 重投大概率再次失败」。

## 五 偏离与如实声明

- 模式表为上游原文口径(Telegram 系措辞为主): Slack(下划线错误码如 channel_not_found)/飞书族/企微措辞未覆盖 —— 未覆盖通道的永久失败仍按既有路径有界重试(至多 3 次, 有界性由 inc-242 保证, 不退化); 通道口径扩展留 backlog, 不编造模式。
- 标记只升不降: 条目一旦证明永久, 后续瞬态重投失败不抹除; 人工重投成功则条目移除(标记随条目消失), 无残留语义。
- 人工重投不设硬门: 平台拒绝可能因目标变更而失效(如用户重新添加 bot), 永久标记是警示不是禁止 —— 运营者始终可裁决重投(UI 先确认)。
- 冷却计数不豁免: 永久失败仍计入通道连续失败(阈值臂冷却) —— 平台明确拒绝同样意味着通道配置/授权可能有问题, 冷却保护语义不变(偏离 openclaw 恢复预算口径处如实声明: 我方冷却治理的是通道而非单条目)。
- UI 标签/警示文案无自动化测试面(el-table slot 与 ElMessageBox 在视图测试 stub 不渲染), 由类型门禁与人工查看保证。

## 六 测试

- 新增 tests/unit/permanent-delivery-error.test.ts 5 例(模式表十条 / Telegram 真实错误文本形态命中 / 大小写不敏感 / 瞬态与本端错误不命中 / Error 取 message 与非字符串输入 false)。
- channel-send-guard.test.ts 追加 3 例(平台拒绝入记标记 / 瞬态缺位 / markResubmitAttempt 升级且只升不降)。
- send-failure-ledger.test.ts 追加 2 例(save-load 往返保真 / 磁盘投毒非 true 一律缺位)。
- dead-letter-auto-retry.test.ts 追加 2 例(永久条目失去资格 / 缺位条目资格不变)。
- ChannelRouter.test.ts 追加 2 例(失败事件携带 permanent + 台账同步入记 / 瞬态事件字段缺位)。
- 定向: 5 测试文件 143 passed / 0 failed, 零回归。
- 门禁: eslint 改动 11 文件 0 错 0 警 / vue-tsc 0 错 / tsc(node) 0 错。

## Backlog 增量

- 永久模式表通道口径扩展: Slack channel_not_found/channel_archived 等下划线错误码 + 飞书族/企微永久拒绝措辞取证后融合。
- 死信面板按永久标记过滤/分组视图(条目累积后可见性)。
- recordNotDispatched(通道缺位)与本端配置错误的永久语义区分(本端修复后重投有意义, 当前不标记 —— 有意)。
- inc-292 挂账延续: 断点续投能力声明扩展 WhatsApp/企微/公众号; 出站锚定引用/反应/编辑; imageDepth 守卫; createReplyReferencePlanner 接线; live preview 编辑面; 历史窗口持久化/UI 面板; conversations.history hydration; QQ/WhatsApp 回执面(未取证); Slack 父消息删除回落(未取证); 钉钉 getsendresult(inc-241); openclaw-gateway-http-adversarial 隔离修复; Slack 域缺省 off(有意偏离); accounts.*(无对应物); root_id 直发(inc-257); 跨目标继承(inc-257); 全集消费面 UI(逐块独立面)。
