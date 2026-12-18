# MCP server 暴露调研:从「MCP 客户端」到「被调用的 MCP server」(inc-416)

日期:2026-12-18 · 对应审计:`docs/release/competitive-gap-audit-2026-12-17.md` §3 G3③ / §4 路线图 #3
状态:v1(只读三工具 + 默认关闭 + 令牌鉴权)已落地;写/执行面暴露、OAuth、per-client 授权为后续工作

## 1. 问题定义

审计 G3③ 原文:「以 filesystem-server.mjs 同模式暴露核心工具为 MCP server
(默认关闭 + 令牌鉴权,参照 OpenClaw gateway 的 operation 白名单纪律)」。

G3 三件套顺序 hooks(inc-413)→ 公开技能层(inc-415)→ MCP server 暴露(本批)。
前三件 NW 都是「规范采纳者」:McpManager 让 NW 作为 **client** 连外部 MCP server;
本批补反方向 —— NW 作为 **server** 被其他 agent(Claude Code / Codex CLI / 任意 MCP
client)调用。这是「从应用到平台」的最后一公里:平台性 = 能被生态调用。

## 2. 取证:既有基础设施盘点(2026-12-18 实测)

| 能力 | 位置 | 状态 |
| --- | --- | --- |
| stdio MCP server 模式 | `electron/mcp/bin/filesystem-server.mjs`(MCP 2025-06-18,newline-delimited JSON-RPC,argv 路径白名单) | ✅ 模式参照 |
| 拷贝进包 | `vite.config.mts` copyMcpBinPlugin 整目录拷 `electron/mcp/bin/*.mjs` | ✅ 新桥自动进包(实测 dist 内有) |
| 本地 HTTP 网关 | `OpenClawServer`(18789,token 中间件,CORS 默认拒绝跨域,`/health` 免鉴权、`/execute` 鉴权) | ✅ 复用 |
| 操作白名单 + 权限 + 审计 | `OPENCLAW_OPERATION_PERMISSIONS`(19 操作)+ PermissionManager + 审计日志 | ✅ 复用 |
| 令牌体系 | `userData/openclaw-token.json`(256-bit hex,safeStorage 可选)+ `gateway:auth-token` IPC | ✅ 复用 |
| 设置页挂载点 | MCP 页签(SETTINGS_TAB_KEYS 14 之一) | ✅ 复用,不新增 tab key |
| NW 作为 server | 无 | ❌ 本批补 |

**关键发现**:OpenClaw 网关**开机自启**(safe mode 才跳过)—— 所以「默认关闭」
不能指望网关自身,必须是 MCP 暴露层独立的开关 + 桥侧执行点校验(见 §4 决策 3)。

## 3. 竞品参照

- **Claude Code**:`claude mcp serve` 把自身工具以 MCP server 暴露;MCP 已成 agent 互操作标准。
- **Codex / 其他 agent CLI**:均以 MCP client 配置消费外部 server(stdio 或 HTTP)。
- **WorkBuddy**:连接器生态以平台内集成见长,跨 agent 暴露非其卖点。
- 共同纪律:**server 暴露面 = 白名单 + 鉴权 + 默认关闭**;没有一家把全工具面裸暴露。

## 4. 设计决策(本切片)

1. **stdio 桥 + HTTP 网关转发**:桥(`nw-mcp-server.mjs`)只讲 MCP 协议、只转发,
   自身不持有任何权限;权限校验/审计全在 OpenClaw 网关既有链路 —— 不另开权限面。
2. **v1 只读三工具白名单**:read_file / list_directory / file_exists。写与执行类
   (run_command 等)不进暴露面;未知工具名不穿透到网关(审计纪律:未知键永不落到执行器)。
3. **默认关闭 = 开关 + 执行点双门**:开关真源 ConfigStore `mcpExposure`(默认关);
   桥每次 tools/call 先 GET `/health` 读 `mcpExposureEnabled`(OpenClawServer 新增
   附加字段,fail-closed:读取异常按关处理),未启用一律拒绝。**门在执行点,不在 UI** ——
   UI 开关只是披露与授权入口,真正的拒绝发生在桥侧。
4. **令牌复用网关体系**:Bearer NW_MCP_TOKEN(env 注入,64 位 hex 校验);
   缺/坏令牌直接拒绝,不匿名调用。不发明第二套凭据。
5. **零新监听器**:不新增端口 —— 复用 OpenClawServer 的 18789 与中间件;
   IPC 只加一个 2 通道开关域(mcpExposure),契约计数同步登记。
6. **面板挂现有 MCP 页签**:SETTINGS_TAB_KEYS 14 不动;面板给开关 + 端口 + 令牌 +
   接入片段 + 信任披露,脚本缺失时如实警告(vite copy 完整性)。

## 5. 安全边界(诚实残余)

- 桥是转发器:权限与审计全在网关侧;桥侧白名单是**第二道**门,不是唯一门。
- 令牌文件与 env 令牌对本机同用户进程可见(与既有网关同一信任模型);
  面板与文档如实披露「令牌等同本机只读文件面的控制凭据」。
- v1 不暴露写/执行面;将来扩面时必须逐操作过 OPENCLAW_OPERATION_PERMISSIONS + UI 白名单勾选。
- MCP 协议版本钉 2025-06-18(newline-delimited stdio);SSE/streamable HTTP 传输、OAuth、
  per-client 授权、审计面板联动均未做。
- 开关是单机 ConfigStore,无 per-client 细粒度授权;多客户端共用同一令牌。

## 6. 接线面

- `electron/mcp/bin/nw-mcp-server.mjs`(新):stdio MCP server,initialize/ping/tools/list/tools/call;
  白名单、令牌校验、/health 开关门、/execute 转发;日志只走 stderr。
- `electron/openclaw/OpenClawServer.ts`:`/health` data 附加 `mcpExposureEnabled`(fail-closed 读取)。
- `electron/ipc/mcpExposure.ts`(新):status / setEnabled(fail-closed 校验);status 另回
  桥脚本三段探测路径与网关端口。
- `electron/ipc/channelRegistry.ts`:`mcpExposureChannels` 域(2 通道)+ schema 键集断言。
- `electron/core/IpcServer.ts`:注册新域。
- `electron/preload/channels.ts` + `api/mcpExposure.ts` + `preload.ts`:命名空间 40→41。
- `src/types/electron-api.d.ts`:mcpExposure 命名空间镜像。
- `src/components/settings/NwMcpServerPanel.vue`(新)+ `Settings.vue` MCP 页签挂载。
- `tests/e2e/settings-mcp-exposure.spec.ts`(新):MX1-MX3。
- 契约计数:channelRegistry 40→41 域;preload 命名空间 40→41;registry wires 321→323;
  攻击面目录无新增命令执行面(桥不执行命令),catalog 守卫不动。

## 7. 测试证据

- 新增 `tests/unit/nw-mcp-server.test.ts` 9 例:真 spawn 桥 + 假网关(同形信封):
  initialize/tools/list 形状、开关开+令牌 → Bearer 送达网关、开关关 → 拒绝且不打
  /execute、缺令牌拒绝、未知工具不穿透、path 控制字符拒绝、网关不可达 isError 不 hang、ping。
- 守卫同步后全绿:ipc-channel-registry(41 域)/ preload-split(41)/ preload-call-site-guard(41)/
  ipc-event-channel-guard(323)/ attack-surface-catalog-guard。
- e2e `settings-mcp-exposure` MX1-MX3(默认关闭披露/开启出片段/关闭恢复/无 console error)+
  verification-pages 回归 8/8(设置页与 MCP 页签可达)。
- 视觉取证 `.tmp-build-logs/inc416-mcp-panel.png`(开启态:端口/令牌/接入片段/信任披露;临时 spec 跑完即删)。
- typecheck(renderer vue-tsc + node tsc 两套)零错;eslint 变更文件零 error
  (Settings.vue 一条 navTabs 未用 warning 为存量,非本批引入,未动)。
- 全量 vitest:见提交信息。

## 8. 教训

- **「默认关闭」必须落在执行点**:UI 开关只是授权入口;若门只存在于 UI,桥一旦被
  误配就全开。桥侧每次调用读 /health 开关(fail-closed)才是真门 —— 与 inc-413
  「hook 坏了不拖死 agent、唯一拦截来自显式 block」同一纪律方向:安全语义要放在
  不可绕过的层。
- **开机自启的网关 ≠ 默认开启的暴露面**:两者必须解耦,否则「默认关闭」是谎报。
