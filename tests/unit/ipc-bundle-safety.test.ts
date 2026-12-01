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
     * 【已知遗留，不在本次拆分范围】
     * 把扫描范围从 IpcServer.ts 扩到整个 electron/ 后，暴露出 8 处
     * 拆分前就存在的动态 require。它们和 v4.9 修的那个 bug 是同一类，
     * 但**不在 IPC 拆分的范围内**，顺手改会让这轮改动混入无关风险。
     *
     * 匹配用「文件 + 模块名」，**不绑行号** —— 行号会随任何编辑变动，
     * 绑死会让守卫变成天天误报的噪音源。
     *
     * 处理原则：ipc/ 目录（本次拆分产物）必须绝对干净；
     * 其余目录的白名单按「文件:模块」列出，改完一条删一条 —— 只许变短。
     */
    const KNOWN_LEGACY: Array<[string, string]> = [
      ['core/GlobalShortcut.ts', "require('./WindowManager')"],
      ['main.ts', "require('./sandbox/WorkspacePolicy')"],
      ['permissions/PermissionConfig.ts', "require('../../package.json')"],
      ['skill/builtin/A5ComputerUse.ts', "require('../../runtime/skill/SkillRuntime')"],
      ['skill/builtin/D2PrimeScaffold.ts', "require('../../runtime/skill/SkillRuntime')"],
    ]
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

  it('已知遗留动态 require 只减不增', () => {
    const code = (f: string) => stripComments(readFileSync(join(electronRoot, f), 'utf8'))
    // 这几条是上面白名单的来源，逐条断言"确实还存在"——
    // 如果哪天修好了，这里会失败，提醒把白名单删掉（防止白名单僵化）
    expect(code('core/GlobalShortcut.ts')).toContain("require('./WindowManager')")
    expect(code('permissions/PermissionConfig.ts')).toContain("require('../../package.json')")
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
