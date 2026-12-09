/**
 * IPC channel registry 守卫(v1:insight 域,P1-10)。
 *
 * 盯的是三方一致性:registry 常量 ↔ handler 注册 ↔ preload 通道字面量。
 * schema 键集穷尽由 channelRegistry.ts 内的编译期断言负责(tsc 覆盖
 * electron/**),这里只做运行时核对;测试文件本身不在 tsc 范围内,
 * 故类型级断言不放这里。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { insightChannels } from '../../electron/ipc/channelRegistry'

const root = resolve(__dirname, '../..')
const preloadSrc = readFileSync(join(root, 'electron/preload/channels.ts'), 'utf8')
const insightSrc = readFileSync(join(root, 'electron/ipc/insight.ts'), 'utf8')

describe('IPC channel registry(insight 域 v1)', () => {
  it('通道值唯一、共 13 个且都在 insight: 前缀下', () => {
    const values = Object.values(insightChannels)
    expect(new Set(values).size).toBe(values.length)
    expect(values).toHaveLength(13)
    expect(values.every((channel) => channel.startsWith('insight:'))).toBe(true)
  })

  it('每个通道都在 preload IpcChannels 里有对应字面量', () => {
    for (const channel of Object.values(insightChannels)) {
      expect(preloadSrc, `preload 缺少通道 ${channel}`).toContain(`'${channel}'`)
    }
  })

  it('insight.ts 的 handler 全部走 registry 常量,无残留字符串字面量', () => {
    const referenced = new Set<string>()
    const refRe = /insightChannels\.(\w+)/g
    let m: RegExpExecArray | null
    while ((m = refRe.exec(insightSrc)) !== null) referenced.add(m[1])
    expect(referenced).toEqual(new Set(Object.keys(insightChannels)))

    // 注册处不再有 insight: 字符串字面量(注释里的提及不算)
    const handleRe = /ipcMain\.handle\(\s*['"]insight:/g
    expect(insightSrc.match(handleRe) ?? []).toHaveLength(0)
  })

  it('registry 通道集与 preload 的 insight 通道集双向一致', () => {
    // 只认「常量定义行」里的字面量,避免注释/文案误报;不依赖块内顺序
    const lineRe = /^\s*[A-Z_]+:\s*'(insight:[^']+)'/gm
    const preloadChannels = new Set<string>()
    let m: RegExpExecArray | null
    while ((m = lineRe.exec(preloadSrc)) !== null) preloadChannels.add(m[1])
    expect(preloadChannels.size).toBeGreaterThan(0)

    const registryChannels = new Set<string>(Object.values(insightChannels))
    expect(preloadChannels).toEqual(registryChannels)
  })
})