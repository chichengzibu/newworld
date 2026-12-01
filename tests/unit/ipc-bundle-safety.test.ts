/**
 * 打包安全守卫（v4.9 起，v4.10 拆分后扩展到全 electron/）
 * ═══════════════════════════════════════════════════════════════
 * 【这个 bug 的实际后果】
 * `execution:mode:get/set` 两个 handler 内部曾用
 *   require('../task/TaskExecutionMode')
 * 开发期（ts-node / vite dev）能跑通；**打包成 dist-electron/main.js 后
 * 那个相对路径已不存在** → handler 一调就抛：
 *   Cannot find module '../task/TaskExecutionMode'
 *
 * 后果不是"报个错"那么简单：
 *   ① 用户在设置页切「纯对话/执行」，前端乐观更新显示成功，实际从未落盘
 *   ② /goal 在纯对话下拦不住（因为模式读的是默认值 craft）
 *   ③ 这个状态从 v4.6 一直存在，**单测全绿**（单测走源码，不走 bundle）
 *      —— 只有 e2e 跑真实 bundle 才暴露
 *
 * 【本守卫锁什么】
 * electron/ 下**不允许**对本地模块用动态 require。本地模块必须静态 import，
 * 让打包器把它打进 bundle。仅运行时外部依赖（node:fs / electron 等）例外。
 *
 * 【v4.10 拆分后为什么扩大扫描范围】
 * 原守卫只看 IpcServer.ts。拆分后 handler 散到 electron/ipc/*.ts ——
 * 如果只盯一个文件，等于给其他 20 多个文件开了后门。
 * 现在递归扫 electron/ 全部 .ts。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve, relative } from 'node:path'

const electronRoot = resolve(__dirname, '../../electron')

/** 递归收集 electron/ 下的 .ts 文件 */
function collectTs(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) {
      if (name === 'node_modules') continue
      collectTs(p, out)
    } else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) {
      out.push(p)
    }
  }
  return out
}

const files = collectTs(electronRoot)

/** 去掉注释，避免说明性文字误伤 */
function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

describe('打包安全：本地模块禁止动态 require', () => {
  it('扫描范围覆盖整个 electron/（不只 IpcServer）', () => {
    expect(files.length, 'electron/ 下 .ts 文件数异常').toBeGreaterThan(50)
    const hasIpcDir = files.some((f) => f.includes('ipc') && f.endsWith('skills.ts'))
    expect(hasIpcDir, '扫描未覆盖 electron/ipc/').toBe(true)
  })

  it('不允许对本地相对路径模块用动态 require（打包后路径失效）', () => {
    const offenders: { file: string; line: number; text: string }[] = []
    const re = /require\(\s*['"]\.\.?\/[^'"]+['"]\s*\)/g

    for (const file of files) {
      const code = stripComments(readFileSync(file, 'utf8'))
      let m: RegExpExecArray | null
      re.lastIndex = 0
      while ((m = re.exec(code)) !== null) {
        const line = code.slice(0, m.index).split('\n').length
        offenders.push({ file: relative(electronRoot, file).replace(/\\/g, '/'), line, text: m[0] })
      }
    }

    /*
     * 【已清零】白名单现已为空。
     *
     * 历史：第六轮把扫描范围从 IpcServer.ts 扩到整个 electron/ 时，
     * 暴露出 8 处拆分前就存在的动态 require（GlobalShortcut ×3、
     * main.ts、PermissionConfig ×2、A5ComputerUse、D2PrimeScaffold）。
     * 第八轮已全部处理完：
     *   · GlobalShortcut ×3     → 静态 import WindowManager（无循环依赖，已验证）
     *   · main.ts ×1            → 静态 import WorkspacePolicy
     *   · A5ComputerUse / D2Prime → 静态 import SkillRuntime
     *   · PermissionConfig ×2   → 改用 vite define 注入的 __APP_VERSION__
     *                             （读 JSON 数据文件，不是 JS 模块，
     *                              静态 import 会把版本号固化进 bundle，
     *                              改用 define 效果一致且不依赖 resolveJsonModule）
     *
     * 现在这里是**零容忍**：任何新增都会立刻失败。
     * 如果将来真的遇到无法避免的情形（比如必须的循环依赖），
     * 在下面加条目时必须写清楚：为什么不能用 import、验证过什么。
     */
    const KNOWN_LEGACY: Array<[string, string]> = []
    const isKnown = (o: { file: string; text: string }) =>
      KNOWN_LEGACY.some(([f, mod]) => f === o.file && o.text === mod)

    const fresh = offenders.filter((o) => !isKnown(o))
    expect(
      fresh,
      `以下动态 require 打包后会失效，请改成静态 import：\n` +
        fresh.map((o) => `${o.file}:L${o.line}  ${o.text}`).join('\n'),
    ).toEqual([])

    // ipc/ 目录绝不允许出现（本次拆分产物必须干净）
    const ipcOffenders = offenders.filter((o) => o.file.startsWith('ipc/'))
    expect(
      ipcOffenders,
      `electron/ipc/ 下不允许动态 require：\n` +
        ipcOffenders.map((o) => `${o.file}:L${o.line}  ${o.text}`).join('\n'),
    ).toEqual([])
  })

  it('第八轮修复的六处必须保持静态 import（防止回退）', () => {
    const code = (f: string) => readFileSync(join(electronRoot, f), 'utf8')

    // ① GlobalShortcut：3 处 require('./WindowManager') → 顶部静态 import
    //    已验证 WindowManager 不引用 GlobalShortcut，无循环依赖
    const gs = code('core/GlobalShortcut.ts')
    expect(gs, 'GlobalShortcut 必须静态 import WindowManager').toMatch(
      /^import\s*\{\s*WindowManager\s*\}\s*from\s*'\.\/WindowManager'/m,
    )
    expect(stripComments(gs), 'GlobalShortcut 不应再有 require').not.toContain('require(')

    // ② main.ts：WorkspacePolicy 静态 import
    const main = code('main.ts')
    expect(main, 'main.ts 必须静态 import WorkspacePolicy').toMatch(
      /^import\s*\{\s*WorkspacePolicy\s*\}\s*from\s*'\.\/sandbox\/WorkspacePolicy'/m,
    )

    // ③ A5 / D2Prime：SkillRuntime 静态 import
    for (const f of ['skill/builtin/A5ComputerUse.ts', 'skill/builtin/D2PrimeScaffold.ts']) {
      expect(code(f), `${f} 必须静态 import SkillRuntime`).toMatch(
        /^import\s*\{\s*SkillRuntime\s*\}\s*from\s*'\.\.\/\.\.\/runtime\/skill\/SkillRuntime'/m,
      )
    }

    // ④ PermissionConfig：改用 __APP_VERSION__，且不再读 package.json
    const pc = stripComments(code('permissions/PermissionConfig.ts'))
    expect(pc, 'PermissionConfig 应使用 __APP_VERSION__').toContain('__APP_VERSION__')
    expect(pc, 'PermissionConfig 不应再 require package.json').not.toContain("require('../../package.json')")
  })

  it('__APP_VERSION__ 在主进程侧有类型声明（否则 tsc 报 TS2304）', () => {
    const dts = readFileSync(join(electronRoot, 'types/globals.d.ts'), 'utf8')
    expect(dts).toContain('declare const __APP_VERSION__: string')
  })

  it('主进程 vite 配置必须 define __APP_VERSION__（否则运行时是未定义标识符）', () => {
    const viteCfg = readFileSync(resolve(__dirname, '../../vite.config.mts'), 'utf8')
    // 主进程那段 electron([{ entry: 'electron/main.ts', vite: { define: {...} } }])
    expect(viteCfg, '主进程 vite 配置缺少 __APP_VERSION__ 注入').toMatch(
      /__APP_VERSION__:\s*JSON\.stringify/,
    )
  })

  it('执行模式的两个 helper 必须静态 import 且在 execution 域内', () => {
    const exPath = join(electronRoot, 'ipc/execution.ts')
    const src = readFileSync(exPath, 'utf8')
    expect(src, 'execution.ts 必须静态 import normalizeExecutionMode').toMatch(
      /^import\s*\{[^}]*normalizeExecutionMode[^}]*\}\s*from\s*'\.\.\/task\/TaskExecutionMode'/m,
    )
    expect(src, 'execution.ts 必须静态 import isExecutionMode').toMatch(
      /^import\s*\{[^}]*isExecutionMode[^}]*\}\s*from\s*'\.\.\/task\/TaskExecutionMode'/m,
    )
  })
})
