/**
 * IpcServer 打包安全守卫（v4.9，e2e 挖出来的真 bug）
 * ═══════════════════════════════════════════════════════════════
 * 【这个 bug 的实际后果】
 * `execution:mode:get/set` 两个 handler 内部用了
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
 * IpcServer.ts 里**不允许**对本地模块用动态 require。本地模块必须静态 import，
 * 让打包器把它打进 bundle。仅运行时外部依赖（node:fs / electron 等）例外。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const src = readFileSync(resolve(__dirname, '../../electron/core/IpcServer.ts'), 'utf8')

describe('IpcServer 打包安全', () => {
  it('不允许对本地相对路径模块用动态 require（打包后路径失效）', () => {
    // 匹配 require('./xxx') 或 require('../xxx') —— 本地模块
    // 去掉行注释与块注释后检查，避免被说明性注释误伤
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')

    const offenders: string[] = []
    const re = /require\(\s*['"]\.\.?\/[^'"]+['"]\s*\)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(code)) !== null) {
      // 记录行号便于定位
      const upto = code.slice(0, m.index)
      const line = upto.split('\n').length
      offenders.push(`L${line}: ${m[0]}`)
    }
    expect(offenders, `以下动态 require 打包后会失效，请改成静态 import：\n${offenders.join('\n')}`).toEqual([])
  })

  it('执行模式的两个 helper 必须是静态 import 的', () => {
    expect(src).toMatch(/^import\s*\{[^}]*normalizeExecutionMode[^}]*\}\s*from\s*'\.\.\/task\/TaskExecutionMode'/m)
    expect(src).toMatch(/^import\s*\{[^}]*isExecutionMode[^}]*\}\s*from\s*'\.\.\/task\/TaskExecutionMode'/m)
  })
})
