# 命令面板 v2: 跨域检索中枢 + 会话深链断链修复调研 (inc-408)

日期: 2026-12-16
主题: 命令面板从「静态导航清单」升级为「会话/技能跨域检索入口」,并修复 ?c 深链死链

## 一、问题与动机

用户验收反馈原话:「这个命令面板我感觉没有什么用」。取证后确认不是错觉,有结构性根因:

1. **死链(最致命)**: 面板「最近对话」项一直 push `/chat?c=<会话id>`,但 Chat.vue 只消费
   `?prompt`,从未读取 `?c` —— 点击「继续对话」只是打开 Chat 页(停在默认会话),
   用户感知为「点了没反应」。功能存在但链路断裂,比没有更伤信任。
2. **内容静态**: 面板只有 12 个导航项 + 4 个动作 + 5 个提示词模板,全部硬编码。
   用户数据(会话历史、已装技能)完全不在检索域内 —— 面板搜不到用户自己的东西,
   自然「没什么用」。
3. **与侧栏重复**: 纯导航职能与 SideNav 高度重叠,面板的独有价值(跨域即时检索)缺席。

## 二、取证

- 断链定位: CommandPalette.vue recentConversations action = `router.push({path:'/chat', query:{c:id}})`;
  Chat.vue 全文件仅 `route.query.prompt` 一处消费 query(grep 证实),`?c` 无任何读取方。
- 正常切会话路径: ChatSidebar `@click=emit('select', conv.id)` → useConversationActions
  .handleSelectConversation → chatStore.selectConversation(id) —— 面板复用同一条 store 路径即可,
  无需新机制。
- 本地 e2e 全链路验证(见第六节): 首跑失败暴露「e2e 跑 dist 构建产物」这一环境事实 ——
  改源码后必须先 npm run build,否则 e2e 测的是旧 bundle(已记入环境教训)。

## 三、行业交叉参照

1. **Raycast** (https://www.raycast.com/docs, HEAD 200 实测): 命令面板的核心是
   「扩展检索域」—— 内置 + 用户数据 + 第三方 extension;空查询展示最近与推荐,
   有查询则全宇宙检索。本迭代采纳: 会话/技能进入检索域,空查询保留最近对话组。
2. **Linear** (https://linear.app/docs, HEAD 200 实测): 面板内对象搜索(issue/项目)
   与命令执行同框,按域分组 + 键盘流不中断。本迭代采纳: 会话/技能独立分组标签。
3. **VS Code Quick Open / Command Palette**
   (https://code.visualstudio.com/docs/getstarted/userinterface, HEAD 200 实测):
   文件搜索按相关性排序 + 数量帽,避免长列表淹没;命令与跳转同入口。
   本迭代采纳: 会话帽 8、技能帽 6,名称命中加权高于描述命中。
4. **withfig/autocomplete** (https://github.com/withfig/autocomplete, HEAD 200 实测):
   「把分散入口收敛为单一检索面」的极端案例 —— 验证了收敛方向,但其纯补全定位
   不适合桌面 Agent,不采纳其无分组形态。
5. **学术参照**: 命令面板属 "command language" 交互范式(Mullet 与 Toomim 2007,
   "Command Classes: A Design Pattern for Introducing, Customizing, and
   Researching Command Commands")—— 该论文指出命令面板的可发现性依赖
   「可搜索的名称空间」;静态清单的名称空间太小,正是本面板「没用」的理论根因。

## 四、设计与实现

1. **纯函数检索源 `src/components/common/palette-sources.ts`**(新):
   - `fuzzyMatch` 自 CommandPalette.vue 原样迁移(子串 2 / 字符顺序 1 / 不匹配 0),打分口径不变;
   - `buildConversationItems`: 只取 active、排除最近组已展示条目(excludeIds 防重复出现)、
     相关性 → 置顶 → updatedAt 排序、帽 8;畸形输入静默跳过;
   - `buildSkillItems`: 名称/描述/触发词三域命中、名称命中 +0.5 加权、启用优先、
     停用打「已停用」徽章(搜得到但知道为什么不可用)、帽 6;
   - 返回 `refId`(原始 id),调用方不做前缀反解。
2. **CommandPalette.vue**: 新增「会话」「技能」两组(标签精确区分「最近对话」);
   技能索引首次打开懒加载 + 60s TTL + 失败 fail-open(console.warn,组缺席不阻塞面板);
   会话项动作 `/chat?c=<refId>`;评分加权 会话 +0.6 / 技能 +0.2(仅命中时加,遵守 M4-N 纪律)。
3. **深链修复 `src/composables/useChatDeepLink.ts`**(新):
   `consumeConversationDeepLink()` —— 列表空先 fetch(失败 fail-open 仍尝试切换);
   selectConversation 后 router.replace 清 `c` 保其余 query(防刷新/回退重复触发)。
   Chat.vue 双路径消费: onMounted(冷启动深链)+ watch(route.query.c)(应用内导航,
   不重走 onMounted);replace 清参后 watch 不循环。
4. **依赖注入窄接口**(chatStore/route/router 结构化最小面),composable 纯单测可覆盖。

## 五、偏离如实声明

- 技能项动作目前只直达 `/skills` 页,不在面板内直接执行技能(执行入口在页内,
  面板内执行需要技能运行上下文,超出本迭代范围,记入 Backlog)。
- 设置页内嵌 tab(基础设置里的分区)未索引 —— Settings 基础页无锚点结构,
  深粒度设置搜索需要先给设置页加分区 id,记入 Backlog。
- 会话搜索只搜标题,不搜消息正文(正文检索需要索引层,记入 Backlog)。

## 六、测试

- 新增 `tests/unit/components/palette-sources.test.ts`(17 例): fuzzyMatch 迁移语义 /
  会话过滤排序帽去重 / 技能加权徽章 / 畸形输入守卫。
- 新增 `tests/unit/useChatDeepLink.test.ts`(6 例): 无深链 / 非法值 / 正常消费清参 /
  空列表先拉取 / fetch 抛错 fail-open / trim。
- 新增 e2e KS10(keyboard-shortcuts.spec.ts): 建会话 → 离开 Chat → 面板按标题搜 →
  「会话」组命中 → 点击 → 断言回 Chat 页且侧栏 active 选中目标会话(全链路死链回归)。
- 本地 e2e: keyboard-shortcuts 9/9(含 KS10 全链路深链回归);受影响批次 chat-agent / all-nav-routes /
  user-view-walkthrough / user-journey / verification-checklist 38/38(2.4m)。
- 全量 vitest 首跑暴露两处真实回归,均本迭代内修复:
  1. 旧套件 tests/unit/command-palette.test.ts 不装 pinia → 新增 useChatStore() 后挂载即崩;
     按该文件既有「本地假实现」风格补 @/stores/chat mock(空会话列表),24/24 恢复;
  2. runtime-icon-registry 门禁抓到 palette-sources 引用的 ChatLineRound 未注册
     (图标会渲染空白)→ src/icons/runtimeIcons.ts 导入表与映射表双处补注册,门禁恢复 1/1。
     该门禁正是为「字符串图标名必须可解析」而设,首跑即兑现价值。
- 门禁: eslint / tsc --noEmit / vue-tsc --noEmit / 全量 vitest 见证据 JSON。

## 七、Backlog 增量

1. 面板内直接执行技能(带运行上下文)或至少预填技能搜索词到 /skills。
2. 设置页分区锚点化 → 面板深粒度设置项搜索。
3. 会话正文检索(标题 + 最近消息摘要)。
4. e2e 环境纪律: 改渲染端源码后本地 e2e 前必须 npm run build(e2e 加载 dist 产物);
   考虑在 e2e-ci.mjs 加 dist 新鲜度检查或文档化。
