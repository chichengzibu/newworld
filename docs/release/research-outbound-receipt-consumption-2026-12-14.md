# inc-290 调研报告 —— 出站回执消费面一期: 消息查看器出站回执展示(openclaw MessageReceipt 消费面融合)

日期: 2026-12-14
迭代: inc-290
主题: 出站回执消费面 —— 消息查看器出站回执列 + 逐块全集详情 + id 复制(inc-288 MessageReceipt 记录面的用户面闭合, openclaw MessageReceipt 消费面纪律融合)

## 一 问题与动机

- 回执叙事需要闭合: inc-285 立 ChannelSendReceipt 契约, inc-288 建 MessageReceipt 聚合模块与逐通道逐块捕获, ChannelRouter 已台账回填 providerMessageId(主 id) + providerMessageIds(逐块全集). 但记录面从未被用户面消费 —— 消息查看器仅展示 时间/通道/发送方/内容/方向, 运营者看不到出站消息的平台 id.
- openclaw 把 MessageReceipt 作为 plugin-sdk 出站一等面(channel-outbound.ts 导出 listMessageReceiptPlatformIds / resolveMessageReceiptPrimaryId), 回执是消费方一等公民. 我方记录面已建而消费面缺位, 正是本轮要闭合的缺口.
- 行业消息状态 UX(WhatsApp/Telegram/iMessage 送达回执): 出站行一眼给出投递确认信号. 本项目以平台 id 为具体回执(逐块一枚平台 id), 多块消息以数量徽标呈现.

## 二 活体取证

本迭代经 api.github.com 代码搜索新鲜取证(search-inc290.cjs, 归档于 .tmp-build-logs):

- 搜索 platformMessageIds: 命中 168 处, 覆盖 extensions/msteams, extensions/irc, extensions/discord, extensions/zalouser, extensions/slack 发送面与 src/channels/message/receipt.ts.
- 搜索 messageReceipt transcript: 命中 22 处, 覆盖 extensions/codex transcript-mirror 与 src/plugin-sdk/channel-outbound.ts.
- 搜索 delivery receipt status: 命中 1188 处.
- 抓取归档 inc290-openclaw-src-plugin-sdk-channel-outbound.ts(12434B): MessageReceipt 为 plugin-sdk 一等面, 导出 createMessageReceiptFromOutboundResults / listMessageReceiptPlatformIds / resolveMessageReceiptPrimaryId —— 回执聚合 + 主 id 解析 + 全集清单三件套直接可被消费面取用.
- 抓取归档 inc290-openclaw-extensions-codex-src-app-server-transcript-mirror.ts(13743B): 其 receipt 为 admission/持久化回执(幂等 + delivery settlement), 与投递回执(平台 id)属不同概念, 交叉核对后不混用.

## 三 行业交叉参照

- openclaw: MessageReceipt 全集结构(platformMessageIds[] + parts[] 逐块 + 主 id 回落链 + normalizeUniqueTrimmedStrings 归一), 经 plugin-sdk 导出一等面供消费方取用.
- 消息状态 UX: WhatsApp/Telegram/iMessage 以勾号(送达/已读)在出站行呈现投递确认 —— 出站行给投递信号的成熟范式. 本项目将该范式落到平台 id(具体回执) + 逐块全集(多块长消息).
- 结论: 回执消费面是 openclaw 回执叙事(契约 → 聚合 → 记录 → 消费)的最后一环; 本轮以查看器读面闭合, 为后续出站锚定的引用/反应/编辑动作铺垫.

## 四 设计与实现

新增纯函数模块 src/utils/outboundReceiptDisplay.ts(CRLF):

1. describeOutboundReceipt(message) —— 出站回执到展示映射(纯函数无 IO):
   - 归一复用 MessageReceipt 纪律(trim 空过滤 去重保序, 渲染端本地实现, 跨进程模块不可引入);
   - 主 id 回落链: providerMessageId(trim 非空) 回落全集首 id;
   - 全集缺位仅主 id → chunkIds 退化为单主 id(multiPart false);
   - 无有效 id → undefined(出站无回执不渲染, 诚实不编造).
2. 消息查看器(ImManagement.vue)消费面:
   - reloadMessages 映射仅对出站行预计算 receipt(入站 providerMessageId 为消息自身身份, 非回执, 诚实区分);
   - 表格新增回执列: 出站有回执 → 主 id 截断标签(原生 title 提供全值) + 多块数量徽标; 否则诚实占位;
   - 选中出站行展示 出站回执详情面板: 逐块平台 id 全集按序列出(序号 + 完整 id + 复制按钮) + 主 id 复制;
   - copyReceiptId 经 navigator.clipboard 复制平台 id(出站锚定动作第一步).

## 五 偏离与如实声明

- 仅读面: 本轮不引入出站锚定的引用/反应/编辑(需平台侧消息动作 API 或 editToken/deleteToken, 记入 backlog); 复制为锚定第一步.
- 渲染端本地归一: 渲染端无法引入 electron/channel/MessageReceipt 模块(跨进程), describeOutboundReceipt 本地实现同一归一纪律, 语义对齐而代码不共享(如实声明).
- 回执列仅出站行渲染: 入站行 providerMessageId 为消息自身身份(用于回复参照), 非投递回执, 列不渲染以免语义混淆.
- el-table-column slot 在视图测试 stub 不渲染, 组件测试聚焦暴露逻辑(receipt 描述符计算/截断/剪贴板); 列渲染由类型门禁与人工查看保证.

## 六 测试

- 新增 tests/unit/outbound-receipt-display.test.ts 10 例(全集加主 id / 单 id 退化 / 主 id 回落 / trim 空过滤去重 / 多块去重 / 主 id trim 优先 / 无回执 undefined / 非法形态 / 全集非数组 / 全集垃圾过滤).
- ImManagement.test.ts 追加 5 例(出站回执描述符计算 / 入站不计算回执 / 出站无回执诚实 / shortReceiptId 截断 / copyReceiptId 剪贴板加提示).
- 定向: ImManagement.test.ts + outbound-receipt-display.test.ts 合计 116/116 passed.
- 门禁: eslint 0 / vue-tsc 0 / tsc(node) 0.

## 七 全量

- 全量: 7197 passed / 0 failed / 36 skipped(7233 例; 524 文件: 522 passed + 2 既有环境门控 skip, 556.47s; 较 inc-289 基线 7182/0/36 位移恰为 +15 例净增 —— outbound-receipt-display 10 + ImManagement 视图 5, 零回归; 文件数 523 → 524 净增 1 新文件).
- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 改动文件 0 错 0 警.

## Backlog 增量

- 出站锚定引用/反应/编辑(需平台侧消息动作 API / editToken deleteToken)
- imageDepth 守卫(图片 alt 与代码内标签不消费)
- 消息头部不完整标签消费(allowLeadingMalformed)
- 部分失败路径已发块 id 持久化
