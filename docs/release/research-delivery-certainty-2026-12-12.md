# 投递确定性分类与重投风险分级 调研与实现报告（inc-241）

日期：2026-12-12 ｜ 迭代：inc-241 ｜ 主线：出站失败治理收尾（inc-236 冷却+台账 → inc-239 死信持久化+重投 → inc-240 冷却态可视化 → inc-241 投递确定性分类）

## 一、现状与问题

inc-239 死信台账能检视能重投，但无法回答「重投会不会造成重复投递」—— 5xx 与超时类失败请求可能已被平台处理，4xx 拒绝与连接未建立类失败则肯定没投递。用户重投前需要这个判断。台账残余「「确定未投递」错误分类待逐平台错误码取证」本轮处理。

## 二、取证（如实声明：平台码级证据全部不可达）

活体实取存档 .tmp-build-logs/inc241-research-raw1.json + raw2.json：
1. 企微全局错误码候选页 developer.work.weixin.qq.com/document/path/90300 —— 200 但 SPA 壳无内容（1.1MB HTML 无错误码表）；inc-235 已存的 90236 SSR 全文亦无 errcode/错误码章节。
2. QQ tencent-connect/bot-docs docs/develop/api-v2/dev-prepare/error-trace/README.md —— 实取 149B，「错误码」章节为空 stub（仅 traceID 说明）。
3. Slack api.slack.com/backend/errors —— 404。
4. 钉钉 open.dingtalk.com 与公众号 wiki —— 不可达（既有取证结论）。
5. 社区码级镜像搜索（45009/Slack 错误码常量）—— 无可靠命中。

结论：平台业务错误码的码级投递语义无可靠证据源。按不猜限制纪律，分类器只输出传输层可证明的语义，平台业务错误一律如实 unknown —— 这比编造码级映射更诚实，也是与「逐平台错误码取证」残余的诚实关闭方式：取证已做且不可达，残余如实改记为「平台码级证据不可达，分类覆盖传输层语义」。

## 三、方案与实现

1. DeliveryCertainty.ts（新，纯函数无 IO）：DeliveryCertainty 三态 definitely-not-delivered / possibly-delivered / unknown + 判据 basis 溯源（chunk-partial / http-4xx-rejected / http-5xx-ambiguous / http-408-ambiguous / connect-never-established / ambiguous-network-failure / preflight-failure / cooldown-gate-rejection / no-code-level-evidence）。判定顺序：本端分块部分投递事实（ChunkSendError sentChunks > 0 —— 发送路径自证）→ HTTP 状态族（408 除外 4xx = 确定未投递，边缘拒绝于处理前，与 ErrorClassifier permanent/permission 不可重试判定同族；5xx = 可能已投递，保守口径与 RetryPolicy 5xx 可重试但可能重复同精神）→ 本端发送前置失败（通道未启用/缺少配置/token 获取失败 —— 发送请求从未发出；错误文本是通道自有常量串，测试钉住防漂移）→ 网络层语义（ECONNREFUSED/ENOTFOUND/EAI_AGAIN = 连接从未建立确定未投递；ECONNRESET/ETIMEDOUT/超时/fetch failed = 歧义 unknown）→ 平台业务错误 unknown（无码级证据不猜）。
2. 台账接线：SendFailureRecord 增 certainty?: DeliveryCertainty（可选 = 旧版快照无判定）；recordFailure 入记时分类；recordCooldownRejection 确定未投递（冷却门 fail-fast 请求从未发出）；SendFailureLedger coerceLedgerRecord 逐条校验枚举（磁盘不可信输入纪律）+ save 快照保真。
3. UI：死信台账面板新增「投递确定性」列（确定未投递 success / 可能已投递 warning / 不确定 info）；重投按确定性分级确认 —— 确定未投递直接重投，可能已投递/不确定/旧记录缺位先 ElMessageBox 确认（防重复消息，风险未知时保守）；面板提示行载明判定语义。
4. 本轮发现的两个潜伏缺陷（修复）：
   - 企微/钉钉业务错误静默成功：两平台业务失败返回 HTTP 200 + errcode≠0，此前发送路径只查 res.ok，业务失败被当成功发布 send:ok —— 现在 errcode≠0 进失败路径（冷却/台账/确定性可见）；响应体非 JSON 同样进失败路径（无法确认的投递不得谎称成功）。
   - 钉钉 token 守卫字段错配：getAccessToken 守卫只认 appId，而 UI 钉钉表单实存字段是 appKey（ImManagement 表单注释明言「通道按平台原名字段读取」）—— 只存 appKey 的配置 token 获取恒失败；改为先算兼容字段（appKey ?? appId / appSecret ?? corpSecret）再守卫（守卫意图是凭证齐备，非字段名限定）。
5. 诚实注记：钉钉 asyncsend_v2 的 errcode 0 仅代表异步任务受理，实际投递结果需 getsendresult 回查（官方页不可达，回查面留 backlog）。

## 四、测试

1. delivery-certainty.test.ts（新，11 例）：分块部分投递/0 块按底层分类；HTTP 4xx 全族（400/401/403/404/413/422/429）/408/5xx（500/502/503）；连接未建立三形态；歧义网络失败五形态；本端前置失败四形态；平台业务错误四形态（含企微 errcode 文本 → unknown 不猜）；undefined/非 Error 兜底；isDeliveryCertainty 边界。
2. wecom-dingtalk-errcode.test.ts（新，4 例）：企微 200+errcode 45009 → 抛错 / errcode 0 → 成功；钉钉 200+errcode 60011 → 抛错 / errcode 0 → 成功（测试配置只存 appKey/appSecret，同时钉住守卫修复）。
3. send-failure-ledger.test.ts 追加 1 例：certainty 快照往返保真 + 磁盘非法值丢弃字段保留条目。
4. channel-send-guard.test.ts 追加 3 例：recordFailure 三形态分类接线；recordCooldownRejection 确定未投递；ChunkSendError 部分投递/0 块接线。
5. 集群 6 文件（delivery-certainty + wecom-dingtalk-errcode + send-failure-ledger + channel-send-guard + channel-length-chunk-wiring + ipc-contract-guard）69 passed / 0 failed 绿（新增 19 例）。

## 五、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 12 个改动文件 0 错 0 警。
- 全量：- 全量: 6399 passed / 0 failed / 36 skipped(492 文件: 490 passed + 2 既有环境门控 skip, 498.34s; 较 inc-240 基线 6380/0/490 位移恰为 +19 例净增, 零回归, 首跑即全绿)。
- 攻击面目录表面 7 更新：防御行追加投递确定性分类声明（含两潜伏缺陷修复）；测试证据行追加新测试指针；缺口行关闭「确定未投递错误分类」残余（改记平台码级证据不可达的诚实终态）。
- EOL 纪律：源码/测试文件维持各自工作区轮廓（CRLF 文件保持 CRLF，channelRegistry.ts 按其 HEAD 纯 LF 轮廓修改）。

## 六、backlog（本轮不做，如实挂账）

钉钉 getsendresult 投递结果回查面（asyncsend_v2 受理 ≠ 投递）；平台码级证据若未来可达（企微 SPA 内容化/QQ 错误码页补全/Slack 文档修复）则升级码级分类；重投自动重试调度（openclaw resubmitted 后 5 分钟内 runtime 重试对标）；config-driven 参数（待 IMConfigStore 扩展字段）。
