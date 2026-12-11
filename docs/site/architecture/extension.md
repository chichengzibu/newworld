# New World 扩展开发

> 如何扩展 New World:插件 SDK（第三方首选，不改源码）/ 添加新 LLM provider / 新 IM channel / 新权限规则 / 新视图。

## 总览

扩展 New World 主要有 5 类入口:

1. **插件 SDK** — `electron/plugin/`（第三方首选：放目录 + 用户启用，不改源码，见下方专节）
2. **LLM provider** — `electron/llm/adapters/`
3. **IM channel** — `electron/channel/`
4. **Permission 规则类型** — `electron/permissions/`
5. **Renderer 视图** — `src/views/`

---

## 插件 SDK（第三方扩展首选）

插件是唯一**不需要改源码**的扩展方式：第三方把目录放到 `userData/plugins/`，用户在设置里启用后，工具即进入 Agent 的工具表。核心实现在 `electron/plugin/`，IPC 在 `electron/ipc/plugin.ts`。

### 信任模型（先读这段）

**启用后的插件代码缺省在专属 Node 子进程（进程沙箱）里执行，主进程只通过 JSON-lines 协议接收工具声明与结果消息。** v1 沙箱提供：进程边界、消息尺寸上限（4 MiB/条）、激活与调用超时、并发上限（16）、Windows Job Object 内存/进程限额（缺省 1024 MB / 16，`KILL_ON_JOB_CLOSE` 整树回收）、崩溃隔离（子进程崩溃 → 插件置 error、工具移除、不自动复活）。

它**不提供**：AppContainer 级文件/网络边界、按 `permissions` token 的细粒度拦截、插件市场审查。风险仍靠以下几层控制：

1. 用户必须显式安装并启用，不会自动加载；
2. 清单 `plugin.json` 走 fail-closed 校验，任何字段不合法整包拒绝；
3. 清单 `contributes.tools` 声明与运行时 `registerTool` 实现交叉校验，未声明的工具一律拒绝；
4. 插件工具一律 `requiresPermission=true` / `sideEffect=true`，仍走 ToolGate 确认门；
5. 每个插件激活互相隔离，一个坏插件不影响其他插件与宿主；
6. 沙箱不可用（bootstrap 缺失、协议违规、进程异常退出）时激活失败关闭，不回退主进程内执行。

不要对外宣传「强隔离」「企业级安全沙箱」。

**插件作者须知（stdout 纪律）**：子进程的 stdout 是协议通道，`console.*` 会被重定向为宿主日志；直接写 `process.stdout` 的插件代码可能污染协议并被宿主按违规终止。进度回调经 `ctx.onProgress` 跨边界转发；`AbortSignal` 不跨进程，中止以 cancel 消息尽力传达。实现见 `electron/plugin/sandbox/`（协议纯函数层 / 子进程引导 / 宿主运行时）。

### 插件结构

```
userData/plugins/
  my-plugin/
    plugin.json      # 清单（必需）
    index.js         # 入口模块（路径由清单 main 指定）
```

### 清单 plugin.json

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "description": "这个插件做什么",
  "author": "your-name",
  "license": "MIT",
  "main": "index.js",
  "permissions": ["network"],
  "contributes": {
    "tools": [
      {
        "name": "hello",
        "description": "Say hello",
        "parameters": { "type": "object", "properties": { "name": { "type": "string" } } }
      }
    ]
  }
}
```

校验规则：`id` 小写字母/数字开头，可含 `.` 与 `-`；`version` 为 semver（x.y.z）；`main` 必须是插件目录内相对路径（拒绝 `..`、绝对路径与盘符）；工具名仅限字母/数字/下划线/连字符，不得重复，最多 64 个；`__proto__` 等原型污染键拒绝；清单上限 64 KiB。

### 入口模块

```js
// index.js（CommonJS 或 ESM 皆可，宿主优先取 default 导出）
module.exports = {
  async activate(ctx) {
    // ctx: { pluginId, pluginDir, config, registerTool, log }
    ctx.registerTool('hello', async (args, toolCtx) => {
      // toolCtx: { pluginId, signal?, onProgress? }
      return { ok: true, result: `Hello, ${args.name ?? 'world'}` }
    })
  },
  async deactivate() {
    // 可选：停用时清理
  },
}
```

TS 作者可用 `electron/plugin` 的 `definePlugin()` 作身份辅助。声明与实现必须一一对应：注册了清单未声明的工具、或声明了却没提供实现，宿主都会把该插件置为 `error` 并拒绝。

### 生命周期与 agent 集成

- **扫描**：宿主扫描 `userData/plugins/`，解析清单；清单无效的目录也会以 `state=error` 列出，不静默消失。
- **激活**：加载入口模块 → `activate(ctx)` → 收集工具 → 对照清单交叉校验 → 适配成 `PiPiTool`（命名空间 `plugin__<id>__<tool>`）。
- **同步**：启用/停用/启动后由 `LlmAgentBrain.syncPluginTools()` 把激活工具同步进 agent 工具表（内置优先，同名跳过）。
- **停用**：调用 `deactivate()` 并按命名空间前缀从工具表移除该插件工具。

### 管理面板

### 安装方式

两种：

- **zip 包导入**：设置页「插件」页签点「导入插件」选择 zip 包。安装器先解压到临时目录并校验（符号链接与 `..` 路径越界拒绝、`plugin.json` 清单必须唯一、清单声明的入口模块必须存在、id 重复拒绝且不覆盖已有插件），校验通过才提交到 `userData/plugins/<id>/`；任一步失败都清理临时与目标目录，不留半安装插件。
- **手动放置**：把插件目录放到 `userData/plugins/<id>/` 后，在设置页点「重新扫描目录」。

解压复用与技能包导入共用的 `electron/core/safeArchive.ts`（路径规范化、流式大小预算、不覆盖写）。包限额：压缩 ≤8 MiB、条目 ≤200、单文件 ≤4 MiB、解压总量 ≤16 MiB。

### 管理面板

设置页「插件」页签（`src/components/settings/PluginPanel.vue`）：列出插件与四态标签（未启用/已启用/清单错误/已停用）、一键启用停用、zip 包导入、重新扫描目录；空态、加载失败与 API 不可用状态如实显示，清单错误的插件标红且不可启用。

### IPC 与类型

- 通道：`plugin:list` / `plugin:get` / `plugin:enable` / `plugin:disable` / `plugin:refresh` / `plugin:install`（`electron/ipc/plugin.ts`，6 个）。
- 渲染层类型：`src/types/electron-api.d.ts` 的 `plugin` 命名空间与 `PluginRecord` 等类型。
- 测试：`tests/unit/plugin-*.test.ts`（清单 / SDK / 适配器 / 宿主 / 管理器 / 安装器 / 沙箱协议 / 沙箱运行时，共 131 例，其中沙箱相关 46 例用真实子进程跑全链路）与 `tests/unit/components/PluginPanel.test.ts`（13 个管理面板组件测试）。

### 边界（v1 如实）

- 安装方式是 zip 包导入或手动放置目录；尚未做破坏性卸载。
- 进程沙箱 v1 已落地（子进程隔离 + 协议边界 + Job Object 限额 + 崩溃隔离）；尚无 AppContainer 文件/网络边界与按 permissions token 的细粒度拦截，权限模型仍依赖 ToolGate + 用户确认。
- 暂无 CPU 配额与插件市场；非 Windows 平台的等价隔离未实现。

---

## 1. 添加新 LLM provider

### 步骤

1. 创建 `electron/llm/adapters/<name>.ts`
2. 实现 `LlmAdapter` interface:
   ```ts
   export interface LlmAdapter {
     name: string
     chat(req: LlmChatRequest): Promise<LlmChatResponse>
     streamChat(req: LlmChatRequest, onChunk: (chunk: string) => void): Promise<void>
     listModels(): Promise<LlmModelInfo[]>
   }
   ```
3. 在 `electron/llm/LlmClient.ts` 注册:
   ```ts
   case 'myprovider':
     return new MyProviderAdapter(config)
   ```
4. 在 `electron/llm/types.ts` 加 provider 类型
5. 写测试: `tests/unit/llm/myprovider-adapter.test.ts`
6. 更新 IPC handler 数量(如加 `models:myproviderAction`)

### 例子

参考 `electron/llm/adapters/zhipu.ts`(智谱 GLM)。

---

## 2. 添加新 IM channel

### 步骤

1. 创建 `electron/channel/<Name>Channel.ts`
2. 实现 `IMChannel` interface:
   ```ts
   export interface IMChannel {
     name: string
     connect(config: IMConfig): Promise<void>
     disconnect(): Promise<void>
     sendMessage(target: string, content: IMMessageContent): Promise<void>
     onMessage(handler: (msg: IMIncomingMessage) => void): void
   }
   ```
3. 在 `electron/channel/index.ts` 导出
4. 在 `electron/channel/ChannelRouter.ts` 注册路由
5. `IMConfigStore` 加 channel type 配置项
6. UI 加设置表单:`src/views/ImAccounts.vue`
7. 测试

### 例子

参考 `electron/channel/FeishuChannel.ts`(飞书)。

---

## 3. 添加新权限规则类型

### 步骤

1. 在 `electron/permissions/PermissionTypes.ts` 加规则类型:
   ```ts
   type RuleType = 'path' | 'api' | 'network' | 'myrule'
   interface MyRule { type: 'myrule'; pattern: string; action: 'allow' | 'deny' | 'ask' }
   ```
2. 在 `electron/permissions/PermissionManager.ts` 加检查逻辑:
   ```ts
   case 'myrule':
     return this.checkMyRule(req, rule)
   ```
3. UI 加规则编辑表单:`src/views/Permissions.vue`
4. 测试

---

## 4. 添加新视图

### 步骤

1. 创建 `src/views/MyView.vue`(用 Element Plus + Vue 3 setup)
2. 在 `src/router/index.ts` 注册路由
3. 在 `src/components/layout/SideNav.vue` 加导航项
4. 如需持久化状态 → 加 Pinia store `src/stores/my.ts`
5. 如需主进程支持 → 加 IPC handler + types + 测试
6. i18n: `src/locales/zh-CN.ts` 加 key

### 例子

参考 `src/views/Chat.vue` / `src/views/Tasks.vue`。

---

## 5. 添加新 IPC handler

### 步骤

1. 在 `electron/core/IpcServer.ts` `registerHandlers()` 内:
   ```ts
   ipcMain.handle('mymodule:myAction', async (_, arg) => {
     // 业务逻辑
     return result
   })
   ```
2. 类型: `electron/types/ipc.d.ts`
   ```ts
   export interface IpcHandlers {
     'mymodule:myAction': (arg: MyArg) => Promise<MyResult>
   }
   ```
3. preload 暴露:
   ```ts
   contextBridge.exposeInMainWorld('electronAPI', {
     mymodule: { myAction: (arg) => ipcRenderer.invoke('mymodule:myAction', arg) }
   })
   ```
4. frontend 类型:`src/types/api.d.ts`
   ```ts
   mymodule?: { myAction: (arg: MyArg) => Promise<MyResult> }
   ```
5. 测试:`tests/unit/IpcServer.test.ts` 或对应模块测试

### 命名约定

- `<domain>:<verb>` 或 `<domain>:<entity>:<verb>`
- 例:`chat:message:send` / `models:list` / `autoUpdater:check`
- 不用驼峰,用冒号分隔

---

## 6. 添加新技能 (Skill)

### 文件结构

```
skills/
  my-skill/
    skill.md          # frontmatter + 描述 + prompt
    icon.png          # 可选
    README.md         # 可选
```

### skill.md 示例

```markdown
---
name: my-skill
version: 1.0.0
description: |
  简短描述这个技能干什么
author: <your-name>
license: MIT
trigger:
  - type: keyword
    keywords: [关键词1, 关键词2]
inputs:
  - name: url
    type: string
    required: true
    description: 目标 URL
outputs:
  - name: result
    type: object
    description: { ... }
---

# 描述

详细描述技能做什么。

## Prompt 模板

```
请按以下格式处理 {{ url }}:
...
```

## 工具列表

- read_file
- write_file
- shell
```

### 流程

1. 写到 `skills/<name>/skill.md`
2. 通过 UI 导入(技能市场 → 我的技能 → 导入)
3. 或 CLI: `tar czf my-skill.tar.gz skill.md`
4. 测试:跑一遍 `npm run test -- skill`

---

## 7. 测试规范

| 测试类型 | 工具 | 位置 | 频率 |
| --- | --- | --- | --- |
| 单元测试 | vitest | `tests/unit/` | 每次 commit |
| 集成测试 | vitest | `tests/integration/` | 每次 commit |
| E2E 真测 | Playwright | `tests/e2e/` | nightly / 手动 |
| Smoke | node:fs | `scripts/smoke-test.mjs` | 每次 commit |

### 单元测试最小模板

```typescript
import { describe, it, expect, vi } from 'vitest'
import { MyModule } from '../../electron/mymodule/MyModule'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
}))

describe('MyModule', () => {
  it('basic behavior', () => {
    const m = new MyModule()
    expect(m.foo()).toBe('bar')
  })
})
```

---

## 8. 提 PR 流程

1. Fork 仓库
2. 新建分支 `feat/your-feature-name`
3. 改代码 + 加测试
4. `npm run lint && npx tsc --noEmit && npx vue-tsc --noEmit && npx vitest run && npm run smoke`
5. 全过 → 提 PR,标题 `feat(scope): summary`
6. CI 跑 4 件套 + smoke
7. Reviewer approve → merge

---

## 下一步

- 看 [IPC 协议](ipc.md) 决定要加哪些 handler
- 看 [架构总览](overview.md) 了解模块边界
- 看 [Phase 3 retro](../superpowers/retros/2026-07-22-phase3-product-quality/retro.md) 看最近的设计决策