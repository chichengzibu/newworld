# New World 架构总览

> 适合想理解 New World 内部如何组织的开发者 / 集成方。

## 技术栈

| 层 | 技术 | 版本 |
| --- | --- | --- |
| 桌面运行时 | Electron | 45.6.0 |
| 主进程 | Node.js + TypeScript | 18+ / 5.9.3 |
| 渲染端 | Vue | 3.5.47 |
| 状态管理 | Pinia | 2.3.1 |
| 路由 | vue-router | 4.6.4 |
| 构建工具 | Vite | 6.4 |
| 打包 | electron-builder | 26.18.1 |
| UI 库 | Element Plus | 2.13.7 |
| 国际化 | vue-i18n | 11.4.25 |
| 测试 | vitest + Playwright | 5.1.2 / 1.65.2 |
| 日志 | electron-log | 5.4.3 |
| 自动更新 | electron-updater | 6.8.9 |
| 安全 | Electron `safeStorage` | OS native |

---

## 分层架构

```
┌─────────────────────────────────────────────────────────────┐
│                  Electron Main Process                       │
│                                                              │
│  ┌────────────┐ ┌────────────┐ ┌────────────┐ ┌────────────┐│
│  │ ChatMgr    │ │ TaskExec.  │ │ SelfLearner│ │ Hermes    ││
│  │ (LLM 流式) │ │ (任务执行) │ │ (技能学习) │ │ (记忆)    ││
│  └────────────┘ └────────────┘ └────────────┘ └────────────┘│
│                                                              │
│  ┌────────────┐ ┌────────────┐ ┌────────────┐ ┌────────────┐│
│  │ LlmConfig. │ │ ModelMgr   │ │ Permission │ │ IpcServer  ││
│  │ (API Key)  │ │ (模型配置) │ │ (权限规则) │ │ (256 calls)│
│  └────────────┘ └────────────┘ └────────────┘ └────────────┘│
│                                                              │
│  ┌─────────────────────────────────────────────────────────┐│
│  │ Sandbox 子系统                                          ││
│  │  ┌─────────┐ ┌──────────┐ ┌─────────┐ ┌──────────┐     ││
│  │  │D2-Prime │ │WebContainer│ │ Jupyter │ │ L1(bwrap)│    ││
│  │  └─────────┘ └──────────┘ └─────────┘ └──────────┘     ││
│  └─────────────────────────────────────────────────────────┘│
│                                                              │
│  ┌─────────────────────────────────────────────────────────┐│
│  │ Channel 子系统 (IM)                                     ││
│  │  ┌─────────┐ ┌──────────┐ ┌─────────┐ ┌──────────┐     ││
│  │  │ Feishu  │ │ DingTalk │ │WechatW. │ │ Lark+8   ││
│  │  └─────────┘ └──────────┘ └─────────┘ └──────────┘     ││
│  └─────────────────────────────────────────────────────────┘│
│                                                              │
│  ┌─────────────────────────────────────────────────────────┐│
│  │ Core 子系统                                             ││
│  │  Window · Tray · MiniWindow · AutoUpdater · LogManager  ││
│  └─────────────────────────────────────────────────────────┘│
└──────────────────────────┬───────────────────────────────────┘
                           │ IPC (256 handlers + 多个 events)
                           ▼
┌─────────────────────────────────────────────────────────────┐
│                    Renderer (Vue + Pinia)                     │
│                                                              │
│  ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐    │
│  │ Chat   │ │ Tasks  │ │Models  │ │Schedule│ │ Skills │    │
│  │ View   │ │ View   │ │ View   │ │ View   │ │ View   │    │
│  └────────┘ └────────┘ └────────┘ └────────┘ └────────┘    │
│                                                              │
│  ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐    │
│  │Settings│ │Plugins │ │ Demos  │ │Help    │ │Dashboard│  │
│  │ View   │ │ View   │ │(D1-D5) │ │ View   │ │ View   │    │
│  └────────┘ └────────┘ └────────┘ └────────┘ └────────┘    │
│                                                              │
│  Pinia Stores: chat · models · permissions · schedule ·     │
│               skill · executionMode · gateway · hermesMemory│
└─────────────────────────────────────────────────────────────┘
```

---

## 模块清单

### 主进程模块 (`electron/`)

| 子目录 | 模块 | 职责 |
| --- | --- | --- |
| `core/` | IpcServer | 261 个 IPC handle 调用点(260 静态业务 handler + 1 通用动态桥) |
| | WindowManager | 主窗口 / Mini 窗口管理 |
| | TrayManager | 系统托盘 |
| | AutoUpdater | electron-updater 集成 |
| | LogManager | 日志 |
| `chat/` | ChatManager | 对话管理 + LLM 流式推送 |
| `llm/` | LlmClient / 3 adapter | LLM provider 接入(OpenAI/Anthropic/智谱) |
| | LlmConfigStore | API Key 加密存储 |
| `models/` | ModelManager / ModelConfig | 模型 CRUD |
| `task/` | TaskExecutor / TaskLog | 任务执行 + 日志 |
| `schedule/` | (含在 task/) | Cron 调度 |
| `skill/` | SkillManager / SkillLoader | 技能管理 |
| `plugin/` | PluginHost / PluginManager / PluginInstaller | 插件 SDK：清单 fail-closed 校验 + 双契约交叉校验 + 生命周期 + 失败隔离 + 工具同步进 agent + zip 包安装(safeArchive 共用加固) |
| `learning/` | SelfLearner | 自动学习生成技能 |
| `hermes/` | HermesMemory / HermesAdapter | 长期记忆 |
| `permissions/` | PermissionManager | 权限规则 |
| `sandbox/` | SandboxBuilder / D2Prime / WC / Jupyter / L1 | 沙箱 |
| `channel/` | 11 个 IM 通道(4 个免公网真入站) | IM |
| `agent/` | AgentBrain / ExecutionEngine / ToolRegistry | Agent 核心;含 Office 成品渲染与用户模板目录(fail-closed) |
| `openclaw/` | OpenClawGateway / Server | 任务执行网关 + HTTP 产品 |
| `insight/` | AgentRunMetrics / CostTracker / RunBreakdown | 可观测性与每次 Agent 运行的有界脱敏账本 |
| `runtime/` | Actor / Bridge / Scheduler / Skill | runtime 子层 |

### 渲染端模块 (`src/`)

| 子目录 | 用途 |
| --- | --- |
| `views/` | 19 个顶层页面(Chat / Tasks / Schedule / Skills / Settings 等) |
| `components/` | 11 个复用组件 |
| `stores/` | 12 个 Pinia store |
| `router/` | vue-router 配置 |
| `locales/` | i18n zh-CN + en-US |
| `types/` | TypeScript 类型 |
| `utils/` | 工具函数 |
| `styles/` | 全局样式 + 主题 tokens |

---

## 关键数据流

### 1. 用户发消息 → 流式响应

```
Chat.vue (用户输入)
  → chat store sendMessage()
    → window.electronAPI.chat.message.send(convId, content, provider, model)
      → IPC: chat:message:send
        → ChatManager.sendMessage()
          → LlmClient.streamChat() (SSE)
            ↓ 逐 token chunk
            → ChatManager.broadcastStreamChunk()
              → webContents.send('chat:onStreamChunk', { convId, msgId, chunk })
                → preload onStreamChunk callback
                  → chat store appendStreamChunk()
                    → Chat.vue 流式更新
```

### 2. 自动化任务执行

```
Tasks.vue (新建任务 + 指令)
  → chat store confirmExecuteTask(plan)
    → electronAPI.task.execute(plan)
      → IPC: task:execute
        → TaskExecutor.execute(plan)
          → 解析 plan → 跑每步 (读文件 / 写 / shell / URL)
            → AbortController 控制取消
            → 每步 broadcast 状态
              → chat store updateCurrentTaskResult()
                → TaskExecutionPanel.vue 显示
```

### 3. 加密 API Key 读取

```
Settings.vue (用户填 key)
  → models store saveProvider()
    → electronAPI.models.add(provider)
      → IPC: models:add
        → LlmConfigStore.persistToDisk()
          → safeStorage.encryptString(JSON.stringify(...))
            → fs.writeFileSync(<userData>/llm-config.json.enc, encryptedBuffer)
```

### 4. IM 消息接收 → 任务路由

```
Telegram 长轮询 / Discord Gateway / Slack Socket Mode / Rocket.Chat 轮询
  → 对应 Channel.onMessage()
    → IMMessageStore.persist()
      → IMPermissionManager.check()
        → IMMessageRouter.route()
          → 匹配规则 → dispatch to agent / skill
            → AgentBrain.run()
              → 通过对应通道回复
```

> 飞书、钉钉、企业微信、微信、QQ、WhatsApp 当前主要走公网回调，桌面端默认只保证出站。

---

## 进程边界

```
┌───────────────────────────┐         ┌──────────────────────────┐
│   Main Process (Node)     │         │   Renderer (Chromium)    │
│                           │         │                          │
│  · fs / shell / 网络       │         │  · Vue UI                │
│  · sandbox / docker       │  IPC    │  · Pinia store           │
│  · LLM API 直接发请求      │ ◀────▶  │  · 不能直接访问 fs       │
│  · safeStorage            │         │  · 不能直接发 HTTP       │
│  · 系统托盘 / 全局快捷键   │         │  · 不能直接起 docker     │
└───────────────────────────┘         └──────────────────────────┘
```

**安全模型**:
- Renderer 不直接访问 OS,通过 preload 暴露的 `electronAPI` 受限调用
- `contextIsolation: true` + `nodeIntegration: false`
- 所有 IPC 都要经过 `IpcServer` 注册的白名单 handler
- 权限管理器检查每个高风险操作

---

## 性能要点

实测 baseline 见 [docs/perf/baseline.md](../perf/baseline.md):

- main.js bundle: 1,610 KB
- preload.js: 30 KB
- IPC handle 调用点: 257 个(构建产物实测；256 静态业务 handler + 1 通用动态桥)
- IPC invoke: 257 个(preload 实测)
- renderer JS: 总计 2,257 KB / 25 个 chunk；最大非 vendor 入口 330 KB，最大 vendor 770 KB

性能优化方向(Phase 6 GA):
- Element Plus 仍是最大 vendor；评估按页裁剪和 base CSS，不破坏首屏 `Ctrl+K`
- 保持路由级 code splitting 和英文 AST 按需加载
- 继续拆分 Chat / Settings / preload 等大型域模块

---

## 测试金字塔

```
        ┌────────┐
        │  E2E   │  217 项 Playwright Electron(196 passed / 21 skipped / 0 failed)
        ├────────┤
        │ Integ. │  覆盖 chat / channel / MCP / 记忆 / 技能 / 安全联动
        ├────────┤
        │ Unit   │  282 个测试文件通过，2 个跳过 / 2795 通过 / 23 skipped
        ├────────┤
        │ Smoke  │  31 项,含构建产物、更新清单与运行时资源校验
        └────────┘
```

当前源码与当前 `release/win-unpacked` 桌面包的完整 Electron E2E 单 worker 结果为 217 项中 196 passed、21 skipped、0 failed，耗时 12.0 分钟。启动器会先验证并预热本机 `qwen3.5:9b`，保留一小时；当前未签名候选安装包 `1354...D5DF` 已通过包内真实 HTTPS 签名投递、Smoke 31/31、60 项固定任务基准、61.232 秒 soak smoke 和 8 小时长稳（480 次采样，0 错误，`eligibleForEightHourGate=true`），以及按自身哈希重绑的 A/B 生命周期、连续三轮升降级、自动回滚、默认目录迁移、官方 v4.3.0 覆盖和跨 schema 演练。宿主 Git for Windows + AppContainer `/dev/null` 兼容失败已从产品主链路移出：本地 Git 走随包受限运行时，支持 fast-forward、干净工作树上的无冲突双父合并、手工冲突解决（merge --continue/--abort）与 remote rename/show 管理，HTTPS clone/fetch/pull/push 与 remote prune 走主进程受限执行器，PAT 只在请求边界注入；force push、submodule、LFS 和最新包内全量 Git E2E 仍未完成。

---

## 后续阅读

- [IPC 协议](ipc.md) — handler 口径、契约守卫与高频命名空间
- [扩展开发](extension.md) — 如何加 provider / channel / view
- [Phase 3 retro](../superpowers/retros/2026-07-22-phase3-product-quality/retro.md) — 整体演进历史
