import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const WM = join(__dirname, '../../electron/core/WindowManager.ts')
const source = readFileSync(WM, 'utf-8')

describe('WindowManager focus/blur handlers removal', () => {
  it('source does not register focus handler with log.debug', () => {
    expect(source).not.toMatch(/this\.mainWindow\.on\(['"]focus['"][\s\S]{0,200}log\.debug/)
  })

  it('source does not register blur handler with log.debug', () => {
    expect(source).not.toMatch(/this\.mainWindow\.on\(['"]blur['"][\s\S]{0,200}log\.debug/)
  })

  it('source has a comment explaining the removal', () => {
    expect(source).toContain('focus/blur handlers 已被移除')
    expect(source).toContain('Vite HMR')
  })

  it('WindowManager still listens for maximize and closed events', () => {
    expect(source).toMatch(/this\.mainWindow\.on\(['"]maximize['"]/)
    expect(source).toMatch(/this\.mainWindow\.on\(['"]closed['"]/)
  })

  it('WindowManager retains sendMaximizeChange IPC bridge', () => {
    expect(source).toContain("send('window:onMaximizeChange'")
  })

  it('inc-407: NW_E2E_WINDOW_SIZE 钉住 e2e 初始窗口尺寸(仅 NW_E2E=1 生效, 非法格式 fail-open 告警)', () => {
    // 布局断言与 runner 虚拟屏解耦: ubuntu 钉 1280x800(scale=1), windows 钉 1000x700(scale<1, W1 探测器)
    expect(source).toMatch(/process\.env\.NW_E2E === '1' && process\.env\.NW_E2E_WINDOW_SIZE/)
    expect(source).toMatch(/\^\(\\d\{3,4\}\)x\(\\d\{3,4\}\)\$/)
    expect(source).toContain('NW_E2E_WINDOW_SIZE 格式非法')
  })

it('inc-406: 文档加载完成/导航后重施加内容缩放(创建时 setZoomFactor 对未加载文档不生效)', () => {
    // 根因: createMainWindow 里创建时的 applyContentScale() 会被静默丢弃
    // (最小复现: setZoomFactor 后 getZoomFactor 仍为 1)。窄屏下 M4-N 缩放永久
    // 丢失, #app(min-width:1280) 溢出视口 —— run 49460944913 windows e2e 5 败同根因。
    expect(source).toMatch(/webContents\.on\(['"]did-finish-load['"],\s*\(\)\s*=>\s*this\.applyContentScale\(\)/)
    expect(source).toMatch(/webContents\.on\(['"]did-navigate['"],\s*\(\)\s*=>\s*this\.applyContentScale\(\)/)
  })
})