# 设置域检索: 分区锚点化 + 面板深粒度设置搜索调研 (inc-410)

日期: 2026-12-17
主题: 命令面板第四检索域(设置) —— 页签/分区直达深链,完成「页面/会话/技能/设置」检索闭环

## 一、问题与动机

inc-408 把会话/技能纳入面板检索后,「搜设置项」成为最高频缺口: 用户搜「主题」「沙箱」
「预算」时,期望直达设置页对应位置,而不是只得到一个粗粒度的「系统设置」入口。
入口粒度必须等于用户心智粒度 —— 这是 inc-408 Backlog 第 2 项,也是面板
「跨域检索中枢」叙事的最后一块拼图。

设置页现状(取证): 基础设置 tab 内 4 个分区(通用设置/执行安全/成本预算/快捷键设置)
无任何 id 锚点;其余 13 个页签(models/mcp/git/...)为纯页内状态(activeTab),
仅 4 个配置中心页有路由。外部无法深链到任何设置内部位置。

## 二、取证

- Settings.vue(1833 行)结构: 全部 tab panel 用 v-show(DOM 常驻)→ scrollIntoView
  无需等待渲染;backupTitle h2 实为「数据备份」tab 内容而非 basic 分区(初判修正)。
- useSettingsNavigation: activeTab 初始化只认 initialConfigPath(路由 props),
  query 完全不参与;route.path watch 对「同路径不同 query」不触发。
- zh-CN.ts 文案核对: basicTab=基础设置 ... dataTab=数据备份, shortcut=快捷键设置,
  backupTitle=本地备份与恢复 —— 目录标题与 i18n 口径一致。

## 三、行业交叉参照

1. **VS Code Settings 搜索**(code.visualstudio.com/docs 已验证可达): 设置项搜索
   直达具体设置行并高亮 —— 「入口粒度=心智粒度」的范本;本迭代采纳其「分区直达」
   粒度(行级索引需要设置项元数据化,记入 Backlog)。
2. **Raycast/Linear 对象检索**(inc-408 已参照): 检索域按对象类型分组;本迭代延续 ——
   设置页签与基础设置分区各自成组,标签「设置」/「基础设置 · 分区」。
3. **Mullet & Toomim 2007 command classes**(inc-408 已参照): 可发现性依赖可搜索的
   名称空间 —— 本迭代把 14 页签 + 4 分区 + 每域关键词纳入名称空间。
4. **深链分享惯例**(docs 类站点的 #anchor 分享): 消费后**不清除** query.tab/sec ——
   与 inc-408 的 ?c 消费后清参不同: 设置深链保留可分享性,重进页面再跳转是期望行为。

## 四、设计与实现

1. **纯函数目录 `src/utils/settingsCatalog.ts`**(新):
   - SETTINGS_TAB_KEYS(14,与 navTabs 对齐,契约测试锁定)+ SETTINGS_TABS(标题/图标/关键词);
   - BASIC_SECTIONS(4 锚点: general/security/budget/shortcuts);
   - buildSettingsItems: fuzzyMatch 复用 palette-sources(打分口径统一),关键词跨字段取最大分,
     相关性降序(稳定排序保持目录序),帽 8,空查询返回空(与 inc-408 会话/技能组同口径);
   - 图标一律取 runtimeIcons 已注册名(目录测试直接断言 `icon in runtimeIcons`,
     与 runtime-icon-registry 门禁双保险)。
2. **Settings.vue 锚点化**: 4 个 basic 分区加 `id="settings-sec-*"`;
   `?sec=<id>` 消费 —— onMounted nextTick + watch query.sec 双路径 scrollIntoView(block:start),
   非法/缺省静默忽略(fail-open);v-show DOM 常驻使滚动无需等待渲染。
3. **useSettingsNavigation query.tab 深链**: activeTab 初始化序 initialConfigPath > 合法
   query.tab > basic;新增 query.tab watch 覆盖「已在设置页的应用内导航」(path watch 不触发);
   防御式取 query(单测替身 route 无 query 不崩)。
4. **CommandPalette.vue**: 新增「设置」「基础设置 · 分区」两组;项动作
   `/settings?tab=<key>&sec=<id>`;评分加权 +0.4(仅命中时加,遵守 M4-N 纪律)。

## 五、偏离如实声明

- 设置**行级**搜索(直达某一条设置,如「开机自启」)未做 —— 需要把设置项元数据化
  (id/标题/关键词注册表),是更大的工程,记入 Backlog。
- 目录标题为硬编码中文(与面板既有口径一致);i18n 化随面板整体迁移,记入 Backlog。
- 其余 13 个页签的内容区未做分区锚点(只有 basic 有分区结构);页签级深链已覆盖。

## 六、测试

- 新增 tests/unit/settings-catalog.test.ts(11 例): 目录契约(14 页签/4 分区/图标全注册)/
  空查询/页签命中/分区命中带 sec/关键词跨字段/数量帽/相关性排序/无关查询。
- 扩展 tests/unit/settings-navigation.test.ts(+6 例): 合法/非法/非字符串 query.tab、
  initialConfigPath 优先级、应用内 query 变化 watch 同步与非法不动。
- 新增 e2e KS11: 面板搜「预算」→「基础设置 · 分区」组命中成本预算 → 点击 →
  hash 含 sec=budget → #settings-sec-budget 可见且滚入视口(全链路)。
- 本地 e2e: keyboard-shortcuts 10/10(含 KS10 会话深链 + KS11 设置深链)。
- 门禁: eslint / tsc --noEmit / vue-tsc --noEmit 全过;全量 vitest 见证据 JSON。

## 七、Backlog 增量

1. 设置项行级索引(「开机自启」直达具体设置行)—— 需设置项元数据注册表。
2. 面板目录 i18n 化(与面板硬编码中文文案一并迁移)。
3. 其余页签内容区的分区锚点化(按需,当前 basic 分区已覆盖最高频搜索词)。
