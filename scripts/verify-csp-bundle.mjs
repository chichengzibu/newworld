// CSP 加固静态验证门禁 (inc-404): 指令级语义断言, 跨平台 node 实现
//
// 替代原 ci.yml 内联 bash grep 方案。原方案两处语义错误(run 49443797561 ubuntu/macos 同挂此步,
// 而 vitest/覆盖率/smoke 全绿):
//   1) grep 全文匹配: index.html 的 CSP 说明注释含 "unsafe-eval"/"unsafe-inline" 字面文本,
//      vite 构建保留 HTML 注释 → 误报 CSP 加固回退;
//   2) CSP meta 有意保留 style-src 'unsafe-inline' (Element Plus 动态样式注入 + boot-splash
//      内联样式, 见 index.html 设计注释), grep "unsafe-inline" 恒误报。
//
// 新语义 (只解析 CSP meta 的指令, 注释与其余文本不参与):
//   - script-src 严格等于 'self' (放宽需显式再校准门禁, 单向棘轮)
//   - 任何指令不得含 'unsafe-eval' (i18n 必须走 AST 预编译管线, 见 ADR-0001/0002)
//   - style-src 含 'unsafe-inline' 为文档化例外, 不报错
//   - element-plus 5 个关键图标组件名必须出现在 dist/assets/index-*.js (与原 grep 语义一致)
//
// 运行时行为验证(EvalError/CSP violation/i18n 渲染)由 scripts/csp-verify.mjs 无头浏览器方案
// 另行承担, 本脚本只做构建产物的静态门禁, 两者互补不重复。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * element-plus 关键图标组件名 (vite 重命名 import 但组件 name 属性保留原始字符串)。
 * 【inc-404】HomeFilled → House: 门禁清单是 UI 重构前残留, src/ 全树无 HomeFilled 引用
 * (注册中心 src/icons/runtimeIcons.ts 使用 House), 旧清单要求应用未使用的图标属门禁自身错误。
 * 防再残留: tests/unit/verify-csp-bundle.test.ts 有守卫用例断言清单内每个图标都真实存在于 runtimeIcons.ts。
 */
export const CRITICAL_ICONS = ['ChatDotRound', 'House', 'Setting', 'Box', 'Cpu'];

/** script-src 基线: 严格 'self'。放宽必须显式修改此常量并在门禁评审中再校准。 */
export const REQUIRED_SCRIPT_SRC = ["'self'"];

/**
 * 从 HTML 中解析 CSP meta 的 content。只认 http-equiv=Content-Security-Policy 的 meta 标签,
 * 大小写与引号风格不敏感; 找不到返回 null。
 */
export function parseCspMeta(html) {
  const metas = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metas) {
    const equiv = tag.match(/http-equiv\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!equiv) continue;
    const equivValue = (equiv[2] ?? equiv[3] ?? equiv[4] ?? '').trim().toLowerCase();
    if (equivValue !== 'content-security-policy') continue;
    const content = tag.match(/\bcontent\s*=\s*"([^"]*)"/i) || tag.match(/\bcontent\s*=\s*'([^']*)'/i);
    return content ? content[1] : null;
  }
  return null;
}

/**
 * 把 CSP 策略文本解析为 指令名(小写) → 源列表 的有序 Map。
 * 例: "default-src 'self'; script-src 'self'" → Map{default-src=>["'self'"], script-src=>["'self'"]}
 */
export function parseDirectives(policy) {
  const map = new Map();
  for (const part of String(policy).split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...sources] = trimmed.split(/\s+/);
    map.set(name.toLowerCase(), sources);
  }
  return map;
}

/**
 * CSP 策略语义断言。返回错误列表(空数组 = 通过):
 *   - meta 缺失或 content 为空
 *   - 任一指令含 'unsafe-eval'
 *   - script-src 缺失或源集合与基线 REQUIRED_SCRIPT_SRC 不一致(含 unsafe-inline/通配/额外源)
 * style-src 的 'unsafe-inline' 为文档化例外, 不在此列。
 */
export function verifyCspPolicy(policy) {
  const errors = [];
  if (!policy || !policy.trim()) {
    errors.push('dist/index.html 缺少 CSP meta(或 content 为空) — CSP 加固回退');
    return errors;
  }
  const directives = parseDirectives(policy);
  for (const [name, sources] of directives) {
    if (sources.includes("'unsafe-eval'")) {
      errors.push(`策略指令 ${name} 含 'unsafe-eval' (CSP 加固回退, i18n 必须走 AST 预编译管线)`);
    }
  }
  const scriptSrc = directives.get('script-src');
  if (!scriptSrc) {
    errors.push("策略缺少 script-src 指令 (基线要求 script-src 'self')");
  } else {
    const actual = scriptSrc.join(' ');
    const expected = REQUIRED_SCRIPT_SRC.join(' ');
    if (actual !== expected) {
      errors.push(`script-src 基线漂移: 期望 "${expected}" 实际 "${actual}" (放宽需显式再校准门禁)`);
    }
  }
  return errors;
}

/**
 * element-plus 关键图标 bundle 检查 (与原 bash grep 语义一致):
 * dist/assets/index-*.js 入口 chunk 中必须出现全部 CRITICAL_ICONS 组件名。
 */
export function verifyBundledIcons(distDir, icons = CRITICAL_ICONS) {
  const assetsDir = path.join(distDir, 'assets');
  if (!fs.existsSync(assetsDir)) return [`dist/assets 目录不存在: ${assetsDir}`];
  const entryFiles = fs.readdirSync(assetsDir).filter((f) => /^index-.*\.js$/.test(f));
  if (entryFiles.length === 0) return ['未找到 dist/assets/index-*.js 入口 chunk'];
  let bundle = '';
  for (const f of entryFiles) bundle += fs.readFileSync(path.join(assetsDir, f), 'utf8');
  const errors = [];
  for (const icon of icons) {
    if (!bundle.includes(icon)) errors.push(`main bundle missing icon component: ${icon}`);
  }
  return errors;
}

function main() {
  const distDir = path.resolve(process.cwd(), 'dist');
  const htmlPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(htmlPath)) {
    console.error('❌ dist/index.html 不存在 (先运行 npm run build)');
    process.exit(1);
  }
  const html = fs.readFileSync(htmlPath, 'utf8');
  const policy = parseCspMeta(html);
  const errors = [...verifyCspPolicy(policy), ...verifyBundledIcons(distDir)];
  if (errors.length > 0) {
    for (const e of errors) console.error('❌ ' + e);
    process.exit(1);
  }
  console.log("✅ Build artifacts: CSP script-src strictly 'self' (no unsafe-eval anywhere) + 5 critical icons bundled");
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) main();
