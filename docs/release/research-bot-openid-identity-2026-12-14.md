# inc-313 调研报告 —— bot open_id 来源取证与身份面融合(bot/v3/info 探测 + 持久化身份 + 自反应守卫)

日期: 2026-12-14
迭代: inc-313
主题: 飞书/Lark 族 bot 身份面 —— FeishuBotIdentity(bot/v3/info 探测纯映射 + persistedJson 身份存储) + 双通道接线(自反应守卫 + appId 核对 + refreshBotIdentity) + bootstrap 注册后后台探测

## 一 问题与动机

- inc-249/310/312 三项挂账共同的事实约束: 本项目无 bot open_id 来源 —— ① 自反应无法精确核对(仅 operator_type app 粗筛); ② mention 只能存在性启发(inc-249); ③ reactionNotifications own 门控不可实现(inc-310)。openclaw 以 botOpenId 精确核对三处, 本轮取证其来源并融合主场景。

## 二 活体取证

- 本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):
  · inc313-openclaw-feishu-monitor-startup.ts(5036B): fetchBotIdentityForMonitor 全链实证 —— probeFeishu 探测成功(result.appId === account.appId) → keyed store 缓存写入(appId + botOpenId + botName + fetchedAt, namespace feishu.bot-identity-cache, maxEntries 128); 探测失败 allowCachedFallback 时回落缓存(cached.appId !== account.appId → 忽略陈旧身份); 超时/中止如实日志不阻断启动。
  · inc313-openclaw-feishu-bot-identity.ts(3016B): startBotIdentityRecovery 后台退避重试实证 —— BOT_IDENTITY_RETRY_DELAYS_MS = [60s, 120s, 300s, 600s, 900s] 五段, 仅 provider 来源计成功, 耗尽后如实报错(requireMention 群消息在身份恢复前保持门控)。
  · inc313-openclaw-feishu-probe.ts(5092B): 端点实证 —— GET /open-apis/bot/v3/info(tenant_access_token 鉴权), 响应 bot ?? data.bot, open_id 必备(app_name 附带); 结果带成功/错误 TTL 缓存。
  · GitHub code search: bot/v3/info TypeScript 实现 total 1200(lobehub chat-adapter-feishu / QwenLM qwen-code FeishuAdapter / larksuite/openclaw-lark probe.ts / stablyai orca lark-rest-client 等多源命中) —— 该端点为飞书生态 bot 身份标准来源, 取证基线稳固。

## 三 行业交叉参照

- bot 身份来源为平台事实约束的通用解: 飞书族 bot/v3/info(openclaw/lobehub/qwen-code/larksuite 官方一致); Discord 族经 gateway client.user(openclaw extensions/discord probe.ts/identity-link.ts) —— 我们 Discord 通道 gateway 客户端已具 bot 身份, 无缺口; 飞书族本轮补齐。
- 缓存与核对纪律: openclaw keyed store + appId 核对(应用变更/多账号下身份不串) —— 我们以每通道独立持久文件 + 记录内 appId 核对等价实现(单进程无多账号并发, 键路由复杂度不需要)。
- 退避重试族: openclaw 五段定时器为多账号长驻进程设计; 本项目单进程通道生命周期短, bootstrap 注册后单次探测 + refreshChannels 热重载再探测覆盖主场景, 退避族挂账(如实声明)。

## 四 设计与实现

1. 新文件 FeishuBotIdentity.ts: parseFeishuBotIdentity 纯映射(code===0 + bot ?? data.bot + open_id 非空, app_name 附带; 失败 ok:false error 透传不编造); fetchFeishuBotIdentity(GET bot/v3/info, 5s AbortSignal.timeout, HTTP/网络异常 ok:false); FeishuBotIdentityStore(persistedJson 版本化原子快照, defaultPath = userData/feishu-bot-identity-<channelId>.json, 载入逐字段形状校验, save 失败只 warn)。
2. FeishuChannel/LarkChannel: 构造器载入持久身份; botOpenId() 读取面(appId 核对 —— 与当前配置不一致的旧身份不消费); refreshBotIdentity()(auth → 探测 → appId 附带 → 内存 + 持久化; 失败 warn 保留既有身份, openclaw 缓存回落等价); __pushReactionEvent 自反应守卫(openclaw senderId === botOpenId 等价 —— 身份已知且操作者为本 bot → 跳过留痕并 warn 非静默; 身份缺位照常留痕不编造)。
3. bootstrap: refreshFeishuFamilyBotIdentities() —— initChannels/refreshChannels 注册后 fire-and-forget 探测 im-feishu/im-lark(不阻塞启动, 失败非致命)。
4. IPC/UI 零改动: 身份面为内部设施; mention 精确核对与 reactionNotifications 门控为后续消费面(挂账)。

## 五 偏离与如实声明

- 退避重试族不融合: openclaw 五段后台重试为长驻多账号设计; 我们单次探测 + 热重载再探测, 身份未解析期间自反应守卫不触发(照常留痕) —— 期间行为与 inc-312 前一致, 无倒退。
- keyed store vs 每通道独立文件: 单进程单账号场景等价; 多账号(同通道多 app)不在当前能力面, 挂账。
- 自反应守卫消费面仅反应事件留痕: openclaw 三处消费(self-reaction 跳过 / mention 核对 / own 门控)中本轮仅融合第一处 —— mention 精确核对需回调端点注入身份(架构改动), own 门控为通知语义(审计语义下不需要), 均挂账。
- 守卫为跳过语义非标记语义: 自反应不入留痕台账(openclaw 同), 但 warn 日志可见(非静默丢弃)。
- 企微/QQ 无 bot 身份端点取证, 诚实缺位。

## 六 测试

- 新测试文件 feishu-bot-identity.test.ts +11 例: parse 纯映射四态(bot.open_id / data.bot 回落 / 三态失败 / HTTP 非 2xx); store 往返与损坏自恢复; 自反应守卫(自身跳过 + 他人照常); appId 核对(旧身份不消费守卫不触发); refresh 成功(端点与鉴权头实证 + 持久化)+ 失败保留既有; Lark 域端点 open.larksuite.com。
- 定向回归 6 文件(feishu-family-send / feishu-liveness / lark-liveness / bootstrap-lark-inbound / channel-reaction-wiring / feishu-callback-server)208 例全绿零回归。
- 三道门禁: eslint 改动 5 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7206 passed, 0 failed, 16 skipped, 483 文件, 时长 463.27s

## 七 Backlog 增量

- mention 精确核对消费面(回调端点身份注入, 替换存在性启发); reactionNotifications own 门控如需要再评估; 退避重试族(身份探测失败后台恢复); 多账号(同通道多 app)身份键路由; fetchMessage 作者核对与 chatId 回落成本再评估; 落盘防抖合并写; Discord pins >50 before 游标翻页; Slack pinned_message_info 快照消费面; 置顶/反应事件常驻面板形态; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投能力声明扩展。
