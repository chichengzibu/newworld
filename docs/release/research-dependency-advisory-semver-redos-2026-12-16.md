# 依赖公告热修: semver ReDoS 经 electron-updater 进入生产树 (inc-409)

日期: 2026-12-16
主题: 生产依赖审计门禁(GHSA-rfgr-cjwv-66j6)的时间炸弹处置 —— 作用域 overrides 钉 semver 7.8.6

## 一、问题与动机

inc-408 推送后 CI run 49763176045 在 ubuntu 与 windows 双双失败,但失败步骤不是 e2e,
而是「Production dependency audit (zero known vulnerabilities)」(ci.yml:56,
`npm audit --omit=dev`,无 `--audit-level`,任何级别即失败)。该步在 e2e 之前,
一挂则 e2e 全部 skipped —— 即 inc-408 的面板代码本轮未获 CI e2e 验证(本地已验,见下)。

用户的长期验收标准是「不再收到 run-fail 邮件」,故此门禁红灯必须当轮处置。

## 二、取证

- 本地权威复现 `npm audit --omit=dev`:
  `semver 7.0.0 - 7.8.5` moderate ReDoS(GHSA-rfgr-cjwv-66j6,range parsing),
  经生产依赖 `electron-updater@6.8.9 → semver@7.7.4` 进入生产树;`found 2 moderate`,exit 1。
- 时间炸弹判定: inc-407(d5bcc81,2026-12-15)同一步骤全绿;inc-408 未触碰 package.json/依赖。
  同一依赖树隔夜由绿转红,唯一变量是上游新披露了 GHSA-rfgr-cjwv-66j6 公告。
- 影响面: src/ 与 electron/ 无任何 `import semver`(仅插件校验的自有正则文案提及),
  semver 仅被 electron-updater 内部(自动更新版本比较)与构建工具链消费;
  应用运行时代码路径不经过 semver。
- 公告页实测可达: https://github.com/advisories/GHSA-rfgr-cjwv-66j6 (HEAD 200)。
  (docs.npmjs.com 自本网络不可达,故 npm overrides 机制以仓库既有实践为参照,不引未验证外链。)

## 三、行业交叉参照

1. **GitHub Advisory GHSA-rfgr-cjwv-66j6**(已验证): node-semver range parsing ReDoS,
   影响 7.0.0-7.8.5,修复线 7.8.6。semver 是 Node 生态最广泛传递依赖之一,
   此类「传递依赖携带 moderate 公告」是 `--omit=dev` 零漏洞门禁最常见的隔夜红灯来源。
2. **npm overrides(仓库既定模式)**: 本仓库 package.json 已用 overrides 钉住 archiver/minimatch/
   glob/cross-spawn/form-data 等传递依赖应对同类公告 —— 本修沿用同一机制,不引入新工具。
3. **作用域 overrides vs 平铺 overrides**: npm 支持按父包作用域(`"electron-updater":{"semver":...}`)
   或平铺(`"semver":...`)。树内另存在 semver@6.3.2/5.7.3(electron-builder 链,dev),
   平铺会把它们一并强升到 7.x,有破坏构建工具的行为风险;作用域写法把爆炸半径收敛到
   electron-updater 一支,是依赖热修的最小干预原则。
4. **ReDoS 处置惯例**: 正则拒绝服务类公告在传递依赖中通常无直接修复路径(不能改上游正则),
   行业惯例即「钉到修复线 + 监控上游跟进」,与本修一致。

## 四、设计与实现

- package.json overrides 新增作用域条目:
  `"electron-updater": { "semver": "^7.8.6" }`。
- `npm install` 刷新 package-lock.json;electron-updater 的 semver 由 7.7.4 → 7.8.6
  (同主版本内 minor 升级,semver 7.x 线保持向后兼容,range parsing 行为仅修复 ReDoS)。
- 不动 electron-updater 版本(其 6.8.9 为当前生产版本,`npm audit fix --force` 建议的
  6.6.8 是降级且仍带漏洞 semver,明确不采纳)。

## 五、偏离如实声明

- dev 树(electron-builder 链)仍有 semver@7.7.4 等 moderate 残留 —— 生产门禁(`--omit=dev`)
  与全树门禁(`--audit-level=high`,moderate 不触发)均不受影响;是否一并钉 dev 侧 semver
  记入 Backlog(收益低、回归面大,倾向不动)。
- 本迭代为依赖热修,未含新功能;inc-408 面板代码的 CI e2e 验证顺延到本轮推送后的新 run。

## 六、测试

- `npm audit --omit=dev` → found 0 vulnerabilities,exit 0(门禁恢复)。
- `npm audit --audit-level=high`(全树)→ exit 0(仅 moderate,低于阈值)。
- `npm ls semver`: electron-updater → semver@7.8.6(钉扎生效)。
- tsc --noEmit / vue-tsc --noEmit / npm run build 全过。
- 全量 vitest 结果见证据 JSON(预期 8509/0/36 零回归 —— semver 不在应用代码路径)。

## 七、Backlog 增量

1. dev 树 semver moderate 残留是否统一钉扎(收益/风险评估后再定)。
2. 依赖公告监控: 可加一个定期 `npm audit --omit=dev` 的计划任务,在 CI 之前主动预警时间炸弹
   (与现有 Nightly Ollama job 同族的调度位)。
3. CI 步骤排序讨论: 生产审计(快)在 e2e(慢)之前,一挂则 e2e 全 skipped —— 可考虑让 e2e
   在审计失败时仍跑(if: '!cancelled()'),以便一轮拿到全部失败面,减少往返。
