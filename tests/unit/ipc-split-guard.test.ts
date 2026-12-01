/**
 * IpcServer 拆分守卫（v4.10）
 * ═══════════════════════════════════════════════════════════════
 * 【背景】把 3424 行 / 216 个 handler 的 `registerHandlers()` 按域拆到
 * electron/ipc/ 下：dialog-backup / window / app-config …
 *
 * 【拆分最容易出的两类错，本守卫专门盯这两条】
 *   ① **漏注册**：代码搬到新文件了，但忘了在 IpcServer 里调用 registerXxxIpc
 *      → 该域所有 IPC 静默失效（前端调用得到 "No handler registered"）
 *   ② **重复注册**：原处没删干净，新处又注册一次
 *      → ipcMain 对同 channel 二次 handle 会抛错
 *
 * ① 只能靠"channel 总数对得上"来兜：拆分前后 renderer 能调用的 channel
 *   必须一个不少。所以这里把每个域文件里出现的 channel 名收集起来做核对。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'

const root = resolve(__dirname, '../..')
const ipcServerPath = join(root, 'electron/core/IpcServer.ts')
const ipcDir = join(root, 'electron/ipc')

const ipcServer = readFileSync(ipcServerPath, 'utf8')

/** 抽取某文件里所有 ipcMain.handle('x:y', ...) 的 channel 名 */
function channelsIn(src: string): string[] {
  const out: string[] = []
  const re = /ipcMain\.handle\(\s*['"]([^'"]+)['"]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) out.push(m[1])
  return out
}

const domainFiles = readdirSync(ipcDir)
  .filter((f) => f.endsWith('.ts') && f !== 'types.ts')
  .sort()

describe('IpcServer 拆分完整性', () => {
  it('ipc/ 目录下每个域都导出了 registerXxxIpc 且被 IpcServer 调用', () => {
    expect(domainFiles.length, '至少应有 3 个已拆域').toBeGreaterThanOrEqual(3)

    for (const f of domainFiles) {
      const src = readFileSync(join(ipcDir, f), 'utf8')
      const m = src.match(/export function (register\w+Ipc)\s*\(/)
      expect(m, `${f} 必须有 export function registerXxxIpc`).toBeTruthy()
      const fnName = m![1]

      // IpcServer 里必须 import 且调用它 —— 漏了就是整域静默失效
      expect(ipcServer, `IpcServer 未 import ${fnName}（来自 ${f}）`).toContain(fnName)
      const called = new RegExp(`${fnName}\\s*\\(`).test(
        ipcServer.replace(/^import[\s\S]*?;$/gm, ''),
      )
      expect(called, `IpcServer 未调用 ${fnName} —— 该域所有 handler 不会注册`).toBe(true)
    }
  })

  it('域模块不得 import IpcServer（避免循环依赖）', () => {
    for (const f of domainFiles) {
      const src = readFileSync(join(ipcDir, f), 'utf8')
      expect(src, `${f} 不得 import core/IpcServer`).not.toMatch(/from\s+['"][^'"]*core\/IpcServer['"]/)
    }
  })

  it('同一个 channel 不允许在两处注册（ipcMain 会抛重复 handler）', () => {
    const all = [
      ...channelsIn(ipcServer).map((c) => ({ c, where: 'IpcServer.ts' })),
      ...domainFiles.flatMap((f) =>
        channelsIn(readFileSync(join(ipcDir, f), 'utf8')).map((c) => ({ c, where: f })),
      ),
    ]
    const seen = new Map<string, string>()
    const dups: string[] = []
    for (const { c, where } of all) {
      if (seen.has(c)) dups.push(`${c}: ${seen.get(c)} ↔ ${where}`)
      else seen.set(c, where)
    }
    expect(dups, `重复注册的 channel：\n${dups.join('\n')}`).toEqual([])
  })

  it('核心 channel 一个都不能丢（回归清单）', () => {
    // 这些是 renderer 高频依赖的，拆分时必须全部还在
    const all = new Set([
      ...channelsIn(ipcServer),
      ...domainFiles.flatMap((f) => channelsIn(readFileSync(join(ipcDir, f), 'utf8'))),
    ])
    const mustHave = [
      'dialog:openFile', 'dialog:selectDirectory', 'dialog:saveFile',
      'backup:create', 'backup:list', 'backup:restore', 'backup:exportToFile',
      'window:minimize', 'window:maximize', 'window:close', 'window:hideToTray',
      'app:version', 'config:get', 'config:set', 'config:getAll',
      // 未拆的域也要在（防误删）
      'chat:message:send', 'execution:mode:get', 'execution:mode:set',
    ]
    const missing = mustHave.filter((c) => !all.has(c))
    expect(missing, `以下 channel 丢失：${missing.join(', ')}`).toEqual([])
  })

  it('IpcServer.ts 不再是巨型文件（拆分生效的量化证据）', () => {
    const lines = ipcServer.split(/\r?\n/).length
    // 拆前 3424 行；第一轮拆 3 域 → 3157；第二轮拆 skills → 2644。
    // 这个上限只许往下调，不许上调 —— 它是"拆分不许回潮"的刻度。
    expect(lines, `IpcServer.ts 仍有 ${lines} 行，拆分未生效或已回潮`).toBeLessThan(2700)
  })

  it('ipc/types.ts 提供 IpcContext 且两处一致', () => {
    expect(existsSync(join(ipcDir, 'types.ts'))).toBe(true)
    const t = readFileSync(join(ipcDir, 'types.ts'), 'utf8')
    expect(t).toMatch(/export interface IpcContext/)
    expect(t).toMatch(/log:\s*LogManager/)
    expect(t).toMatch(/novaBoot:/)
  })

  /**
   * skills 域是拆分中最大的单域（29 个 channel），且原来散在 IpcServer 的
   * 4 个不相邻片段里（383 / 982 / 2293 / 2631 附近）。批量搬迁最容易在这里
   * 漏掉一两块 —— 而漏掉的表现是"某个技能的按钮点了没反应"，
   * 很难联想到是拆分造成的。所以这里把 29 个 channel 名逐个钉死。
   */
  it('skills 域 29 个 channel 一个都不能少', () => {
    const src = readFileSync(join(ipcDir, 'skills.ts'), 'utf8')
    const expected = [
      'skills:list', 'skills:runUtilityTrial',
      'skills:hub:search', 'skills:hub:recommend', 'skills:hub:refresh',
      'skills:hub:sources:list', 'skills:hub:sources:add', 'skills:hub:sources:remove',
      'skills:hub:preview', 'skills:hub:install',
      'skills:trialGuidance', 'skills:judgeTrust',
      'skills:getEffectiveness', 'skills:getUtility',
      'skills:addCustomDir', 'skills:removeCustomDir', 'skills:getCustomDirs',
      'skills:getDirectoryPreview', 'skills:getStorageInfo',
      'skills:remove', 'skills:toggle', 'skills:reload',
      'skills:importFile', 'skills:importUrl', 'skills:importZip', 'skills:importFolder',
      'skills:merge-candidates', 'skills:perform-merge',
      'skills:clawhub:registry:list',
    ]
    const actual = new Set(channelsIn(src))
    const missing = expected.filter((c) => !actual.has(c))
    expect(missing, `skills 域缺少 channel：${missing.join(', ')}`).toEqual([])
    expect(actual.size, 'skills 域 channel 数应恰好 29').toBe(29)
  })

  /**
   * learning:* / insight:* 曾物理夹在 skills 代码中间。搬迁时必须留下，
   * 不能顺手带走 —— 它们属于各自领域。
   */
  it('夹在 skills 中间的 learning/insight 通道没有被误搬', () => {
    const skillsSrc = readFileSync(join(ipcDir, 'skills.ts'), 'utf8')
    const inSkills = channelsIn(skillsSrc).filter((c) => c.startsWith('learning:') || c.startsWith('insight:'))
    expect(inSkills, `这些通道不该出现在 skills 域：${inSkills.join(', ')}`).toEqual([])

    // 它们必须还在 IpcServer 里
    const all = new Set(channelsIn(ipcServer))
    for (const c of ['learning:recordAcceptance', 'learning:getAcceptance', 'insight:setPricing', 'insight:getPricing']) {
      expect(all.has(c), `${c} 在拆分中丢失了`).toBe(true)
    }
  })
})
