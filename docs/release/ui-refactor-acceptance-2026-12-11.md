# UI 重构外部验收清单 (inc-196 ~ inc-201)

> 日期: 2026-12-11。对应提交: af91d2a (inc-196) / 95ac138 (inc-197) / f95ddb5 (inc-198) / c567d8d (inc-199) / 883db0f (inc-200) / 3d3a773 (inc-201)。
> 本清单是外部验收入口: 先复跑自动门禁, 再在真实 Electron 应用里按 §3 逐条人工复核; §4 是诚实披露的行为变化与待决策项。

## 1. 重构范围与原则

目标: 根据功能重构 UI 至大厂级美术; 每个特效每个动画都要有存在意义, 让产品有活起来的感觉。

原则: 以零稳态行为变化(纯视觉层)为基线; 唯一行为变化是 inc-201 渲染端 fail-safe(见 §4); 动效时长与曲线收进 tokens 单一真源; prefers-reduced-motion 全局守卫(0.01ms 压缩, 保留 animationend 语义)。

增量清单:

| 批次 | 提交 | 内容 |
| --- | --- | --- |
| inc-196 | af91d2a | 动效基元与外壳: 动效令牌, 四 keyframes(nw-fade-rise/nw-fade/nw-scale-in/nw-slide-down), 视图入场, 列表 stagger cascade, reduced-motion 守卫, TitleBar 运行态心跳, SideNav 激活定向条, 横幅 slide-down |
| inc-197 | 95ac138 | Chat 空态 hero 与消息动效: 空态五要素 cascade 入场序列, 指引卡上移 + 软 callout, 消息 enter/leave 对齐动效令牌 |
| inc-198 | f95ddb5 | 统一空态组件 EmptyState(替代 el-empty 默认灰插画) + 聊天工具栏语义分组线 |
| inc-199 | c567d8d | Settings 内嵌面板三处空态收编 + models-crud/settings-p7 e2e 定位器同步 .empty-state |
| inc-200 | 883db0f | ImManagement/Permissions 空态收编, 渲染端 el-empty 模板清零, global.scss 死 CSS 清理 |
| inc-201 | 3d3a773 | 执行模式渲染端 store fail-safe 默认与严格归一(唯一行为变化, 见 §4) |

## 2. 自动门禁 (可复跑)

- `npx vue-tsc --noEmit`: 零错。
- `npx eslint <变更文件>`: 零错(MODULE_TYPELESS_PACKAGE_JSON 警告为既有)。
- `npx vitest run`: 5802 passed / 0 failed / 461 文件(459 通过, 2 跳过) / 31 skipped。
- 目录守卫 + i18n-key-audit: 9/9(tests/unit/attack-surface-catalog-guard.test.ts + tests/unit/i18n-key-audit.test.ts)。
- `node scripts/build.mjs --skip-electron`: 门禁全部通过, 产物零 new Function(CSP 基线), build-err 0 字节。

## 3. 真实应用人工复核 (light 与 dark 各一遍)

覆盖路由: chat / skills / schedule / models / settings(含模型管理, MCP, 权限等内嵌 tab) / search / clawhub / im-management / permissions / voice。

1. 入场序列: 路由切换时内容自下方抵达(220ms ease-enter), 列表页子项按 24ms 步进 cascade; 无硬切, 无整页闪烁。
2. 空态语言: models(无供应商/对话框无模型), schedule(无任务), settings 内嵌面板(无供应商/无 MCP), im-management(无通道), permissions(未选权限集)均为强调色圆角基座 + 图标 + 标题 + 引导文案 + 主操作; 全应用不再出现 el-empty 默认灰色插画。
3. 工具栏分组线: 聊天输入工具栏能力组(证据/预算/供应商/模型)与运行态组(上下文仪表/记忆/执行模式/发送)之间有 16px 发丝分组线, 双主题下可辨但不抢注意力。
4. 动效语义: TitleBar 网关运行态圆点 2.4s 心跳(网关活着才呼吸); SideNav 激活项左缘定向条; 更新/恢复横幅 slide-down; 消息 enter 减速(抵达)/ leave 加速(离场干脆)。
5. reduced-motion: 系统开启「减少动态效果」后, 上述动画全部压缩到不可感知, 无卡死态, 无布局跳变。
6. 双主题平价: 空态基座色, 分组线, 强调色图标, 标题字色在 light/dark 下均无过亮刺眼或融背景。
7. 执行模式(inc-201): 冷启动后模式开关先显示纯对话(fail-safe), 持久值返回后切到真实档位; 切到执行仍需二次确认; 失败/异常路径保持纯对话。

## 4. 诚实披露: 唯一行为变化与产品决策项

- inc-201(行为变化): 渲染端 store 默认 safe + 加载严格归一。稳态行为(持久值返回后)与改前一致; 变化的是启动窗口(fetch 未回前不再误亮执行)与意外值回落(不再一律按执行档)。8 例单测钉住。
- 产品决策项 #1: 主进程 normalizeExecutionMode 对无持久值的全新安装仍回落 craft(首启默认执行档), 与确认门口径(切 craft 需确认)不一致。是否把首启默认改为 safe 属产品体验决策, 本批不擅改, 待验收决策。
- 产品决策项 #2: Settings.vue L612/L1134 与 ImManagement.vue 的空态文案为硬编码中文(不走 i18n), 待单独批次处理; 本批只收编组件不动文案。
- 勘察入账: allowExecution 为零消费者导出(store 内定义并导出, 无渲染端消费点), 不动, 待后续清理决策。

## 5. 验收证据与边界

- 截图证据: 视觉审查工具在 .tmp-build-logs/ui-audit/shots 下生成 9 路由 light/dark 截图(工具与截图不入仓; 复跑: `node .tmp-build-logs/ui-audit/shoot.mjs both <route>`, 工具为渲染端静态 dist + Playwright + electronAPI mock)。
- mock 边界: voice 页在 mock 下进入渲染死循环, 不入审计(口径同 inc-196); mock 的布尔/形状猜测可能伪造或隐藏状态, 最终验收以真实 Electron 应用为准。
- e2e(E2E_ELECTRON=1)跑真实应用, 是权威验收路径; 本批已同步 models-crud.spec.ts L127 与 settings-p7.spec.ts L79 定位器到 .empty-state(两定位器命中 Settings 内嵌面板而非 /models 路由页, 勘察修正已入账 inc-198/inc-199)。

## 6. 验收签署

- 门禁复跑结果: ________ 日期: ________
- 人工复核 light/dark: ________
- 产品决策项 #1(首启默认档)决策: ________
- 产品决策项 #2(空态文案 i18n)排期: ________
- 验收人: ________