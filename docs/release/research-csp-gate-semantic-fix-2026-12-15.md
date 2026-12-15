# 调研报告: CSP 构建门禁语义修复 —— 从全文 grep 到指令级断言 (inc-404)

日期: 2026-12-15 · 分支: master · 前置: inc-402 (跨平台可移植性) / inc-403 (macOS 符号链接口径 + 覆盖率再校准)

## 一、问题与动机

用户诉求: GitHub 仓库持续推送 run fail 邮件, 要求每次推送解决此问题直至 CI 绿。
inc-402/403 修复后 run 49443797561 (39a9b87) 的结果: ubuntu 与 macos 的 vitest、覆盖率门禁、
build、smoke 全部通过, 但同挂在第 17 步 "Verify CSP hardened + element-plus icons registered in bundle";
windows 当时仍在 vitest 阶段。本迭代修复该步的门禁自身错误。

## 二、取证

1. ubuntu job 152199615742 日志 (.tmp-build-logs/ci-ubuntu-log-inc403.txt):
   - vitest: Test Files 567 passed | 14 skipped (581), Tests 8372 passed | 130 skipped (8502), 0 failed;
   - 覆盖率: All files 72.72 | 69.07 (branches) | 66.15 | 74.04 —— branches 69.07% 已过 inc-403 的 68 门禁, 无 "ERROR: Coverage" 行;
   - smoke: 25 passed, 0 failed;
   - 失败输出: "❌ dist/index.html still contains 'unsafe-eval' (CSP 加固回退, i18n 必须走 AST 预编译管线)"。
2. 仓库 index.html: CSP meta 本身干净 (script-src 'self', 无 unsafe-eval); 'unsafe-eval'/'unsafe-inline'
   字面文本只出现在 meta 上方的设计说明注释里 (第 7/9 行)。vite 构建保留 HTML 注释, 旧门禁
   `grep -q "unsafe-eval" dist/index.html` 全文匹配 → 命中注释文本误报。
3. 更深一层: CSP meta 有意保留 `style-src 'self' 'unsafe-inline'` (Element Plus 动态样式注入 +
   boot-splash 内联样式, index.html 设计注释明文记载), 旧门禁第三条 `grep -q "unsafe-inline"`
   即使修掉注释问题也恒误报 —— 该检查在现行设计下永远无法通过, 属门禁语义错误而非产物回退。
4. 图标清单腐化: 本地 vite build 产物 dist/assets/index-*.js 实测含 ChatDotRound/Setting/Box/Cpu/House,
   不含 HomeFilled; `rg -i homefilled src/ electron/` 全树零命中; 图标注册中心 src/icons/runtimeIcons.ts
   使用 House。旧清单要求应用从未使用的图标, 是 UI 重构前的残留 (该循环位于 unsafe-eval grep 之后,
   此前从未被执行到, 故腐化未被暴露)。
5. 历史脉络: ci.yml 注释记载 2026-11-23 CSP 基线从「必须含 unsafe-eval」反转为「必须不含」,
   但反转后的 grep 实现从未在完整流水线中活到这一步 (此前各 run 均死于 vitest/覆盖率/typecheck),
   错误实现因此一直未被真实产物检验。

## 三、行业交叉参照

- GitHub 代码搜索: "Content-Security-Policy" "unsafe-eval" verify → 672 命中; script-src + unsafe-inline
  门禁类实现 → 106 命中。业界主流做法均为解析策略指令后做语义断言, 而非对 HTML 全文 grep。
- grep 类检查的已知缺陷: 无法区分「策略指令」「注释」「字符串字面量」三种上下文, 安全门禁场景下
  既会漏报 (策略被拆行/编码) 也会误报 (注释/文档提及)。本例两条都踩中。
- Electron 官方安全清单与 csp-evaluator 生态的共识是双轨验证: 静态策略断言 (本脚本) + 运行时行为
  验证 (无头浏览器采集 CSP violation/EvalError)。本仓库已有 scripts/csp-verify.mjs (ADR-0002 引用的
  无头 Chromium 运行时验证) 承担第二轨, 本次只修静态轨并与之互补, 不重复建设。

## 四、设计与实现

1. 新增 scripts/verify-csp-bundle.mjs (跨平台 node, 无 bash 依赖, 三平台一致):
   - 导出纯函数: parseCspMeta (只认 http-equiv=Content-Security-Policy 的 meta, 大小写/引号风格不敏感)、
     parseDirectives (指令名小写归一)、verifyCspPolicy (语义断言)、verifyBundledIcons (入口 chunk 图标检查)、
     CRITICAL_ICONS / REQUIRED_SCRIPT_SRC 常量; CLI main 带 import.meta.url 守卫, 可被测试 import 不触发。
   - 断言语义: ① CSP meta 必须存在且非空; ② 任一指令不得含 'unsafe-eval' (i18n 必须走 AST 预编译管线);
     ③ script-src 源集合严格等于 'self' (单向棘轮, 放宽需显式再校准门禁常量);
     ④ style-src 的 'unsafe-inline' 为文档化例外不报错; ⑤ 5 个关键图标组件名必须在 dist/assets/index-*.js。
   - 图标清单修正: HomeFilled → House (对齐 src/icons/runtimeIcons.ts 真实注册与产物实测)。
2. .github/workflows/ci.yml 第 17 步: bash grep 块整体替换为 `run: node scripts/verify-csp-bundle.mjs`,
   移除 shell: bash (inc-401 时代的 bash 依赖不再存在), 步骤名不变保持历史可追溯。
3. 新增 tests/unit/verify-csp-bundle.test.ts 18 例: 真实 index.html 零错误 (生产口径锚定)、
   注释陷阱回放 (run 49443797561 根因)、unsafe-eval/unsafe-inline/额外源/缺 script-src/空策略各回退形态、
   worker-src 含 unsafe-eval 拦截、style-src 例外放行、图标齐全/缺失点名/assets 缺失/入口 chunk 缺失、
   CRITICAL_ICONS 防残留守卫 (清单每项必须真实存在于 runtimeIcons.ts)、ci.yml 接线断言
   (引用新脚本且旧 grep 行已移除)。
4. 端到端实测: 本地 vite build 产物上运行新门禁 → "✅ Build artifacts: CSP script-src strictly 'self'
   (no unsafe-eval anywhere) + 5 critical icons bundled", exit 0。

## 五、偏离如实声明

- 本地端到端验证用 npx vite build 的渲染层产物, 未跑完整 npm run build 八步流水线 (build.mjs 含
  vue-tsc/electron-builder 等), 完整链路以推送后 CI 实跑为最终验证。
- run 49443797561 终态已回写取证: 三平台 job 均通过步骤 10-13 与 15-16 (含 vitest+覆盖率与 build/smoke),
  仅步骤 17 同挂 —— inc-402/403 修复经三平台实证生效; windows/macos 的 e2e 步骤 (18-22) 因依赖步骤 17 未执行,
  e2e 层首次真实检验落在 inc-404 推送后的下一轮 run。
- 图标清单保持手工挑选 5 个而非从 runtimeIcons.ts 自动派生 (自动派生需解析 TS AST, 收益不成比例);
  以防残留守卫测试替代, 清单若再腐化测试会先红。
- 旧 run 49443797561 不会被本推送取消, 它将带着旧门禁跑完并留档失败记录, 属预期。

## 六、测试

- 定向: tests/unit/verify-csp-bundle.test.ts 18 passed / 0 failed。
- 全量: npx vitest run --coverage (日志 .tmp-build-logs/inc404-full-coverage.log, 结果见提交信息)。
- 门禁: tsc --noEmit -p tsconfig.node.json / vue-tsc --noEmit / eslint 触及文件 (见提交信息)。

## 七、Backlog 增量

- BL-404a: scripts/csp-verify.mjs (无头运行时验证) 接入 CI 需要 playwright chromium 安装步骤前置, 评估与
  e2e 步骤共享安装产物以省时长。
- BL-404b: ci.yml 其余 bash 内联块审计是否还有 inc-401/404 同类的平台语法/语义隐患 (sandbox-selfcheck 已用
  || echo 软失败兜底, 其余待逐项核对)。
- BL-404c: 覆盖率棘轮 —— inc-403 校准到 68 后, 随测试增长逐步上调回 70+ 的路线图。
