# 调研报告: RecoveryBanner i18n 化面 —— 安全模式横幅文案双语化(inc-375)

## 一 问题与动机

RecoveryBanner.vue(安全模式横幅)是安全模式期间应用顶部唯一的故障引导面, 但全部文案硬编码中文: 模板 7 处(标题/描述/未干净启动计数/上次失败原因/回滚按钮/设置按钮/恢复按钮) + 脚本 5 处(重启与回滚确认框文案/标题/按钮 + 三处错误提示)。en locale 用户看到纯中文横幅 —— 恢复面是故障时刻的唯一引导, 文案不可达等于引导缺失。本面补 i18n 接线: useI18n + t() 覆盖全部 12 处 + recovery 命名空间 16 键 zh/en + CJK 回归金丝雀守卫。安全模式文案本地化是头部应用惯例(WSL/思源), 恢复文案 locale 感知收拢有结构先例(dsh-desktop recovery-copy.ts)。

## 二 取证

- 外部证据(GitHub api.github.com 代码搜索 + contents 接口, 2026-12-14, 令牌认证):
  - 「安全模式已启用」542 命中 —— microsoft/WSL localization/strings/zh-CN/Resources.resw(安全模式文案进本地化资源)+ siyuan-note/siyuan app/appearance/langs/zh-CN.json(安全模式文案进语言包)—— 安全模式文案本地化是大厂/头部应用惯例。
  - anywhere-labs/dsh-desktop dsh-plugin-desktop/src/recovery-copy.ts(sha=34117d409b05b4a4dee50ae8212992b542624c59, 27KB): 「Shared recovery copy used by the native page and its main-process actions」+ import DesktopLocale —— 恢复文案收拢为 locale 感知的独立模块(结构先例)。
  - safeModeBanner 866 命中 —— janhq/jan web-app SafeModeBanner.tsx / Loam.md SafeModeBanner.swift / Opsis SafeModeBanner.cs —— SafeModeBanner 为普及组件形态; recoveryBanner 9232 命中(taoclip-desktop/1667-ai 等)—— 本组件命名与行业一致。
- 本地证据(行号为改动前基线):
  - src/components/common/RecoveryBanner.vue: 模板 7 处 + 脚本 5 处硬编码中文(确认框 ElMessageBox.confirm 文案/标题/按钮 + ElMessage.error 三处), 组件完全不用 useI18n。
  - src/locales/zh-CN.ts / en-US.ts: 无 recovery 命名空间; common 域已有 cancel 键可复用。
  - tests/unit/i18n-key-audit.test.ts: 字面量 t() 收集 + 双语言一致性审计 —— 新键自动纳入既有门禁。
  - tests/e2e/startup-recovery.spec.ts: 只依赖 data-testid(safe-mode-banner/rollback-update-button)与版本子串, 不依赖文案 —— i18n 化零影响。

## 三 行业交叉参照

- WSL / 思源: 安全模式文案进 Resources.resw / langs/zh-CN.json —— 本面 recovery 命名空间同构(zh 保留原文, en 翻译)。
- dsh-desktop recovery-copy.ts: 恢复文案收拢为 locale 感知 TS 模块 —— 本面以 vue-i18n 语言包命名空间(仓内既定机制)轻量同构, 未照搬共享模块形态(差异: 本仓渲染端统一走 vue-i18n)。
- janhq/jan SafeModeBanner.tsx: SafeModeBanner 普及组件形态 —— 组件命名与行业一致, 无需改名。
- 学术侧无直接对应(故障时刻文案可达性属本地化工程实践/WCAG 语言可访问性范畴) —— 如实声明。

## 四 设计与实现

1. RecoveryBanner.vue: import useI18n + const { t } = useI18n(); 模板 7 处与脚本 5 处全部改 t() 调用(共 12 处接线); 取消按钮循 common.cancel 既有键; 模板插值改 named 插值({count}/{reason}/{version})替代字符串拼接。
2. recovery 命名空间 16 键 zh/en(common/nav 之间插入): safeModeTitle / safeModeDesc / uncleanStarts{count} / lastFailure{reason} / rollbackAction{version} / openSettings / restartNormalAction / restartConfirm{Message,Title,Ok} / rollbackConfirm{Message,Title,Ok} / restartFail / rollbackFail / rollbackStarting{version}。zh 逐字保留原文(含全角标点), en 忠实翻译, 未借 i18n 化改文案语义。
3. 新守卫 tests/unit/recovery-banner-i18n-guard.test.ts 2 例: 组件源码零 CJK(码点扫描 U+4E00-U+9FFF, 回归金丝雀) + useI18n 接线与 16 键齐全(逐键 toContain)。
4. i18n-key-audit 既有 2 例自动覆盖新键(字面量 t() 收集 + used 为 zh/en 子集 + 双语言 key 集合一致)。
5. e2e startup-recovery.spec 零改动(只依赖 data-testid 与版本子串)。
6. 零新 IPC 通道(315 不变); 零 store 改动; 零 preload/类型改动。

## 五 偏离与如实声明

- dsh-desktop recovery-copy.ts 是主进程/渲染共享的 TS 模块收拢; 本面用 vue-i18n 语言包命名空间(仓内既定机制), 轻量同构而非照搬。
- zh 文案逐字保留原文(含全角标点), en 为忠实翻译; 未借 i18n 化改文案语义。
- CJK 金丝雀扫组件全文件(含注释) —— 未来组件内中文注释也会被拦, 属有意收紧(i18n 纪律); 如需豁免再改守卫(如实声明取舍)。
- 守卫金丝雀以码点扫描实现而非正则转义 —— 规避补丁链路转义风险, 检测语义等价(U+4E00-U+9FFF)。
- 组件无单测先例(本仓纪律); 守卫测试即本面测试载体。
- 学术侧无直接对应(故障时刻文案可达性属本地化工程实践/WCAG 语言可访问性) —— 如实声明。

## 六 测试

- 新文件 tests/unit/recovery-banner-i18n-guard.test.ts 2 例(零 CJK 码点金丝雀 + useI18n 接线与 16 键齐全)。
- i18n-key-audit 2 既有例自动覆盖新键(双语言一致 + 源码 key 全覆盖)。
- 定向 8 文件 189 例全绿(守卫 + i18n 审计 + i18n 主测 + preload 三守卫 + ipc 双金丝雀)。
- vue-tsc --noEmit 通过; eslint 改动 4 文件通过。
- 全量 Vitest 8097 passed, 0 failed, 36 skipped, 571 文件, 时长 592.88s。

## 七 Backlog 增量

- RecoveryBanner i18n 化面兑现(本面; 安全模式闭环 inc-352/372/373 + 横幅 i18n 收口)。本轮不做(backlog 如实挂账): 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。