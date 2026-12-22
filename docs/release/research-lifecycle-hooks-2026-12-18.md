# 用户级生命周期 Hooks 调研与设计（inc-413）

> 差距来源：`docs/release/competitive-gap-audit-2026-12-17.md` §3 G3「生态面三件套」——
> hooks + 公开技能层 + MCP server 暴露。路线图（§4 第 3 行）明确顺序「hooks → 公开技能层
> → MCP server 暴露（按此顺序，hooks 最小先行）」。本迭代兑现第一件。

## 1. 竞品参照（Claude Code hooks 语义）

Claude Code 的用户级 hooks 是「规范制定者」生态位的核心扩展点：用户在配置中声明
matcher + command，宿主在工具生命周期切点运行命令，命令经 stdin 收 JSON 载荷、
以退出码与 stdout JSON 表达裁决。关键语义（据知识库，离线未验证，对外引用前须复核）：

- 事件：PreToolUse（工具执行前）/ PostToolUse（工具执行后）等。
- PreToolUse 裁决：exit 0 放行；exit 2 阻断且 stderr 回喂模型；其余非零为
  非阻断错误（继续执行）；stdout JSON `{"decision":"allow"|"block","reason":...}`
  可表达更细裁决。
- PostToolUse 只观察不阻断（通知/上报/二次加工）。
- hooks 以用户权限执行，无沙箱——「用户显式配置即授权」的信任模型。

WorkBuddy/Codex/Hermes 无同形态公开参照（知识库断言）。NW 已有的最近资产是
ToolGate（权限门）与 commandDecide 审计链——hooks 复用其纪律而非另起炉灶。

## 2. 设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 切点位置 | ToolGate 放行后、`call.phase='started'` 副作用标记前 | 被拦截的调用不产生副作用标记，run checkpoint 恢复语义完好；权限门在前保证 hook 不会越过 RBAC/确认门先执行 |
 | 裁决语义 | exit 2 / JSON block → 拦截；其余非零/超时/异常 → 非阻断错误 + 审计 | 对齐 Claude Code；「拦得住」只认显式信号，误伤面最小 |
 | 引擎失败策略 | 对调用方永不 throw（fail-open + 审计） | hook 是用户扩展点不是 agent 命门；与 commandDecide 审计纪律同构 |
 | 配置写入 | fail-closed（写失败 throw + 持续阻断） | 写不进去还回报成功＝用户以为规则生效了；与 McpConfigStore.writeBlocked 同款 |
 | 执行方式 | shell 执行 + stdin JSON 载荷 | stdin 传参避开命令行拼接的 shell 注入面；载荷/输出全有界截断 |
 | 超时回收 | Windows taskkill /T /F 杀进程树 | cmd.exe /c 派生的孙进程不随 cmd 退出；daemon 化派生不在回收范围（诚实残余） |
 | 并发 | 匹配规则串行、第一个 block 即停 | 并行会让「一 block 一 allow」的裁决顺序不可解释；可审计性优先 |
 | 事件隔离 | Pre/Post 各自筛选，互不误触发 | 单测钉住 |
 | 总开关 | 存储级 enabled，false 时引擎跳过全部规则（规则保留） | 临时停用不丢配置；对齐「失败关闭」但不清除用户资产 |

## 3. 安全边界（攻击面目录表面 3 已同步）

- 规则文件 `userData/hooks.json`：schemaVersion 版本化、损坏保全副本、未来 schema
  只读保护、读取路径逐条跳过非法条目。
- matcher/command 校验 fail-closed：空/超长（200/2000）/控制字符拒绝；timeoutMs
  夹到 [1s, 120s]。
- stdin 载荷：tool_input 16KB、tool_result 8KB 截断并标记；stdout/stderr 采集 8KB
  上限；审计条目输出 2KB 截断。
- 审计：每次实际运行落 `userData/audit/hooks.audit.jsonl`（含被拦截的），
  截断标记齐全；审计写失败不改变裁决，只记 console.error。
- 信任模型如实呈现：命令以用户权限执行、无沙箱——设置面板明示 + 试运行按钮
  （合成载荷先核对再依赖）。

## 4. 接线面

- 引擎：`electron/hooks/HookEngine.ts`（执行器/审计 sink 均可注入）。
- 纯逻辑：`electron/hooks/HookTypes.ts`（匹配/校验/裁决解析，零 electron 依赖）。
- 存储：`electron/hooks/HookConfigStore.ts`（可注入路径，node 环境可测）。
- brain：`LlmAgentBrain.executePendingToolCall` 两处接线（Pre 拦截路径与 gate deny
  同构：finishToolCall + tool_result 事件 + checkpoint；Post 观察型，永不改结果）。
- IPC：`hooks` 域 6 通道（list/setEnabled/add/update/remove/test），registry 契约 +
  三方一致性守卫登记；preload/api/hooks.ts；渲染端 d.ts 镜像。
- UI：设置 → 插件页签第二功能块 `HookPanel.vue`（列表/总开关/逐条启用/编辑/删除/
  试运行结果内联展示）。

## 5. 诚实残余（v1 不做，后续迭代候选）

1. hook 内修改工具入参（Claude Code updatedInput）——不做，拦截/放行二值已覆盖主场景。
2. permissionDecision=ask（升级人工确认）——不做，NW 的确认门在 ToolGate 层，
   hook 再引入 ask 会造成双门语义分叉。
3. HTTP hooks / 远程 hooks——不做，v1 只支持本机命令。
4. hook 级细粒度 RBAC——v1 只有总开关 + 逐条启用 + 试运行；能力级拦截记入攻击面
   目录缺口观察项。
5. daemon 化派生进程的超时回收——taskkill /T 覆盖常规派生，脱离进程组的 daemon 不在范围。
6. 事件面只有工具环两切点——SessionStart/Stop/SubagentStop 等生命周期事件待生态
   需求明确后再扩（G3 后续件：公开技能层、MCP server 暴露）。
7. UI 文案硬编码中文——随面板 i18n 一并迁移（G10 挂账同批）。

## 6. 测试证据

- `tests/unit/hook-engine.test.ts`（42 例）：matcher 语义、exit-code 裁决解析、
  输入校验 fail-closed、引擎 allow/block/error 三分、超时、执行器 throw 兜底、
  stdin 载荷与截断、事件隔离、试运行。
- `tests/unit/hook-config-store.test.ts`（14 例）：版本化读写、合并更新、损坏保全、
  未来 schema 保护、legacy 兼容、非法条目逐条跳过、写入 fail-closed 阻断。
- 守卫回归：ipc-channel-registry（hooks 域登记，40 域）、ipc-split-guard、
  attack-surface-catalog-guard（表面 3 同步）、preload-api-dts-guard。
- 过程教训（已修复并被测试钉住）：引擎 `rulesProvider()` 曾返回函数而非数组，
  调用方漏一层解包导致 `.filter` 抛错被兜底 catch 吞掉、hooks 静默失效——
  密集断言（outcomes 必须非空 + 审计必须落行）首跑即报红；重构为 `currentRules()`
  直接返回数组并在方法注释里钉住教训。

## 7. inc-428 更新（插件 hooks v2，2026-12-22）

- 规则源扩展：从「仅用户配置」到「用户 + 插件清单声明」。plugin.json 的
  `contributes.hooks`（PreToolUse/PostToolUse 两事件，fail-closed 校验复用
  `normalizeHookRuleInput`，单插件 ≤32 条，原型污染键整包拒绝），激活成功后由
  PluginManager 经 `HookRuleRegistry` 注册进 HookEngine（逐提供者失败隔离 +
  rules() 活性检查），停用/崩溃/目录消失即注销；引擎合并顺序 = 用户规则在前、
  插件规则在后，串行 first-block-wins 不变。
- 总开关语义明确：关 = 用户规则与插件规则全停（「关掉 hooks」就是全关）。
- 每 hook 权限边界：插件 hook 进程宿主 env 白名单过滤（`buildSanitizedHookEnv`，
  密钥/代理变量不透传；经 shell 执行时 cmd.exe 会自派生标准会话变量——
  HOMEDRIVE/HOMEPATH/PROMPT 与登录身份三件套，实测口径见 e2e PH3）+ cwd 收敛
  插件目录 + NW_PLUGIN_ID/NW_PLUGIN_DIR 身份注入；用户规则维持全量继承
  （信任等价于本人 shell）。
- 审计链复用（本批「复用 ToolGate 审计链」的落地口径）：hook 行并入统一账本
  `userData/audit/openclaw.audit.jsonl`（kind:'hook'，信封与 commandDecide 的
  writeDenyRow/mcpCallAudit/网络归因同构：denied/denialReason/phase/
  confirmChannel='hook'/hookSource 出处），独立 hooks.audit.jsonl 退役（存量文件
  不迁移，原地静置）；HookPanel 说明与 e2e 断言同批更新。
- §5 残余状态：#4（细粒度 RBAC）——插件 hooks 已有执行边界，但能力级/网络级
  拦截仍未做，用户 hooks 信任模型不变，观察项保持开放；#1/#2/#3/#5/#6 维持原样；
  #7 已随 G10（inc-425）完成。
- 新增测试证据：tests/unit/hook-rule-registry.test.ts（8 例）、
  tests/unit/hook-engine-plugin.test.ts（14 例）、plugin-manifest.test.ts hooks 组
  （5 例）、plugin-manager.test.ts hooks 生命周期组（6 例，含沙箱崩溃注销真实
  子进程）、hook-config-store.test.ts 总开关/来源剥离组（2 例）；e2e
  tests/e2e/plugin-hooks.spec.ts（PH1 拒绝/PH2 超时/PH3 边界+审计落盘/PH4 停用注销）。
