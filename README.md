# New World (NW) - 桌面 AI 自动化助手

基于 Electron + Vue 3 的桌面 AI 自动化助手，能在你的电脑上真实执行任务（读写文件、运行命令、操作浏览器），并把成果落成可交付的文档。

**当前版本：`4.5.0-alpha`（开发者预览）** —— 核心功能可用，接口与数据结构可能调整。

当前竞品对标、可交付边界和 P0/P1 验收结果见
[竞品对标与交付评估](docs/release/competitive-readiness-2026-12-03.md)。

**当前交付状态**：Windows x64 本地优先中文桌面 Agent，可做受控内部 alpha / dogfood，
**尚未达到公开 beta**。当前源码验证口径为 Vitest `282 files passed / 2 skipped`、
`2795 passed / 23 skipped / 0 failed`，完整打包 Electron E2E 为
`217 项 / 196 passed / 21 skipped / 0 failed`（12.0 分钟），
包含候选包内真实 HTTPS 签名投递、跨页面截图问答与失败提示闭环；当前安装包同时通过 A→B
覆盖安装、连续三轮 A→B→A 零数据丢失、真实下载更新崩溃回滚、跨 schema、默认目录迁移和官方 v4.3.0 覆盖升级。
签名、
Microsoft Office 真机矩阵、真实公网 IM 部署/厂商回调和独立安全审查仍是公开 beta 门禁。8 小时长稳已完整通过（28,802.769 秒 / 480 次采样，0 pageerror / 0 console error / 0 renderer crash，`eligibleForEightHourGate=true`，证据 `.tmp-build-logs/soak-8h.json`）。
签名回调中继的原生 TLS 与失败关闭已进入当前候选安装包；HTTPS 投递、明文拒绝和坏证书
拒绝由候选包内真实 Electron E2E 验证，真实公网域名与厂商回调部署仍待验收。
当前未签名候选安装包为 `NewWorld-4.5.0-alpha-Setup.exe`，143,140,491 bytes，SHA-256
`1354c3758221e1cbc575373b7c16d925eafafd046dcd4e7693843504ea3ad5df`。
该包已重新通过 Smoke 31/31、完整 Electron E2E、60 项固定任务基准、61.232 秒 soak smoke 和 8 小时长稳（480 次采样，0 错误）；
Agent 运行指标账本与 `insight:agent-runs` 只读聚合已进入本包。
依赖审计生产面为 0 漏洞，完整树 high/critical 为 0，但仍有 10 个 dev/build-only
moderate；依赖结构在受支持 npm 版本下无 invalid。这些属于公开 beta 前必须处置或
正式接受的依赖治理项，不影响当前内部 alpha 的构建与固定任务回归结论。

## ⚠️ 关于代码签名（请先读这段）

**本项目的安装包目前未做代码签名。**

- Windows 首次运行安装包时，可能弹出 **「Windows 已保护你的电脑」/「未知发布者」** 的 SmartScreen 提示。
  这是**未签名软件的预期行为，不表示文件有问题**。
- 想继续安装：点击提示里的「更多信息」→「仍要运行」。

**如何确认你下载的文件是官方构建、且未被篡改：**

1. 到对应的 Release 页面下载 `SHA256SUMS.txt`
2. 本地计算校验值并比对：

```powershell
# Windows PowerShell
Get-FileHash "New World-4.5.0-alpha-Setup.exe" -Algorithm SHA256
```

```bash
# macOS / Linux
shasum -a 256 "New World-4.5.0-alpha.dmg"
```

3. 两边一致 → 文件完整、未被篡改。
4. 所有产物均由本仓库 GitHub Actions 从源码构建，可在 **Actions** 页面查看对应 tag 的构建记录。

> 代码签名按当前计划暂缓，待 GitHub 社区规模与发布需求达到设定门槛后再推进。当前版本继续使用
> SHA-256 校验和可复现构建作为完整性依据。签名与发布者信誉仍是公开 beta 的信任门槛，
> 但不阻塞内部 alpha 迭代。

> 安装器现在要求临时目录和安装盘各至少有 900 MB 可用空间，并校验完整解包与关键运行时文件。
> 静默安装在空间不足时返回退出码 `2`，不会再把 7z 的部分解包误报为成功安装。

## ✨ 功能特性

### 🎯 核心功能
- **智能对话** - 自然语言交互，流式响应
- **任务执行** - 自动解析用户指令为可执行步骤
- **文件系统操作** - 读写、创建、删除文件，目录操作
- **Shell 命令执行** - 运行系统命令
- **剪贴板管理** - 读取和写入剪贴板
- **URL 打开** - 快速打开网站

### 🧠 Hermes 自我学习
- **行为观察** - 自动记录用户操作模式
- **模式识别** - 识别重复操作模式
- **技能生成** - 自动生成可重用技能
- **语义触发** - 自然语言匹配技能触发条件
- **热加载** - 新增技能无需重启

> **渐进披露的技能机制**（依据 Anthropic Agent Skills 规范）
> - **L1 常驻** — 技能的 `name` + `description` + `when_to_use` 始终可见（约 100 token/技能），
>   它本身就是模型的路由依据（description 写得含糊，技能就不会被触发）
> - **L2 按需** — 模型判断相关时调 `load_skill` 工具加载完整正文
> - **L3 资源** — `references/` `scripts/` `assets/` 按需 Read / Bash（优先跑脚本而非让模型重写逻辑）
> - 技能文件为 `SKILL.md` + frontmatter（`name` / `description` / `when_to_use`），
>   兼容旧的 `skill.md` 中文小节格式

> **学习闭环接的是真实执行，不是聊天文本**（依据业界轨迹级学习共识）
> - **轨迹捕获** — agent tool loop 与任务流每次执行都留下结构化轨迹（每步带成败），
>   不再靠中文正则猜「这次有没有执行」
> - **重复即信号** — 同一条指令重复出现会被**计数**而非丢弃 —— 反复做同一件事
>   恰恰是「值得固化成技能」的强度信号
> - **失败也留** — 失败样本保留并归类（权限 / 超时 / 不存在 / 限流 / 解析 / 上下文超限…），
>   事故可以转成评测用例，而不是消失
> - **提案带证据** — 技能提案会展示「证据链」：观察到几次、成功/失败几次、
>   归纳出的共同步骤、来自哪些执行。**支持度与成功率只是「值得学」的必要条件，
>   不是「这个技能有用」的结论** —— 真正的效用需要「带/不带该技能」的对照结果
> - **效果可查** — 「技能管理」页有「效果统计」面板：调用次数、成功率、判定标签。
>   判定基于绝对成功率，**仅作提示，不会自动禁用任何技能**
> - **边际效用可查** — 同类面板给出「带该技能 vs 同类别不带」的成功率差值。
>   这是比绝对成功率强得多的判据（绝对成功率低可能只是任务难）。
>   它是**观察性对比而非受控实验**，故只作提示，不做自动处置

### 🛠️ 技能管理
- **技能导入** - 从文件或 URL 导入技能
- **技能卡片** - 查看技能详情、启用/禁用
- **自动提案** - 发现新操作模式时自动显示提案

### 🧩 插件 SDK（第三方扩展基座）
- **放目录 / zip 导入扩展** - 第三方把目录放到 `userData/plugins/` 或导入 zip 包（清单 `plugin.json` + 入口模块），启用后工具即进入 Agent，不改源码
- **双契约 fail-closed** - 清单 `contributes.tools` 声明 + 运行时 `registerTool` 实现，宿主交叉校验，未声明/未实现整插件拒绝
- **走同一权限门** - 插件工具统一命名空间隔离（`plugin__<id>__<tool>`）并强制经 ToolGate 确认；内置优先，不可覆盖
- **进程沙箱 v1（如实）** - 启用插件在专属子进程执行：进程边界 + 消息/超时/并发上限 + Windows Job Object 内存/进程限额 + 崩溃隔离（崩溃即置 error，不自动复活）；仍靠显式启用 + 清单校验 + 交叉校验 + 默认权限门控险，不宣传「强隔离」（AppContainer 文件/网络边界不在 v1 范围）
- **管理面板已落地** - 设置页「插件」页签：列表与四态标签、一键启用停用、zip 包导入、重新扫描目录，信任模型如实呈现；插件市场仍在路上；SDK 与开发者文档见 [扩展开发 · 插件 SDK](docs/site/architecture/extension.md)

### 🪝 生命周期 Hooks（用户级扩展点）

- **工具环前后拦截** - PreToolUse 在权限门放行后、工具执行前运行用户命令，退出码 2 或 `{"decision":"block"}` 即拦截并把原因回喂模型；PostToolUse 只观察不拦截；语义对齐 Claude Code hooks，命令经 stdin 收 JSON 载荷（工具名/参数/运行上下文）
- **设置页管理 + 试运行** - 设置页「插件」页签：规则列表、总开关一键停用、逐条启用、试运行（合成载荷先核对再依赖）；信任模型如实呈现——命令以用户权限在本机执行、无沙箱，请只配置可信命令
- **全链路审计** - 每次实际运行（含被拦截）落 `userData/audit/hooks.audit.jsonl`；规则文件 `userData/hooks.json` 版本化、损坏保全、写入失败关闭；输入输出全有界截断、超时杀进程树
### ⚙️ 系统配置
- **模型管理** - 支持 OpenAI / Anthropic / DeepSeek / 智谱 GLM / Ollama 本地模型，自定义 baseUrl
- **IM 账号** - 11 个通道接入，其中 **4 个免公网真入站**（见下方「IM 通道连接状态」）
- **执行安全** - Codex 式双闸门：沙箱档位（只读 / 工作区可写 / 完全访问）+ 自动审查；**工作目录** 在此配置（可选文件夹；不选则默认落在内置项目目录）
- **权限管理** - 安全模式/标准模式/开放模式/自定义
- **MCP 配置** - 管理 Model Context Protocol 服务器
- **记忆管理** - Hermes 记忆系统
  - **LLM 提炼** — 用模型判断「这段对话有没有值得长期记住的信息」，
    产出 0~2 条结构化记忆（偏好/事实/做法/纠正），而不是靠关键词正则存原文
  - **经验快照** — 记忆会自动压缩重写成紧凑快照（去重 + 按重要性排序），
    并真正读回 prompt；旧实现只写不读，对模型完全无效
  - **层级晋升** — 对话记忆 → 经验记忆 → 核心候选，按重要性与重复提及自动流转
  - **真向量召回**（可选后端） — 「设置 → 记忆 → 嵌入后端」可切换本地 Ollama / OpenAI / 智谱。
    默认是**伪向量**（SHA-256）：相似文本的相似度是随机的，检索等于随机取 N 条 ——
    界面会如实标注这一点。启用真向量后界面会做**语义自检**
- **快捷键** - 全局快捷键配置
- **执行模式** - 纯对话 / 执行 两档（对齐 Codex：沙箱定边界、审批定交互）

### 🔐 执行安全（四道防线）

本应用能在你的电脑上真实执行命令，因此边界比功能更重要：

| 防线 | 机制 |
|---|---|
| **路径边界** | **统一工作区**：所有路径型工具（Read/Edit/Write/Bash/Glob/Grep）与命令 cwd、**命令参数** 共用同一份边界 —— 应用内置工作区 + 默认项目目录（未选文件夹时的落点）+ 你在「设置 → 执行安全 → 工作目录」选的文件夹。命令参数按语义分三类：只读命令越界放行、文件写入命令越界直接拒、解释器（node/python/bash）越界**升级为需你确认**。realpath 校验防 symlink 逃逸；`.ssh`/`.env` 等敏感路径无条件拒绝 |
| **网络出口** | `curl`/`wget`/`ssh` 等联网命令的目标域名过白名单；白名单外**升级为需你确认**，不是直接拒 |
| **Windows OS 隔离** | 命令与 MCP stdio 进入独立 AppContainer：仅授予工作区 ACL，默认无网络能力，确认后的单次运行才临时开网；每个 MCP server 使用独立 SID，不能读取其他 server 的工作区。profile 带实例 owner 标记，启动时清理已退出实例的残留并保留并发存活实例 |
| **资源限额** | Windows 命令与 MCP stdio 默认进入 Job Object（聚合内存、活动进程、关闭句柄终止整树）；应用层并发闸和进程树采样补充可读超限原因，helper 缺失时拒绝执行 |
| **审批闸门** | 三档沙箱 + 自动审查子代理；删库/格式化/提权/外传数据属硬禁区，**永不自动放行** |

**诚实的边界说明**：Windows AppContainer 已提供工作区文件 ACL 与默认断网，但它不是 MXC 级完整容器，也没有独立 OS 用户或多租户命名空间；正常卸载会调用 helper 撤销记录的 ACL 并删除 profile，异常退出的残留由下次启动按 PID + 进程启动时间清理。安装包内真实升级/卸载并发顺序、Git for Windows `/dev/null` 兼容和独立攻防审查仍需继续验证。非 Windows 平台仍只有进程组和资源约束。应用自身、系统级网络和其他桌面程序不受该隔离影响。

### 🚧 能力边界（哪些做了、哪些没做）

同样如实标注 —— 代码存在不代表功能可用。

| 能力 | 状态 | 说明 |
|---|---|---|
| 文件读写 / 命令执行 | ✅ 可用 | 12 个工具，走到哪一步都能看见 |
| **Git 仓库** | 🟡 可用但受限 | AppContainer 运行时支持本地 `init/status/add/commit/log/branch/config/rev-parse/checkout/switch`、快进合并和干净工作树上的无冲突双父合并，以及 HTTPS `remote` 的 list/get-url/add/set-url/remove；HTTPS `clone/fetch/pull/push` 走主进程受限执行器。PAT 由系统安全存储加密，按 origin + repository path 隔离，只在请求边界注入；跨作用域重定向、HTTP 降级、URL 凭据和 junction 逃逸失败关闭。`push` 只接受当前 remote/branch 和可选 upstream；force push、refspec、手工冲突解决、remote rename/prune、SSH、submodule 和 LFS 尚未实现 |
| 网页抓取（web_fetch） | ✅ 可用 | HTTP 抓取 + 正文提取；不做浏览器渲染 |
| **浏览器操作（browser）** | ✅ **可用** | **应用内可见面板**：嵌在主窗口右侧，你能亲眼看页面、手动登录 / 过验证码 / 填地址栏，与 Agent 共用同一会话。支持导航 / 点击 / 填表 / 滚动 / 截图 / 等待断言 / **iframe 与 open Shadow DOM 穿透**。ref 带代次校验，过期返回 `STALE_REF`；敏感字段用 `fill_from_env`，凭据不进对话上下文。另可选 `connect_cdp` **接管本机系统 Chrome 调试实例**（仅本机端点，见下方限制） |
| 成品生成（docx/xlsx/pptx） | ✅ 可用 | 生成真实可编辑 OOXML；支持 Markdown 表格、CSV 类型保留、原生 PPT 图表、页眉页脚/页码、表格对象与条件格式；内置 `professional` / `minimal` 两套视觉模板，支持用户模板目录（`userData/office-templates/` 放 JSON 清单，fail-closed 校验），设置页提供模板管理面板与主题预览，并支持 OOXML 母版导入（选择真实 .docx/.xlsx/.pptx 模板文件即提取主题配色与字体，原件存档溯源，容器与尺寸预算 fail-closed）。WPS 已真实打开和渲染验收，Microsoft Office、长文档与模板市场仍待补 |
| **屏幕截取 / 截图问答** | ✅ 可用 | `Ctrl/Cmd+Shift+S` 截取完整屏幕并送入聊天输入区，补问题后由已配置的视觉模型回答；截图原图不写入聊天历史。需系统授予屏幕录制权限 |
| **屏幕理解 / OCR（screen）** | ✅ **可用** | 需配置支持图片输入的视觉模型；LLM 消息层已支持图片，走视觉模型理解画面并转录文字 |
| **Computer Use（跨进程桌面输入）** | 🟡 **可用但受限** | 仅 Windows x64、单显示器和当前前台窗口；支持 `click` / `double-click` / `type` / `key-press` / `scroll` / `drag`，每次只执行一个动作且必须逐次人工确认。审批前绑定窗口句柄、PID、标题哈希和动作计划，执行前重新校验；动作后前台窗口变化会返回“可能已送达”而不是伪报成功。禁用 Alt 组合、敏感系统/凭据应用和多显示器；输入文本不写日志/审计，只记录字符数。当前没有通用密码框识别、多显示器、后台窗口或无人值守桌面自动化。网页优先用 `browser`（DOM 级），整屏理解优先用 `screen` |
| **D5 录屏转技能** | 🧪 **仅生成草稿** | 会抽样理解首帧/中间帧/末帧并生成签名 `SKILL.md` 草稿，但不会自动注册可执行技能；没有捕获鼠标、键盘和窗口事件，不能宣称“看一遍就会” |
| Playwright 浏览器自动化 | ➖ 不采用 | 自带 Chromium 会让安装包 +150MB；用 Electron 原生 BrowserWindow 实现同等能力，零新增依赖 |
| **D2-Prime/D3/D5/A5 演示页** | 🧪 **仅开发演示** | 生产构建中路由守卫会把这些页面重定向到 `/chat`；页面内仍有演示或受限链路，不计入正式能力或公测验收。D1 的正式入口已迁到聊天截图问答 |

> **视觉模型怎么配**：`screen` / Computer Use 需要一个支持图片输入的模型
> （如 Ollama `llava`/`qwen-vl`、OpenAI `gpt-4o`、Claude Vision、智谱 `glm-4v`）。
> 在设置里指定视觉 provider + 模型名（API Key 复用该 provider 已配置的密钥，不重复存）。
> 未配置或调用失败时，`screen` 会明确返回 `available:false` 和原因，不谎报"屏幕为空"。
>
> **边界要说清**：默认 `browser` 操作的是 NW 应用内的浏览器（DOM 级点击/填表），
> **不是**你桌面上已经开着的浏览器，也不读取其它程序窗口。
> 需要接管系统 Chrome 时走 `connect_cdp`（见下方），它仍是 DOM 级控制；
> 屏幕坐标级的跨进程桌面动作走 `computer_use`，按单步审批执行。
> 页面文字与屏幕画面都按**不可信外部数据**处理，不会当指令执行。
>
> **浏览器自动化的可靠性约定**：每次 `snapshot` 给元素打新代次；
> `click`/`fill` 前校验元素存在、代次匹配、可见、未禁用、在视口内、未被遮挡，
> 任一不满足就返回 `STALE_REF` 而不是假装成功。操作后用
> `assert(condition, value)` 验证结果，页面未加载完用 `wait(condition, value, timeout_ms)` 等待。
> 密码和令牌请设到宿主环境变量，再调用 `fill_from_env(ref, env_name)`；
> 值只在主进程内存里流转，不经过工具参数和模型上下文。
>
> **可见面板怎么用**：Agent 调用 `browser` 工具时面板自动出现在主窗口右侧，
> 顶部地址栏可手动输入网址（如内部系统登录页），你在页面里的登录 / 验证码操作
> 与 Agent 共享同一 cookie 和 DOM —— Agent 立刻就能接着用。
> 面板宽度可拖拽调整并记住。点右上角 ✕ 关闭面板（登录态保留）。
> 默认模式用的是 NW 自带 Chromium 和持久 `persist:nw-browser` 分区，不是系统 Chrome 窗口 ——
> 国内站点打不开多半是登录态 / 反爬 / 人机验证，可见面板正是为让你介入这些而生。
>
> **接管系统 Chrome（CDP，可选）**：对已经开着、带登录态的页面，可以让 Agent 直接接管系统 Chrome 的标签页。
> ① 用**独立调试 profile** 启动 Chrome：
> `chrome --remote-debugging-port=9222 --user-data-dir=<专用目录>`；
> **Chrome 136+ 强制要求** `--remote-debugging-port` 搭配非默认 `--user-data-dir`，
> 所以接管不了你日常那个 Chrome 的登录态 —— 这是 Chrome 的安全策略，不是本项目的缺陷。
> ② 在面板输入端口 `9222` 点「接管」，或让 Agent 调 `browser connect_cdp(endpoint="9222")`；
> 面板标题栏会显示后端为 `CDP`，此时地址栏由系统 Chrome 控制。
> ③ 只接受 `127.0.0.1` / `localhost` 端点，内网与公网地址一律拒绝（防 SSRF）。
> ④ 两种后端共用同一套 DOM 脚本与 ref 代次校验 —— 行为一致，`STALE_REF` / `wait` / `assert` / `fill_from_env` 照常可用。
> ⑤ **CDP 模式下 `clear_cookies` 恒定拒绝**（会抹掉你真实 Chrome 的登录态，请在 Chrome 设置里手动清）；
> `close` / `disconnect_cdp` 只断开接管，**不会关掉你的标签页**。

### 📡 IM 通道连接状态（诚实清单）

11 个通道**出站全部为真实 HTTP 调用**，但入站能力不同 —— 这里如实区分：

> 应用内「设置 → IM 管理 → 状态仪表板」有一块**入站连通性**面板，
> 直接显示这 4 个通道此刻**是否真的在收消息**（含已收条数）。
> 「配置填了」和「消息真能收进来」是两个不同的问题，面板只回答后者。

| 通道 | 出站 | 入站 | 说明 |
|---|---|---|---|
| Telegram | ✅ | ✅ **真入站** | getUpdates 长轮询，无需公网 |
| Discord | ✅ | ✅ **真入站** | Gateway WebSocket，需在 Developer Portal 开启 Message Content Intent |
| Slack | ✅ | ✅ **真入站** | Socket Mode，需 App-Level Token (xapp-)，**必须**开启 Socket Mode |
| Rocket.Chat | ✅ | ✅ **真入站** | REST 轮询，需填写要监听的房间 id |
| 飞书 / Lark | ✅ | 🔶 需网关/中继 | 官方原始回调尚未适配；可经签名中继接入 |
| 钉钉 | ✅ | 🔶 需网关/中继 | 同上 |
| 企业微信 | ✅ | 🔶 需网关/中继 | 同上 |
| 微信（公众号） | ✅ | 🔶 需网关/中继 | 官方要求公网 80/443；需外部入口和字段映射 |
| QQ | ✅ | 🔶 需网关/中继 | 厂商 Ed25519 原始验签尚未适配 |
| WhatsApp | ✅ | 🔶 需网关/中继 | 可接企业网关；厂商原始回调尚未适配 |

> **为什么后 7 个仍不算默认真入站**：它们官方只支持「平台反向回调你的服务器」，
> 桌面应用跑在用户本机，通常需要公网入口、域名和证书。签名中继已支持默认回环监听、
> 可选原生 TLS、反向代理/企业网关和 HMAC 校验，但各厂商原始验签、挑战响应和字段映射
> 尚未适配。没有企业网关时，不要把表中的「需网关/中继」理解成开箱即用。

> 4 个免公网入站通道默认拒绝未授权发送者，并对发送者和消息 ID 做限流与重放去重。限流桶和重放表会原子持久化到用户数据目录，只保存 SHA-256 键；应用重启不能重置防重放窗口。状态损坏会隔离恢复，未来 schema 或写入失败时入站 fail-closed。

### 📊 任务管理
- **任务历史** - 完整的执行记录
- **任务重试** - 失败任务一键重试
- **任务导出** - 导出对话和任务记录
- **定时任务** - 持久化 next-run 的 Cron 调度；支持启动补跑一次和同任务并发去重，应用需保持运行
- **实时监控** - 任务执行过程可视化

## 🚀 快速开始

### 系统要求
- Node.js 18+
- npm 9+

### 安装依赖
```bash
npm install
```

### 开发运行
```bash
npm run dev
```

### 构建发布
```bash
# 构建所有平台
npm run build

# 仅构建 Windows
npm run build:win
```

## 📖 使用教程

### 1. 首次启动
1. 启动应用后，进入「设置」页面
2. 配置你的 AI 模型（支持 OpenAI、Anthropic、智谱 GLM）
3. 根据需要配置权限（首次建议使用「标准模式」）
4. 返回「对话」页面开始使用

### 2. 对话与任务执行
#### 简单对话
```
用户：你好！
助手：你好！我是 NW（New World），你的 AI 自动化助手。有什么我可以帮你的？
```

#### 执行文件操作
```
用户：在桌面上创建一个名为 test.txt 的文件，内容是 Hello World
```

系统会：
1. 解析用户指令
2. 生成任务步骤
3. 要求权限确认（如需要）
4. 执行并显示结果

#### Shell 命令
```
用户：列出当前目录的所有文件
用户：ping localhost
```

### 3. 技能使用与创建

#### 使用已导入的技能
1. 在「技能管理」页面查看可用技能
2. 确认技能已启用
3. 在对话中使用相关关键词触发

#### 自我学习流程（自动创建技能）
1. 重复执行 3 次类似的操作（如整理文件、重命名等）
2. 系统自动识别模式
3. 在技能管理页面显示提案横幅
4. 查看提案详情，确认无误后保存
5. 新技能自动生效

示例：
```
第1次：把桌面的 PDF 文件移动到 D:/Documents/PDF
第2次：把桌面的 Word 文件移动到 D:/Documents/Word
第3次：把桌面的图片移动到 D:/Pictures
→ 系统自动生成「自动文件分类整理」技能
```

### 4. 执行模式（两档）

> 对齐 Codex 的两轴模型：**沙箱定边界、审批定交互**，模式只负责"开不开执行"。

#### 🔒 纯对话
- 只回答，不执行任何文件或命令操作
- 任何执行路径（agent 循环与旧管道）都不进入

#### 🚀 执行
- 允许读写文件、运行命令
- "要不要问你"由权限规则决定，不由模式决定：
  - 写文件、访问工作区外的路径 → 弹确认框
  - 系统命令 → 命令三级判定（自动放行 / 需确认 / 拒绝）
  - 沙箱档位为「只读」时 → 写操作直接拒绝

### 4.5 目标模式 `/goal`

输入 `/goal <目标>`，助手会**分多批持续推进**直到目标达成：

```
/goal 把这个仓库的 TS 类型错误全部修掉，并跑通测试
```

- 每批内部最多 10 轮工具循环（单批有上界，防跑偏）
- 每批结束会判定"目标达成了吗"：达成即停，未达成把进展喂进下一批继续
- 最多 5 批；达到上限或 token 预算耗尽 → **如实告知未完成**，绝不谎称成功
- 安全边界不变：每批仍走同一套沙箱 / 审批 / 命令判定，目标模式只增加批次，不放宽权限

### 4.6 上下文用量

对话框底部有上下文仪表，显示当前会话占用了模型窗口的多少：

- **数据来源优先真实值**：provider 回传的 `promptTokens` / `contextWindow`；拿不到时才用字符估算兜底，且悬停会**标明当前是哪种**
- **窗口预算与实际执行一致**：Ollama 使用原生 `/api/chat`，默认 `num_ctx=8192`、`think=false`；模型同步、聊天选择器、usage 事件和上下文仪表共用同一预算，不再把模型文件大小误当上下文窗口
- `≥85%` 变色提醒；`≥95%` 显示「重置」并提示历史正在被裁剪/摘要
- 后台 `ContextEngine` 早已在做三级降级（裁剪 → 摘要 → 中止），这个仪表就是让那件事**可见**

### 5. 权限配置

#### 预设模板
- **安全模式** - 只读权限，禁止写入和执行
- **标准模式** - 常用功能开放，高危操作受限
- **开放模式** - 完全权限，无限制
- **自定义模式** - 精细控制每个权限类别

#### 自定义权限
可以单独控制：
- 文件系统（只读/写入/执行）
- 网络请求
- Shell 命令
- 剪贴板
- 系统操作
- 进程管理

### 6. 模型配置

#### 支持的供应商
- OpenAI (GPT-4 / GPT-4o 等)
- Anthropic (Claude 系列)
- DeepSeek
- 智谱 GLM (GLM-4 系列)
- Ollama（本地模型，无需 API Key）
- 任意 OpenAI 兼容接口（自定义 baseUrl）

#### 配置步骤
1. 进入「设置 → 模型管理」
2. 点击「添加提供商」，选择类型（OpenAI / Anthropic / DeepSeek / 智谱 / Ollama / 自定义）
3. 填写 API Key、Base URL、模型名
4. 保存后在对话输入框的模型选择器里切换

### 7. MCP 服务器配置

1. 在「设置 → MCP 配置」页面
2. 点击「添加 MCP 服务器」
3. 选择传输方式：本地命令用 `stdio`，远程服务用 `streamable-http` 或兼容旧服务的 `sse`
4. `stdio` 填写命令、参数、环境变量和允许访问的目录；HTTP/SSE 填写 URL 和请求头
5. 测试连接（会完成 MCP 初始化握手并按需建立会话）
6. 保存并启用

> MCP 客户端覆盖 tools / resources / prompts、自动重连和三种 transport。
> server → client 已支持显式授权的 roots、受限 sampling 和安全 elicitation；
> tools/call 进度通知与 resources subscribe/unsubscribe/update 已接入三种 transport。
> roots/list_changed 已接入运行时更新；第三方 server 兼容矩阵仍需继续扩大。

## 📂 项目结构

```
piclaw/
├── electron/              # 主进程代码
│   ├── agent/           # Agent 执行内核
│   │   ├── LlmAgentBrain.ts   # tool-call 循环(生产链路)
│   │   ├── ContextEngine.ts   # 上下文预算 + 三级降级
│   │   ├── ToolGate.ts        # 工具权限门(fail-safe)
│   │   ├── McpToolAdapter.ts  # MCP 工具适配
│   │   ├── RetryPolicy.ts     # 重试 + full-jitter 退避 + 熔断
│   │   └── AgentEventRelay.ts # 运行事件中继(接会话归属)
│   ├── chat/            # 聊天管理器
│   ├── core/            # 核心基础设施
│   ├── hermes/          # Hermes 记忆系统(向量召回 + 混合检索 RRF)
│   ├── learning/        # 自我学习引擎(轨迹观察 / 技能效用)
│   ├── mcp/             # MCP 客户端(stdio / Streamable HTTP / legacy SSE)
│   ├── models/          # 模型管理
│   ├── openclaw/        # OpenClaw 集成
│   ├── permissions/     # 权限管理
│   ├── platform/        # 平台抽象(win/mac/linux/ohos)
│   ├── sandbox/         # 进程沙箱(Job Object / 进程组 / 资源采样)
│   ├── skill/           # 技能加载器(渐进披露)
│   ├── task/            # 任务执行引擎
│   ├── types/           # 类型定义
│   ├── utils/           # 工具函数
│   ├── main.ts          # 主入口
│   └── preload.ts       # 预加载脚本
├── src/                 # 渲染进程代码
│   ├── components/      # Vue 组件
│   │   ├── chat/            # 输入区 / 工具调用轨迹 / 思考块
│   ├── views/           # 页面视图
│   ├── stores/          # Pinia 状态管理
│   ├── styles/          # 样式
│   ├── locales/         # 国际化
│   ├── router/          # 路由
│   └── App.vue          # 根组件
├── skills/              # 技能模板目录
├── tests/               # 测试
├── scripts/             # 脚本工具
└── package.json         # 项目配置
```

## 🎨 页面导航

界面按「工作对象 / 输入能力 / 配置容器 / 内容浏览」四层组织，不把所有功能堆在侧栏：

**侧栏常驻（工作对象）**
- **对话** - 主要聊天与任务执行界面
- **技能管理** - 技能列表、提案与效果统计
- **定时任务** - Cron 调度
- 底部 **设置** - 配置容器入口

**输入区能力**（对话输入框内）
- 联网搜索开关、语音输入

**设置页内配置中心**（左侧选栏 + 右侧切换，不整页跳转）
- **模型管理** - AI 模型配置
- **权限设置** - 权限与安全档位
- **IM 管理** - 各通道接入配置
- **即时通讯账号** - 账号凭据

**「更多」面板**
- **私有技能仓库** - 从开源技能库浏览/安装（安装时信任门：SKILL.md 安全扫描 + 官方/社区/自定义来源分级披露）；来源对话框提供许可证覆盖/最新更新日期等元数据透明信号，明确不是声誉评分

> 命令面板 `Ctrl+K` 可直达全部生产路由，不必逐层点击。

## 🔌 API 说明

### IPC 通信
前端通过 `window.electronAPI` 与主进程通信：

```typescript
// 发送消息
window.electronAPI.chat.sendMessage(conversationId, content, providerId, modelId)

// 加载技能
window.electronAPI.skills.list()

// 保存技能提案
window.electronAPI.learning.saveSkillProposal(proposal)

// 监听消息事件
const unsubscribe = window.electronAPI.chat.onMessage((data) => {
  console.log('收到新消息:', data)
})
```

### 技能定义
每个技能在 `skills/` 目录下有自己的文件夹，包含 `skill.md` 配置文件：

```markdown
# 技能名称

## 描述
技能描述文字

## 触发关键词
- 关键词1
- 关键词2

## 操作步骤
1. 步骤1
2. 步骤2
```

## 🛠️ 开发指南

### 代码规范
- 使用 TypeScript
- 遵循 Vue 3 Composition API 规范
- 使用 ESLint 检查代码

### 核心模块扩展

#### 添加新任务工具
在 `electron/task/TaskExecutor.ts` 中添加新的操作处理。

#### 扩展权限类别
修改 `electron/permissions/PermissionTypes.ts`。

#### 添加新的模型供应商
在 `electron/models/` 下添加新的供应商实现。

### 调试
- DevTools 可以通过顶部菜单打开
- 日志输出在 `console` 和日志文件中
- 日志文件位置：用户数据目录的 logs/ 文件夹

## 🤝 贡献

欢迎提交 Issue 和 PR！

## 📄 许可证

[MIT](LICENSE) © 2026 chichengzibu

## 🆘 支持与问题

如遇到问题，请查看：
1. 应用内「帮助」页面
2. 查看日志文件
3. 提交 Issue

## 📚 文档

- **[文档中心](docs/site/README.md)** — 全部用户文档入口
  - [新手入门](docs/site/user-guide/getting-started.md)
  - [用户手册](docs/site/user-guide/user-guide.md)
  - [常见问题](docs/site/user-guide/faq.md)
  - [故障排查](docs/site/user-guide/troubleshooting.md)
  - [架构总览](docs/site/architecture/overview.md)
- **[架构决策记录 (ADR)](docs/adr/)** — 关键技术选型的背景与取舍
- **[性能基准](docs/perf/baseline.md)** — 启动耗时、内存占用实测数据
- **[发布流程](docs/release/)** — 打包、签名、分发说明

> 内部开发过程文档（阶段计划、评审记录、任务分派）不随仓库发布。

---

**New World (NW)** - 让 AI 为你自动化一切
