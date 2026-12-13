# 调研: bot 线程所有权展示面融合(inc-287)

日期: 2026-12-13. 主题: bot 线程所有权展示面 —— BotThreadOwnership(inc-274 出站跟踪) + 持久化(inc-277) 的记录读面与 UI 面板, 所有权态作为 bot 线程提及策略事实依据可见可解释; openclaw thread participation 状态语义对齐, 可见性设计为超出扩展(openclaw 无用户可见面, 活体取证).

## 一、问题与动机

- 所有权状态机已建已持久但无读面: inc-274 以本地出站跟踪等价 openclaw resolveBotThreadMentionPolicy 所有权事实面, inc-277 以 persistedJson 快照闭合持久化; 但记录对用户完全不可见 —— 所有权态直接影响提及策略(通道开启 requireMentionInBotThreads 时已拥有线程仅原生 @ 提及才响应), 用户无从知晓 bot 在哪些线程说过话、策略为何生效.
- backlog 长期项: inc-274 记录 + inc-277 持久化后均声明「所有权 UI 展示」无对应面, 为 inc-286 报告点名的用户可见差异化候选.
- openclaw 纪律(本轮活体取证): thread participation 为持久 keyed store(slack sent-thread-cache ttlMs=0 / mattermost 7d / msteams 24h, 持久上限 1000, inc277 归档), 配置面 implicitMentions.threadParticipation 三层级联(account > channel > defaults)默认 true; 但 openclaw 将该状态保持内部 —— doctor-contract 仅配置迁移面(thread.requireExplicitMention legacy 迁移), 搜索命中全部门控/派发层, 无用户可见性 UI.
- 目标: 记录读面 + IPC 面 + UI 面板, 状态语义与 openclaw 对齐, 可见性设计为超出扩展并如实声明.

## 二、活体取证(本轮 api.github.com 实取, 归档 .tmp-build-logs/inc287-*)

1. 检索面: isBotOwnedThread 22 命中(mention-gating.ts + buzz/tlon/feishu/imessage/clickclack 扩展 + mention-policy.md 文档 —— 所有权判定为跨平台提及门控一等事实); sent-thread-cache 18 命中(slack api.ts/send.ts/dispatch.ts/failure-notice.ts/doctor-contract.ts + 测试族); threadParticipation 47 命中(config/implicit-mentions.ts + zod-schema + shared-policies.md + slack sent-thread-cache.ts).
2. extensions/slack/src/doctor-contract.ts(7106B, 归档 inc287-openclaw-extensions-slack-src-doctor-contract.ts): threadMentionPolicyMigration defineKeyMoveMigration —— thread.requireExplicitMention legacy 键迁移至 implicitMentions.threadParticipation, 迁移提示 Run openclaw doctor --fix; 该面为配置迁移而非缓存可见性 —— openclaw 无 participation 状态用户可见面的直接证据.
3. docs/gateway/config-channels/shared-policies.md(8860B): implicitMentions 语义 —— replyToBot/quotedBot/threadParticipation 各默认 true, 名字为正向语义(置 false 停止该事实绕过提及门控); account > channel > defaults 独立解析; 原生显式提及恒允许; 不改变出站回复/线程模式.
4. src/config/implicit-mentions.ts(1561B): SHIPPED_IMPLICIT_MENTION_DEFAULTS 三默认 + resolveChannelImplicitMentions 三层级联解析纯函数.
5. inc274/inc277 归档复用: openclaw 三平台参与状态持久形态(slack ttlMs=0 / mattermost readTimestamp=repliedAt / msteams readTimestamp=sentAt) + 本项目本地出站跟踪近似声明(不含平台读取面校验, inc-274 已挂).

## 三、行业交叉参照

- openclaw: thread participation 状态语义的唯一一等实现(本轮取证如上); 可见性 UI 缺位 —— 本项目展示面为超出扩展(状态语义对齐, 可见性设计自有, 如实声明).
- 平台线程 UI(Slack/飞书/钉钉原生线程列表): 平台侧原生的线程浏览面, 但无「bot 参与状态」本地跟踪视角; 本平台以出站跟踪等价参与事实, 面板补上该视角.
- 其他框架与学术面: 本轮未发现更多权威实现, 无额外融合源(如实声明).

## 四、设计与实现

- BotThreadOwnership.ts: listBotThreadOwnership(limit?) 读面 —— ownedAt 降序稳定排序(同时刻保持插入序), limit 封顶条数(缺省全量, 内存已由 LRU 上界约束); parseOwnershipKey 从 persistSnapshot 提取(读面与快照共用, 行为不变); BOT_THREAD_OWNERSHIP_LIST_LIMIT = 200(展示面有界, total 回报全量).
- IPC channel:thread-ownership-list(只读面): channelRegistry 通道 + ThreadOwnershipListView(total + entries) + schema 穷尽断言; channel.ts handler(entries 封顶 200, total 全量, 异常诚实回报); preload channels.ts 常量 + agentRuntime API; electron-api.d.ts 类型声明; registry 守卫 expectedCount 10 → 11 + 事件守卫金丝雀 293 → 294(附注同步).
- ImManagement.vue bot 线程所有权面板(与死信/冷却面板同族形态): hint 声明所有权语义与提及策略关系(只读 —— 记录仅产生于真实出站发送), 记录数(共 N 条/显示最近 M 条), 表格(记录时间/通道/会话/线程, show-overflow-tooltip), 诚实空状态(bot 尚未回复过线程消息), 刷新按钮; onMounted 接线; 复用 formatLedgerTs 时间格式化.
- 只读面纪律: clear 不暴露 —— clear 语义为测试隔离 + 诚实清除, 用户不应手动清除所有权记录(记录仅来自真实发送, 误记录无来源).

## 五、偏离与如实声明

- 可见性设计自有: openclaw 无 participation 状态用户可见面(doctor 仅配置迁移), 本面板为超出扩展; 状态语义对齐(ownedAt = 发送时刻, LRU 有界, 持久快照, ownedAt 恢复不刷时刻).
- 本地出站跟踪近似(inc-274 声明延续): 不含平台读取面校验, 所有权 = 「bot 在该线程说过话」的参与近似.
- entries 封顶 200: 展示面有界; total 回报全量不隐瞒(UI 明示 共 N 条/显示最近 M 条).
- 单进程无 account 作用域(单账号通道, key = channelId|conversationId|threadId).
- 读面无 clear/编辑: 记录为出站事实的被动反映, 非用户可编辑状态.

## 六、测试

- bot-thread-ownership.test.ts BTO-4 新增 4 例(降序全量 + 形状完整 / 重记录同 key 去重 / limit 封顶取最近 / 空记录空数组; vi.setSystemTime 确定性时刻).
- ipc-thread-ownership.test.ts 新增 1 文件 4 例(A record → total + 降序 entries / B entries 封顶 total 全量 / C 空记录诚实 / D clear 归零传导).
- tests/unit/ipc-channel-registry.test.ts channel 域 expectedCount 10 → 11; tests/unit/ipc-event-channel-guard.test.ts 金丝雀 293 → 294(附注: inc-287 新增 channel:thread-ownership-list, 有真实渲染端消费者).
- 定向 7 文件 208 例全绿(含 bot-thread-ownership-store 持久化回归 + send-governance/事件守卫/preload-split 回归); 门禁: eslint 11 文件 0 错, vue-tsc 0 错, tsc node 0 错.

## 七、全量

- 全量: 7148 passed / 0 failed / 36 skipped(7184 例; 522 文件: 520 passed + 2 既有环境门控 skip, 566.83s; 较 inc-286 基线 7140/0/36 位移恰为 +8 例净增 —— BTO-4 4 + ipc-thread-ownership 4, 零回归; 文件数 521 → 522 净增 1 新文件)。
