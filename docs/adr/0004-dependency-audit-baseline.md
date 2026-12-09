# ADR-0004 · 依赖审计基线: 生产面清零 + 全树 high 硬门禁

- 状态: accepted · 日期: 2026-11-24 · 更新: 2026-12-08（moderate 正式接受记录） · 影响面: ci.yml / .github/dependabot.yml / package-lock.json

## 背景

引入依赖治理时的实测: 全量 37 漏洞(3 critical / 16 high / 18 moderate)。
非破坏性 `npm audit fix` 后 25(3 critical / 10 high / 12 moderate)。
**3 个 critical 全部在 dev 链**(vitest/tinypool, 不随安装包发布);
生产面 0 critical / 7 high, 其中:
- `@intlify/core-base` / `@intlify/shared` 9.14.5(high): 修复需升级 vue-i18n 9→11, breaking。
- `@vue/server-renderer`(vue 的 SSR 转递依赖, 本应用无 SSR)、`nanoid`(转递)。

## 决策

1. **CI 硬门禁**: `npm audit --audit-level=high --registry=https://registry.npmjs.org`
   —— 审计完整依赖树，任何 high 或 critical 都直接失败。
2. **生产面清零，dev/build 仍有基线**: 当前 official registry 下
   `npm audit --omit=dev` 为 0 漏洞；完整树为 0 high / 0 critical / 10 moderate。
   剩余项来自 Electron 打包工具链的 `@electron/asar` 与 `temp → rimraf → glob@7.2.3`
   的 `GHSA-c6wh-w8c3-cv3g`，不进入用户安装包，但会执行发布构建，因此仍属于供应链攻击面。
   ExcelJS 归档链已受控升级，`npm audit fix --force` 会破坏性降级 `exceljs` 到 0.3.0，
   禁止采用。`npm ls --all` 在 npm 10.9.4 与 11.7.0 下通过；npm 11.5.2 的 invalid
   输出是该客户端误报，不能写成 lockfile 损坏。
3. **Dependabot**: npm + github-actions 周更, minor/patch 分组小步合入;
   intlify/vue-i18n 9→11 升级单独立项(涉及 ADR-0002 管线回归验证), 不走自动合入。
4. 本地 npmmirror 镜像不支持 audit 端点 —— 本地审计需加
   `--registry=https://registry.npmjs.org`; CI 默认 npmjs 无此问题。

## 正式接受记录（2026-12-08 · GHSA-c6wh-w8c3-cv3g）

复核结果：官方 registry 全树 `npm audit` 为 0 high / 0 critical / 10 moderate；生产面
`npm audit --omit=dev` 为 0 漏洞。10 个 moderate 全部来自同一传递告警 `GHSA-c6wh-w8c3-cv3g`
（glob `<=14.0.5`：`root`/`cwd` 含花括号时绝对 `ignore` 模式被静默绕过），嵌套副本仅两处：
`@electron/asar@3.4.1` 与 `rimraf@2.6.3`（后者经 `electron-winstaller@5.4.0 → temp@0.9.4` 引入）。

逐消费者可达性核查（2026-12-08，全仓检索 + 源码核对）：

1. `@electron/asar` 的 glob 只在 `createPackageFromFiles` 内经 `crawlfs.crawl` 调用；全仓
   （app-builder-lib、electron-builder、@electron/universal、electron-winstaller）没有任何
   `createPackageFromFiles` / `crawlfs` 消费者。app-builder-lib 实际打包使用
   `createPackageFromStreams`（流式，不经 glob），归档校验使用 `statFile`（读归档头，不经 glob）。
2. `@electron/universal@2.0.3` 只服务 macOS universal 包构建，本项目 Windows 构建不执行。
3. `electron-winstaller@5.4.0` 只服务 Squirrel.Windows 目标；`electron-builder.json5` 的
   Windows target 仅有 `nsis`，该链在本项目构建中完全不执行；即便执行，`rimraf@2.6.3` 的
   defaultGlobOpts 仅 `{nosort, silent}`，全链从不传 `ignore`，公告的可利用路径不可达。

已评估并否决的升级/覆盖路线：

- 上游 electron-builder 最新 26.18.0 未修复；app-builder-lib 仍固定 `@electron/asar ^3.4.1`。
- `@electron/asar@4.3.4` 为纯 ESM（配 glob `^14`），而 `@electron/universal` 以 CJS `require`
  加载，依赖 Node ≥20.19 / 22.12 的 require(ESM)；且本项目构建路径上 glob 已休眠，覆盖升级
  零安全收益，只引入打包行为与模块系统风险。
- rimraf 6.x 仍依赖 glob `^11`（同属受影响区间 `<=14.0.5`）；`temp@0.9.4` API 锁定 rimraf 2
  回调风格，无干净 override；`npm audit fix --force` 会破坏性降级 `exceljs`，继续禁止。

结论：正式接受这 10 个 dev/build-only moderate。

- 期限与触发条件：上游 electron-builder / @electron/asar 改用已修复 glob（≥14.0.6）时立即
  重评；每次公开 beta 候选构建复核本记录；全树出现任何 high/critical 即本记录失效，CI 照常拦截。
- 补偿措施：生产面零漏洞硬门禁、全树 high/critical 硬门禁、`npm ls --all` 结构校验、
  dependabot 周更、lockfile 锁定、NSIS-only Windows target。
- 本接受不涉及任何依赖或构建配置变更，无需重跑 Office 黄金样本、构建、smoke 与安装包回归；
  后续如应用任何 override 或升级构建链，必须重跑全部。

## 后果

- 全依赖树出现新 high/critical → CI 直接红, 无豁免通道。
- 10 个 dev/build-only moderate 已于 2026-12-08 完成逐消费者可达性核查并正式接受（见「正式接受记录」）；后续如构建链依赖发生变化，必须重跑 Office 黄金样本、构建、smoke 和安装包回归。
- 构建链、测试链和发布脚本的供应链风险与安装包运行面一并纳入治理。
- 修复 high 时仍须跑双端类型检查、Vitest、Electron E2E、Office 黄金样本和 release drill。

## 防回退

- ci.yml 的 `npm ls --all`、全树 high/critical 审计和生产面零漏洞审计均为硬失败，
  且审计使用官方 registry; dependabot.yml 常驻。
- 升级 vue-i18n 时必须重验 ADR-0002 三配置 + final-acceptance A0。
