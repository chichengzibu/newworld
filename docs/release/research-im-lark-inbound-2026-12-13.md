# IM 入站连通 · Lark 入站接线: 飞书/Lark 族双实例(同类端点 + im-lark 配置源) 调研与实现报告(inc-251)

日期:2026-12-13 ｜ 迭代:inc-251 ｜ 主线:IM 维度对标 —— LarkChannel 长期只出站(可配置可发送, 但收不到任何消息): openclaw 的 feishu 扩展是单扩展双域(官方 @larksuiteoapi/node-sdk 同服两包 + resolveSdkDomain 域切换), Lark 与飞书事件 schema/验签/加密机制同构, 仅 API 域不同; 本轮按此证据接线 Lark 入站 —— FeishuCallbackServer 类以第二实例服务 Lark 域(getConfig 显式注入 im-lark 配置源), UI 回调字段与「厂商回调」卡片同步对 Lark 族开放, inc-29 的诚实边界如实关闭。

## 一、现状与问题

LarkChannel(W8)只出站: send/getAccessToken/healthCheck 齐备, __pushIncoming(Channel 契约自带)存在, 但 bootstrap 只为 im-feishu 接线回调端点(inc-28), UI 回调字段明示「回调端点只读 im-feishu 配置, Lark 不展示」(inc-29 诚实边界)。后果: 用户配置了 Lark 应用只能发不能收 —— 群聊与私聊入站物理不可能, 半平台状态(与飞书形成对照: 飞书 inc-28 起可入站)。而飞书与 Lark 实为同一 API 族: openclaw 单一 feishu 扩展双域服务, 官方 SDK 同为 @larksuiteoapi/node-sdk(client.ts 3 行), resolveSdkDomain 仅切域(domain === lark → Lark.Domain.Lark, 否则 Feishu, client.ts 202-205), 事件订阅机制(Verification Token / Encrypt Key / X-Lark-* 签名头)同构。inc-29 的边界在当时是诚实的(Lark 入站确实未接线), 本轮即关闭它。

## 二、取证(活体实取, 存档 .tmp-build-logs/inc251-*)

1. openclaw extensions/feishu/src/client.ts(15864B, 存档 inc251-openclaw-client.ts): 3 行 import * as Lark from @larksuiteoapi/node-sdk(官方 SDK 一包双域); resolveSdkDomain(202-205): domain === "lark" ? Lark.Domain.Lark : Lark.Domain.Feishu; FEISHU_SDK_ORIGIN = https://open.feishu.cn; FeishuDomain 含自定义 URL 分支(215-216)。 —— 单扩展单 SDK 双域, 事件/验签/加密机制同源。
2. openclaw extensions/feishu/src/webhook-path.ts(914B, 存档 inc251-openclaw-webhook-path.ts): DEFAULT_FEISHU_WEBHOOK_PATH = /feishu/events —— feishu/lark 共用同一 webhook 路径约定(族约定, 域在账号层区分)。
3. openclaw extensions/feishu/src/configured-client.ts(518B, 存档 inc251-openclaw-configured-client.ts): createConfiguredFeishuClient → createFeishuClient(account), account 自配置解析 domain —— lark 不是第二扩展, 是同一客户端工厂的域参数。
4. openclaw extensions/feishu/src/webhook-route.ts(3299B, 存档 inc251-openclaw-webhook-route.ts): resolveFeishuLegacyWebhookListener —— legacy webhook 监听器配置亦族内共享(单扩展双域的生命周期形态)。
5. Lark 官方文档站: open.larksuite.com 可达(HTTP 200 —— 本项目首次飞书/Lark 族官方文档主机可达, 此前 open.feishu.cn 不可达); /document/server-docs/im-v1/message-receive/ 页面存在(标题「开发文档 - Lark开放平台」), 正文为 SPA 客户端渲染(7394B 壳), .md alternate 端点三种变体(/message-receive/.md 等)均 404 —— 官方正文按客户端渲染不可抓取如实降级标注, 事件 schema 以 openclaw 活体代码 + 本仓 FeishuCallbackServer 同族 KAT(inc-28 官方文档示例逐字节验证)为准。
6. 本仓既有机制(inc-28/29): FeishuCallbackServer 校验矩阵(双凭证均缺 → 端点不启动, 失败关闭); resolveFeishuCallbackConfig 不按 channelKind 门控(只读 callbackToken/callbackEncryptKey, IMConfig 按 channelKind 隔离 —— IMConfigStore.set 以 channelKind 为键); im-lark 与 im-feishu 配置形态同构(仅 channelKind 与 apiBaseUrl 差异)。

## 三、方案与实现(与 openclaw 的偏离如实声明)

1. 族双实例方案: FeishuCallbackServer 类零改动(验签/解密/事件映射/幂等去重全部复用), bootstrap 为 im-lark 实例化第二实例 —— 差异仅在配置源: getConfig 显式注入 () => resolveFeishuCallbackConfig(IMConfigStore.get(im-lark))(每请求活读, 热重载跟随, 与 defaultGetConfig 的 im-feishu 活读同构)。
   - 偏离①: openclaw 为「单扩展 + 域参数」(账号层解析 domain, 一个监听器服务多账号); 本项目为「同类 + 双实例 + 双配置源」—— 本项目回调端点非多账号模型, 每 channelKind 一实例与既有五个回调端点(企微/飞书/钉钉/公众号/WhatsApp)同构, 族双实例保持生命周期对称(start/stop/状态/计数各自独立), 不引入 openclaw 的账号选择面。
   - 偏离②: wire 路径沿用族约定 /feishu/callback(Lark 实例独立端口, 服务同一路径)—— openclaw 同样 feishu/lark 共用 /feishu/events; 路径是 wire 约定非平台标识, 状态面板如实展示各自地址, 不造假区分。
2. bootstrap 生命周期对称: startLarkCallback/stopLarkCallback 镜像飞书(端口归一语义相同: configured 非法 → ephemeral 回落 + warn); initChannels/refreshChannels/shutdownChannels 三处同步增删; larkInboundCount 独立计数; getInboundStatus 增 im-lark 条目(与飞书同形状: 配置齐备且启用才报告, running/messages/callback 状态附带)。
3. 推送目标 router.get(im-lark).__pushIncoming —— LarkChannel 的 __pushIncoming 已存在(Channel 契约), 注入点进标准入站管线(ChannelRouter → IMMessageRouter guard/权限/安全/存储/规则 → im:channel:incoming → InboundBridge), 与飞书同一安全管线, 权限层/安全过滤/重放纪律零变化。
4. UI 解锁(inc-29 边界关闭): 回调字段(Verification Token / Encrypt Key / Callback Port)对 feishu/lark 两族展示(占位文案覆盖双平台); larkCallbackActive computed + OUTBOUND_ONLY_KINDS 过滤排除 + hasAnyInboundConfigured 合入 + 「厂商回调」卡片(与飞书同一条件卡片语义: 主进程仅在配置齐备且启用时报告, 卡片如实展示回调地址/端口来源/已收拒计数)。
5. 零新增 IPC/事件面: inbound-status 为既有 IPC 通道, im-lark 条目是既有 Record 形状的新键; FeishuCallbackServerStatus 已在既有状态联合类型内。
## 四、测试

1. feishu-callback-server.test.ts +2 例(describe inc-251: Lark 族入站): resolveFeishuCallbackConfig 对 im-lark 配置同样成立(token → { verificationToken } / 双凭证缺失 → undefined / 未启用 → undefined —— 钉住解析器不按 channelKind 门控); im-lark IMConfig 经解析器喂给端点实例 → v2 群事件照常映射推送(to = oc_1 + conversationType group —— 钉住配置源 → 解析器 → 端点 → 事件映射全链, 含 inc-250 族纪律)。
2. 新增 bootstrap-lark-inbound.test.ts +4 例: im-lark 配置齐备且启用 → 报告条目(单测上下文端点未启动, running=false 计数 0 如实); 启用但凭证缺失 → 不报告条目(失败关闭); 未启用 → 不报告条目; 回归 —— im-feishu 条目语义不变。
3. bootstrap 可导入性: bootstrap.ts 为纯函数定义 + 显式副作用入口(initChannels/refreshChannels/shutdownChannels), vitest 下可干净导入(scratch 测试验证后移除), getInboundStatus 无需启动任何端点即可断言。
4. tests/unit/views/ImManagement.test.ts 更新 1 例 + 新增 1 例: 旧 inc-29 测试「通道对话框: im-feishu 展示回调字段, im-lark 不展示」钉住的是旧边界 —— inc-251 如实将其更新为新纪律(两族均展示回调字段); 新增 Lark 厂商回调卡片条件语义 1 例(条目出现 → 卡片追加 + 回调地址/计数展示 + Lark 移出「仅出站」; 断言用精确 label 'Lark(海外飞书)' —— im-feishu 的 label 为「飞书 / Lark」, 子串断言会误命中)。首次全量套件即命中该钉旧边界测试(预期行为: 纪律被本迭代反转), 更新后重跑全绿。

## 五、验证

- 门禁: vue-tsc 0 错误; tsc node 0 错误; eslint 7 个改动文件 0 错 0 警。
- 全量: 6569 passed / 0 failed / 36 skipped(500 文件: 498 passed + 2 既有环境门控 skip, 493.29s; 较 inc-250 基线 6562/0/36 位移恰为 +7 例净增 —— feishu-callback-server 2 + bootstrap-lark-inbound 4 + ImManagement Lark 卡片 1, 零回归)。首次全量 1 失败: ImManagement.test.ts inc-29 旧边界钉死测试(Lark 不展示回调字段)—— inc-251 如实反转该纪律, 预期命中; 更新为新纪律后重跑全绿。
- 攻击面目录表面 7 更新: 防御行追加 Lark 入站声明(族双实例 + im-lark 配置源失败关闭 + 零新增 IPC/事件面); 测试证据行追加新测试指针; 缺口行追加 inc-251 关闭项与残余(Lark reaction/typing 原语、话题群、requireMention 门控、多账号)。
- EOL 纪律: 源码/测试/文档维持 CRLF 轮廓, vendor 回调服务器与其测试维持纯 LF 轮廓, 目录文件维持纯 LF。

## 六、backlog(本轮不做, 如实挂账)

Lark reaction/typing 原语未接线(inc-249 飞书族原语仅 FeishuChannel; openclaw 单 SDK 双域提示原语应同构, 按原语逐个取证后接线); Lark 话题群群内回复(root_id, 随飞书); requireMention 回复门控(openclaw resolveFeishuReplyPolicy, 飞书默认 scope 仅推 @ 机器人群消息故事实正确, 开启「接收群内所有消息」权限后需门控); Lark 多账号(openclaw accounts 层账号选择证据已取, 本项目单账号粒度无对应物); quotedBot/threadParticipation 证据源; 其余平台活性原语取证(Rocket.Chat/企微/钉钉/公众号/WhatsApp/QQ); 钉钉 getsendresult(inc-241 挂账); config-driven 失败治理(inc-242 挂账)。
