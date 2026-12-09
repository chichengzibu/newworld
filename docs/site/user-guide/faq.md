# PiPiClaw 常见问题 FAQ

> 15+ 高频问题,按主题分组。找不到答案?先看 [故障排查](troubleshooting.md)。

---

## 安装与启动

**Q1: 安装包在哪下载?**
A: 从 [Releases](https://github.com/chichengzibu/pipiclaw/releases) 页面下载 Windows x64 安装包。当前版本为 `4.5.0-alpha`（未签名开发者预览），不是正式稳定版。

**Q2: 安装后启动白屏?**
A: 99% 是 Electron renderer 进程加载失败:
1. 删除 `userData` 目录(路径见 Q7)
2. 重启应用
3. 若仍白屏 → 看 [故障排查 → 启动失败](troubleshooting.md#启动失败)

**Q3: 支持 macOS 吗?**
A: 当前对外交付目标是 Windows x64。仓库保留跨平台抽象和构建脚本，但没有经过正式签名、公证和发布验收的 macOS 安装包，不应把开发构建视为可交付版本。

**Q4: 支持 Linux 吗?**
A: 当前没有正式验证和签名的 Linux 发布链。Docker/Jupyter 等能力可能有实验性路径，但不构成 Linux 桌面交付承诺。

---

## 数据与隐私

**Q5: API Key 存在哪里?是否安全?**
A: `safeStorage` 加密存储在 `userData/llm-config.json.enc` 文件中,使用 OS keychain:
- Windows: DPAPI (Data Protection API)
- macOS: Keychain
- Linux: libsecret (GNOME Keyring / KWallet)

明文永不落盘。详见 [LlmConfigStore 实现](../../electron/llm/LlmConfigStore.ts)。

**Q6: 数据存在哪里?**
A:
- Windows: `%APPDATA%\PiPiClaw\`(即 `C:\Users\<you>\AppData\Roaming\PiPiClaw\`)
- macOS: `~/Library/Application Support/PiPiClaw/`
- Linux: `~/.config/PiPiClaw/`

包含:配置 / 对话历史 / 任务日志 / 技能 / 缓存。

**Q7: 卸载会删数据吗?**
A: 默认**保留**。Windows 安装器可取消勾选"保留用户数据";macOS 拖到废纸篓不会自动删 userData,需手动 `~/Library/Application Support/PiPiClaw`。

**Q8: 如何备份配置?**
A: 复制整个 `userData` 目录即可。还原 = 把备份覆盖到原路径即可。所有 LLM Key / IM 凭证都会随加密文件一起保留(只要 OS keychain 凭证没换)。

---

## 模型与对话

**Q9: 支持哪些 LLM?**
A:
- **Anthropic** Claude 3.5 / 3.7 / Sonnet / Haiku / Opus 全系列
- **OpenAI** GPT-4 / GPT-4o / GPT-4-turbo / GPT-3.5
- **智谱 GLM** GLM-4 / GLM-4-Flash(国产友好)
- **Ollama** 本地模型(llama3 / qwen / mistral 等)
- **自定义** 任何 OpenAI-compatible endpoint(DeepSeek / Moonshot / 硅基流动 / 任意 vLLM / Ollama remote)

**Q10: 流式响应卡顿?**
A: 4 个常见原因:
1. **网络抖动**: 切到本地 Ollama 或更近的 endpoint
2. **模型太大**: 切换到更小的模型(如 Haiku / GLM-4-Flash)
3. **Provider SSE 超时**: 设置 → 模型管理 → 高级 → `sse.timeout` 调大
4. **本机内存不足**: 关闭其他应用,Chrome/Firefox 标签页都吃内存

**Q11: 怎么切换界面语言?**
A: 在「设置 → 外观/基础设置」切换中文或 English。界面文案已接入 vue-i18n，仍可能有少量未覆盖文案。

**Q12: 对话历史能搜吗?**
A: 可以:
- Chat 顶部搜索框:对标题和正文做全文检索,命中按相关度排序(标题优先,同分按时间新近),显示摘要与时间,单击跳转
- 大小写不敏感,纯本地计算,不联网

---

## 任务与定时

**Q13: 自动化任务不执行?**
A: 排查清单:
1. **权限**: 设置 → 权限 → 是否在标准 / 开放模式
2. **Cron 表达式**: 定时任务查看 cron 是否合法
3. **执行模式 / 权限**: 纯对话模式或只读权限会阻止执行
4. **执行历史**: 任务历史 tab 看具体错误
5. **Gateway 状态**: 设置 → Gateway 状态是否 running

**Q14: 取消任务后磁盘有残留?**
A: 对,部分操作(写文件 / shell)中途中断无法回滚。这是设计取舍(避免 atomic 写带来的性能损失)。需要清理残留,可写一个 cleanup 任务在 schedule 里定期跑。

**Q15: 定时任务重复执行了?**
A: 当前版本会在单实例内按任务 ID 去重，同一任务未结束时不会再次触发。仍出现重复时，优先检查是否启用了多个 PiPiClaw 实例:
- 系统托盘是否多开
- 是否在两个工作目录分别启动
- 解决:只保留一个实例,其他 quit

另外，调度器是应用内调度，不注册 Windows 系统任务。应用关闭期间不会执行；重新启动时会补跑一次已错过的最早计划。

---

## 沙箱与扩展

**Q16: 沙箱启动失败?**
A: 先运行 `npm run sandbox:selfcheck`。它会分别检查 Windows AppContainer、Job Object 和 Docker 实验路径；AppContainer 提供工作区文件 ACL 与默认断网，Job Object 提供进程生命周期、聚合内存和活动进程硬上限。helper 或 AppContainer 不可用时，命令和 MCP stdio 会 fail-closed。异常退出留下的 AppContainer profile 会在下次启动时按 owner PID + 启动时间清理。Git for Windows 仍受 `/dev/null` 设备访问限制，在隔离执行器中可能以 128 退出；不要通过放宽 `NUL` 设备权限或关闭沙箱来绕过。Docker、WebContainer 和 Jupyter 仍属实验性路径，失败时应按自检输出处理。

**Q17: WebContainer 跑 Python 报错?**
A: WebContainer 不支持 Python(只 Node.js)。D2-Prime + FastAPI 模板属于 Docker 实验路径，需要本机 Docker daemon，当前不作为默认生产运行时。

**Q18: 怎么贡献 skill?**
A: 两种方式:
1. **本地**: 创建 skill.md → 测试 → `tar czf my-skill.tar.gz skill.md` → 通过 PR 加到 `skills/` 目录
2. **社区**: 在 GitHub Discussions 发帖 → 维护者 review → 收录到官方 skill 仓库

详见 [贡献者指南](../contributing.md)。

---

## 性能与更新

**Q19: 怎么升级?**
A:
- 自动: 设置 → 关于 → 检查更新(GitHub Releases 通道,需 GH_TOKEN)
- 手动: 下载新版本安装包覆盖安装,userData 不动

**Q20: 启动慢 / 占内存大?**
A:
- 启动慢: 关闭不必要的 plan / retro 文档标签(本地调试时);生产 build 已经 minify
- 占内存大: Element Plus 全量引入 → bundle 偏大;Phase 6 会按需引入
- 详细数据见 [性能基准](../perf/baseline.md)

**Q21: IPC handle 调用点 250 个,能不能减少?**
A: 257 个调用点中有 256 个静态业务 handler，另有 1 个通用动态桥。数量主要来自 namespace 拆分和能力增长(看 [架构 → IPC](../architecture/ipc.md))。数量本身不是目标,关键是每个 handler 是否有真实消费方、类型和测试；当前 AST 契约守卫会拦截重复通道、无 handler 的 invoke 和无消费者的 handler。发布前仍应继续清理不再需要的入口,而不是为了数字强行合并。

---

## 测试与开发

**Q22: 单元测试怎么跑?**
A:
```bash
npm run test              # vitest run,一次性
npm run test:watch        # watch 模式
npm run test:coverage     # 带 coverage 报告
```

文档结构测试:
```bash
npx vitest run tests/unit/docs-structure.test.ts
```

**Q23: 端到端冒烟测试?**
A:
```bash
npm run smoke             # 26 项检查,含构建产物/更新清单/类型门禁,CI hard-fail
npm run smoke:full        # 包含 build + smoke
```

详细见 [E2E 测试说明](../e2e-testing.md)。

---

## 反馈与社区

**Q24: 怎么报 bug?**
A: GitHub Issues 模板:
- 复现步骤
- 期望行为
- 实际行为
- 环境(OS / PiPiClaw 版本 / LLM provider)
- 日志(设置 → 日志 → 导出)

**Q25: 商业支持 / 定制开发?**
A: 邮件 `support@pipiclaw.dev`(预留,正式地址待 GA 时公布)。
