# 设置行级检索: 行锚点索引 + 深链直达该行与落点高亮调研 (inc-411)

日期: 2026-12-17
主题: 命令面板设置域的第 5 种检索粒度 —— 直达某条具体设置行(VS Code Settings 行级搜索粒度)

## 一、问题与动机

inc-410 完成页签/分区两级深链后,检索粒度仍停在「分区概览」: 用户搜「开机自启」
落到整个「通用设置」分区,仍需在分区里自己扫找那一行。用户搜一个词时,心智目标是
「那条设置」,不是「那一页」。inc-410 报告 Backlog 首位即「设置行级索引(直达某条
设置如开机自启)—— 需设置项元数据注册表」,本迭代兑现。

## 二、取证

- Settings.vue 基础设置 4 分区共 18 条静态 setting-row: 通用 9 行(开机自启/安全模式/
  显示思维链/主题/默认模型/界面语言/窗口置顶/贴边隐藏/网关访问令牌)、执行安全 5 行
  (沙箱档位/自动审查/网络请求记录/web_fetch 内网放行/工作目录)、成本预算 2 行
  (日预算上限/今日状态)、快捷键 2 行(全局唤起快捷键/反馈与帮助)。
- 「安全模式请求挂起」行为 v-if 动态出现,不属静态设置项,不索引(静态目录会成死链)。
- inc-410 的 ?sec 消费(consumeSectionAnchor)是唯一深链路径;行级需要新 id 锚点与新消费分支。
- 文案核对(zh-CN.ts): autostartLabel=开机自启 / safeModeRestartLabel=安全模式 /
  showThinkingLabel=显示思维链 / languageLabel=界面语言 / globalShortcut=全局唤起快捷键 /
  feedback=反馈与帮助;执行安全与成本预算分区文案为模板硬编码中文 —— 目录标题与页面
  显示文案逐字一致(搜到的词 = 页面上看到的词)。
- runtimeIcons 已注册 48 名;18 行图标全部取自其中(Lightning/Refresh/Memo/Moon/
  MagicStick/Setting/Monitor/Key/Lock/Filter/Connection/Unlock/Folder/TrendCharts/
  Operation/EditPen),目录契约测试直接断言 icon in runtimeIcons,与门禁双保险。
- CommandPalette 全局挂载于 AppLayout.vue → cmd:open-palette 事件任意页面可用
  (KS12 从设置页开面板成立);fuzzyMatch 口径: 子串=2/字符顺序=1/否则 0。

## 三、行业交叉参照

1. **VS Code Settings 搜索**(https://code.visualstudio.com/docs/configure/settings,
   HEAD 200 实测): 搜索直达具体设置行并高亮 —— 行级粒度的范本。本迭代完整采纳:
   行锚点 + scrollIntoView 居中 + 落点脉冲高亮。
2. **NN/g 十大可用性启发式 #1 系统状态可见性**(https://www.nngroup.com/articles/
   ten-usability-heuristics/, HEAD 200 实测): 深链跳转后用户必须知道「我被带到了
   哪里」—— 高亮脉冲是它的视觉回答;3 秒自动移除避免常驻视觉噪音。
3. **Windows ms-settings: URI / macOS 系统设置锚点深链**(产品行为参照;文档 URL
   在本网络不可达,如实声明见五): OS 级设置深链同为「直达具体设置位置 + 落点可见」范式。
4. **Raycast/Linear 按域分组**(inc-408/410 已参照): 行级结果独立成组「设置项」,
   与「设置」(页签)「基础设置 · 分区」三种粒度并存不互相挤占。
5. **WCAG 2.3.3 动画偏好**: 项目 global.scss 已有全局 prefers-reduced-motion 压缩规则,
   新动画自动继承降级,无需单独处理(全局规则保留 animationend 语义的注释先例延续)。

## 四、设计与实现

1. **settingsCatalog.ts 扩展**(纯函数纪律不变): SettingsRowEntry 接口 + BASIC_ROWS
   18 行注册表(key/section/title/icon/keywords)+ buildSettingsRowItems —— 打分口径
   与 buildSettingsItems 完全一致(标题/关键词跨字段取最大分,相关性降序稳定排序),
   默认帽 6(行级是精确目标,露出宜少而准),空查询返回空同口径。query 三参齐全
   { tab: 'basic', sec: 父分区, row: key } —— sec 作行缺失时的回退锚点。
2. **Settings.vue**: 18 行加 id=settings-row-<key>(脚本化插入,逐行断言防错挂);
   consumeSectionAnchor 升级 consumeDeepAnchor: row 优先(scrollIntoView block:center
   + flashTargetRow),行缺失/非法回退 sec(block:start);flashTargetRow 先清旧高亮
   (连续深链不残留双高亮)再加 .settings-row--target,3 秒自动移除;watch 扩为
   [query.sec, query.row] 双通道。
3. **Settings.scss**: .settings-row--target + @keyframes settings-row-flash ——
   primary light-9 背景 + light-5 内描边,保持 60% 时长后淡出,2.8s ease-out;
   全局 reduced-motion 规则自动压缩。
4. **CommandPalette.vue**: kind 联合加 'settings-row';settingsCommands 统一映射
   页签/分区/行三源(同一动作构造);scoreItem 加权分支纳入 settings-row(+0.4,
   仅命中时加,M4-N 纪律);groupedResults 新增「设置项」组,位于「基础设置 · 分区」之后。
5. **深链保留策略**: 沿用 inc-410(消费后不清参,可分享,重进再跳是期望行为)。

## 五、偏离如实声明

- 行级索引仅覆盖基础设置 tab(18 行)。其余 13 页签多为动态数据管理(模型列表/凭据/
  记忆条目),行级索引需要数据驱动索引源而非静态目录,记入 Backlog。
- 高亮脉冲的「类存在 3 秒」未在 e2e 直接断言(时序敏感易 flaky,绿 CI 是验收标准);
  e2e 断言 hash + 行可见 + 视口内的确定链。
- 目录标题与行标题硬编码中文(沿 inc-410 口径,随面板 i18n 一并迁移)。
- docs.raycast.com 本网络 ENOTFOUND、learn.microsoft.com 的 ms-settingsuri 路径 404、
  developer.android.com 超时 —— 相应参照按产品行为引用,未做 URL 验证,如实声明。

## 六、测试

- settings-catalog.test.ts 新增 8 例: 行级契约(18 行/key 唯一/分区归属)、图标注册、
  空查询、开机自启三参 query 与标题优先、内网子串命中、审计关键词跨字段、数量帽、无关查询。
- e2e KS12: 面板搜「开机自启」→「设置项」组命中 → 点击 → hash 含 row=autostart →
  #settings-row-autostart 可见且滚入视口。
- 定向 7 文件 100/100(含 Settings 组件挂载与 CommandPalette 组件测试零回归);
  eslint / tsc / vue-tsc 全过。
- 全量 vitest: 8533 passed / 1 failed / 36 skipped(585 文件, 621s)—— 唯一失败为
  mcp-server-requests 的 legacy SSE 用例(MCP 域,与本次改动无交集): 全量并行负载下
  服务器进入 crashed 态,单独重跑 4/4 通过,判定为启动竞态 flaky;计数对账
  8526 基线 + 8 新增 = 8534 吻合。覆盖率 statements 73.26 / branches 69.66 /
  functions 66.69 / lines 74.6 全达标(与 inc-410 基线持平)。
- 本地 e2e keyboard-shortcuts 11/11(44.1s,含 KS12 行级深链全链路首跑即过)。

## 七、Backlog 增量

1. 其余页签行级索引: 模型/凭据/记忆等动态数据需要运行时索引源(数据驱动而非静态目录),
   与 inc-410 的「其余页签分区锚点」合并规划。
2. 面板目录 i18n: 页签/分区/行三级标题全中文,迁移时机确定(用户可见缺陷级)。
3. 落点高亮可测性: 注入 window.__lastDeepLinkRow 之类测试钩子,让「高亮兑现」可 e2e 断言。
4. mcp-server-requests legacy SSE 用例加固: 并行负载下服务器启动竞态可进 crashed 态
   (inc-411 全量首现 flaky,单独重跑即过)—— 加重试或就绪等待,消除偶发红。
5. (沿袭)npm audit 周期监控 job;CI 步骤排序(audit 失败不再跳过 e2e);并行 e2e worker
   端口分配表;ubuntu 失败工件上传;mock-llm 故障注入开关。
