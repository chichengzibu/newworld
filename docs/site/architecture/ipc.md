# New World IPC 协议

> 主进程 ↔ 渲染端 IPC 口径、契约守卫和高频 namespace 说明。
> 实测来源：`npm run smoke` 对 `dist-electron/main.js` 的 `ipcMain.handle` 调用点计数。
> 当前构建有 257 个 handle 调用点：256 个静态业务 handler，加 1 个 `IpcServer.register(channel, handler)` 通用动态桥。

## 总览

| 指标 | 当前值 | 含义 |
| --- | ---: | --- |
| 构建产物 handle 调用点 | 256 | `npm run smoke` 对 `dist-electron/main.js` 的文本计数 |
| 静态业务 handler | 255 | AST 可解析到具体 channel 的业务注册 |
| 通用动态桥 | 1 | `IpcServer.register(channel, handler)` 内部注册入口 |
| preload invoke 调用点 | 256 | `ipcRenderer.invoke` 的静态调用点 |

`tests/unit/ipc-contract-guard.test.ts` 使用 TypeScript AST 扫描全仓静态通道，并检查：

1. 静态 handler 和 preload invoke 都能解析到具体 channel。
2. 同一 channel 没有重复 handler 注册。
3. 每个 preload invoke 都有对应 handler。
4. 每个静态业务 handler 都必须有可审计的 preload 消费者。

原 `runtime:ipc-bridge` 没有任何渲染端消费者，且会把未校验的 `type` 直接拼接到 EventBus 通道名；该通道已删除，不再保留 handler-only allowlist。数字随能力增长变化，以 smoke 的构建产物和契约守卫为准。

---

## Window / Dialog (11)

| Handler | 描述 |
| --- | --- |
| `dialog:openFile` | 弹出文件选择对话框 |
| `window:minimize` | 最小化主窗口 |
| `window:maximize` | 最大化主窗口 |
| `window:close` | 关闭主窗口 |
| `window:isMaximized` | 查询最大化状态 |
| `window:setAlwaysOnTop` | 设置窗口置顶 |
| `window:isAlwaysOnTop` | 查询置顶状态 |
| `window:setEdgeHide` | 边缘隐藏 |
| `window:isEdgeHide` | 查询边缘隐藏 |
| `window:showMini` | 显示 mini 窗口 |
| `window:hideToTray` | 隐藏到托盘 |

---

## Gateway (8)

| Handler | 描述 |
| --- | --- |
| `gateway:start` | 启动 OpenClaw gateway |
| `gateway:stop` | 停止 |
| `gateway:restart` | 重启 |
| `gateway:status` | 查询状态 |
| `gateway:logs` | 拉日志 |
| `gateway:config:get` | 读配置 |
| `gateway:config:set` | 写配置 |

---

## IM Webhook (6)

| Handler | 描述 |
| --- | --- |
| `channel-webhook:get` | 读取脱敏回调配置与运行状态 |
| `channel-webhook:save-settings` | 保存监听、路径和原生 TLS 配置并热重载 |
| `channel-webhook:set-channel` | 启停某个 IM 通道的签名回调 |
| `channel-webhook:rotate-key` | 生成一次性签名密钥并设置旧密钥宽限 |
| `channel-webhook:revoke-key` | 立即撤销签名密钥 |
| `channel-webhook:status` | 查询回调接收、拒绝和协议状态 |

证书和私钥路径只进入加密配置，渲染端视图仅返回 `tlsEnabled` 和
`tlsConfigured`；运行状态返回实际 `http` / `https` 协议。

---

## Hermes 记忆 (2)

| Handler | 描述 |
| --- | --- |
| `hermes:getMemories` | 拉所有记忆 |
| `hermes:saveCoreMemory` | 保存核心记忆 |

---

## Skills (5)

| Handler | 描述 |
| --- | --- |
| `skills:list` | 列出已安装技能 |
| `skills:toggle` | 启用 / 禁用 |
| `skills:reload` | 热加载 |
| `skills:importFile` | 从文件导入 |
| `skills:importUrl` | 从 URL 导入 |

---

## App / Config (4)

| Handler | 描述 |
| --- | --- |
| `app:version` | 版本号 |
| `config:get` | 单 key 读 |
| `config:set` | 单 key 写 |
| `config:getAll` | 全量 |

---

## 连接器 Connectors (20)

日历订阅（inc-38）、邮箱账号（inc-39）、WebDAV 云盘（inc-45）、GitHub（inc-49）。
每个连接器四个通道；get 回脱敏视图（口令/令牌只回 `hasPassword` / `hasToken` 标志），
set 的凭据字段留空表示保留已存凭据，revoke（inc-63）是用户主动清除凭据的唯一入口，
test 只发一次最小拉取验证连通，凭据均存加密 ConfigStore、不落日志。
邮箱另有 inc-66 / inc-67 查看通道（只读）：list / read / search 复用 EmailConnector
的 list_inbox / read_message / search_messages 纪律（BODY.PEEK 不置已读，搜索走
IMAP UID SEARCH 且至少一个条件，未配置显式失败「邮件未接入」）；read 的
html 字段是原始 HTML 正文，渲染端必须经 EMAIL_SANITIZE_CONFIG 消毒后才可 v-html。
inc-68 另有 download 通道（本域唯一写侧）：先取附件字节再失败关闭，用户经保存
对话框显式选路径（取消即结束），'wx' 落盘永不覆盖既有文件；附件字节仅在主进程
内流转，IPC 只回 { canceled, filePath, filename, size } 元数据。

| Handler | 描述 |
| --- | --- |
| `connector:calendar:get` | 读取订阅源（脱敏） |
| `connector:calendar:set` | 保存订阅源与口令 |
| `connector:calendar:test` | 测试单个订阅源连通 |
| `connector:calendar:revoke` | 清空全部订阅源与口令 |
| `connector:email:get` | 读取邮箱账号（脱敏） |
| `connector:email:set` | 保存邮箱账号与授权码 |
| `connector:email:test` | 测试 IMAP 连通 |
| `connector:email:revoke` | 清除邮箱账号与授权码 |
| `connector:email:list` | 收件箱列举（inc-66 只读；缺省 20 封、最多 50 封） |
| `connector:email:read` | 单封读取（inc-66 只读；html 渲染前必须消毒） |
| `connector:email:search` | 邮件搜索（inc-67 只读；IMAP UID SEARCH，至少一个条件） |
| `connector:email:download` | 查看器附件下载（inc-68；保存对话框 + 'wx' 不覆盖既有文件） |
| `connector:webdav:get` | 读取云盘账号（脱敏） |
| `connector:webdav:set` | 保存云盘账号与口令 |
| `connector:webdav:test` | 测试 WebDAV 连通 |
| `connector:webdav:revoke` | 清除云盘账号与口令 |
| `connector:github:get` | 读取 GitHub 账号（脱敏） |
| `connector:github:set` | 保存 GitHub 令牌 |
| `connector:github:test` | 测试 GitHub API 连通 |
| `connector:github:revoke` | 清除 GitHub 访问令牌 |

---

## Models (9)

| Handler | 描述 |
| --- | --- |
| `models:list` | 列出 |
| `models:get` | 单查 |
| `models:add` | 新增 |
| `models:update` | 更新 |
| `models:delete` | 删除 |
| `models:toggle` | 启用 / 禁用 |
| `models:test` | 测试连接 |
| `models:syncOllama` | 同步 Ollama 模型列表 |
| `models:fetch` | 从 provider 拉模型 |
| `models:getTemplates` | 模型模板 |

---

## Permissions (11)

| Handler | 描述 |
| --- | --- |
| `permissions:list` | 列权限集 |
| `permissions:get` | 单查 |
| `permissions:active` | 当前激活 |
| `permissions:setActive` | 切换 |
| `permissions:create` | 新建 |
| `permissions:update` | 更新 |
| `permissions:updateRule` | 更新单条规则 |
| `permissions:delete` | 删除 |
| `permissions:duplicate` | 复制 |
| `permissions:check` | 检查操作是否允许 |
| `permissions:reset` | 重置到默认 |

---

## Chat (18)

| Handler | 描述 |
| --- | --- |
| `chat:conversations` | 列所有对话 |
| `chat:conversation:get` | 单查 |
| `chat:conversation:create` | 新建 |
| `chat:conversation:update` | 更新(标题 / metadata) |
| `chat:conversation:delete` | 删除 |
| `chat:conversation:archive` | 归档 |
| `chat:conversation:pin` | 置顶 |
| `chat:conversation:search` | 会话全文检索（相关度排序 + 命中摘要） |
| `chat:message:send` | 发消息 |
| `chat:screenshot:ask` | 对刚捕获的完整截图提问，结果写入会话 |
| `chat:message:stop` | 停止生成 |
| `chat:message:continue` | 继续生成 |
| `chat:checkpoint:list` / `chat:checkpoint:abandon` | 列出或放弃可恢复运行 |
| `chat:lastModel:get` | 最近使用的模型 |
| `chat:settings:get` / `chat:settings:update` | Chat 设置 |
| `chat:task:confirm` | 确认或拒绝待执行任务计划 |

### Chat 事件 (push 主进程 → 渲染端)

| Event | 描述 |
| --- | --- |
| `chat:onStreamChunk` | 流式 token 增量 |
| `chat:onMessage` | 整条消息(降级兼容) |
| `chat:onConversationUpdate` | 对话元数据变更 |
| `chat:screenshot:captured` | 全局快捷键捕获完整截图，交给聊天输入区 |

---

## Tasks (13)

| Handler | 描述 |
| --- | --- |
| `task:execute` | 启动任务 |
| `task:cancel` | 取消 |
| `task:executeTool` | 单工具执行 |
| `task:toolsGet` | 列出可用工具 |
| `task:gatewayCheck` | 检查 gateway |
| `task:trace` | 记录 trace |
| `task:confirm-preview` | 用户确认执行计划 |
| `task:log:get` | 拉单任务日志 |
| `task:log:query` | 多条件查询 |
| `task:log:delete` | 删除单条 |
| `task:log:deleteBatch` | 批量删 |
| `task:log:export` | 导出 |
| `task:log:stats` | 统计 |
| `task:log:retry` | 重试失败任务 |
| `task:log:cancel` | 取消正在跑的任务 |

---

## Execution Mode (4)

| Handler | 描述 |
| --- | --- |
| `execution:mode:get` | 读取当前模式 |
| `execution:mode:set` | 切换 |
| `execution:mode:check` | 检查某操作是否允许 |
| `execution:mode:cancel` | 取消当前正在跑的执行 |

---

## Files (5)

| Handler | 描述 |
| --- | --- |
| `file:parse` | 解析文件 |
| `file:parseBatch` | 批量解析 |
| `file:readClipboardImage` | 读剪贴板图片 |
| `file:getInfo` | 文件元数据 |
| `file:getAllowedExtensions` | 允许的扩展名 |

---

## Conversation Export (1)

| Handler | 描述 |
| --- | --- |
| `conversation:export` | 导出 md / pdf / word |

---

## OpenClaw (5)

| Handler | 描述 |
| --- | --- |
| `openclaw:execute` | 执行操作 |
| `openclaw:batch-execute` | 批量 |
| `openclaw:check-permission` | 检查权限 |
| `openclaw:get-audit-logs` | 审计日志 |
| `openclaw:health-check` | 健康检查 |

---

## MCP (6)

| Handler | 描述 |
| --- | --- |
| `mcp:list` | 列出 MCP server |
| `mcp:add` | 新增 |
| `mcp:update` | 更新 |
| `mcp:remove` | 删除 |
| `mcp:toggle` | 启用 / 禁用 |
| `mcp:test` | 测试连接 |

---

## AutoUpdater (4)

| Handler | 描述 |
| --- | --- |
| `autoUpdater:check` | 检查更新 |
| `autoUpdater:download` | 下载 |
| `autoUpdater:install` | 安装并重启 |
| `autoUpdater:getVersion` | 当前版本 |

---

## 性能要点

- IPC 调用每次 ~0.5ms(本地)
- 257 个 handle 调用点不等于 257 个网络 round-trip
- `chat:onStreamChunk` 高频(每 token),其他 handler 偶尔触发

---

## 新增 handler 流程

1. 在对应 IPC 域模块注册 handler，并由 `IpcServer.registerHandlers()` 装配
2. 在 `electron/types/ipc.d.ts` 加类型
3. preload 暴露 `electronAPI.xxx.methodName()`
4. src/types/api.d.ts 加 frontend 类型
5. 运行 IPC 契约守卫，确认真实消费方、无重复和通道解析

详见 [扩展开发](extension.md)。
