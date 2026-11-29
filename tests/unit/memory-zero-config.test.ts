/**
 * 零配置记忆召回回归测试
 * ═══════════════════════════════════════════════════════════════
 * 背景 bug：项目已有中文 bigram 关键词召回(KeywordRetriever),零依赖可用，
 * 但 ChatManager 活跃链显式传 useKeyword:false 只走向量路；未配置 embedding 时
 * stub-deterministic 伪向量余弦过不了 0.7 阈值 → 召回恒空 → 用户感知"记忆没工作"。
 *
 * 修复：HermesAdapter.recall() 集中决策 —— stub 模式跳过向量路、强制关键词路。
 * 本文件锁住这个行为，防止调用方再次硬关关键词路导致回归。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getPath: () => process.cwd() + '/.smoke-tmp',
    getAppPath: () => process.cwd(),
    getVersion: () => '0.0.0',
    getName: () => 'newworld',
  },
  ipcMain: { handle: () => {}, on: () => {}, removeHandler: () => {} },
  BrowserWindow: class {},
  dialog: { showMessageBox: () => {}, showOpenDialog: () => {} },
  shell: { openExternal: () => {}, openPath: () => {} },
  globalShortcut: { register: () => true, unregister: () => {} },
  Menu: { buildFromTemplate: () => ({}), setApplicationMenu: () => {} },
  Tray: class { setToolTip() {} setContextMenu() {} on() {} },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
}))
vi.mock('electron-log', () => ({
  default: {
    info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

import { HermesAdapter } from '../../electron/hermes/HermesAdapter'
import type { Memory } from '../../electron/contracts/types'

const mem = (id: string, content: string): Memory =>
  ({ id, content, score: 50, createdAt: Date.now() } as Memory)

describe('零配置记忆召回（无 embedding 配置）', () => {
  it('stub 模式下即使调用方传 useKeyword:false + 高阈值，关键词召回仍生效', async () => {
    const adapter = HermesAdapter.getInstance()
    const tag = `zero-config-${process.pid}`
    await adapter.store(mem(tag, `${tag} 用户要求把 PDF 文档统一归档到专门文件夹`))

    // 模拟旧活跃链的最坏参数：关关键词、开向量、阈值 0.7（伪向量必过不了）
    const recalled = await adapter.recall(tag, {
      topK: 3,
      minScore: 0.7,
      useVector: true,
      useKeyword: false,
    })
    expect(recalled.some((m) => m.content.includes(tag))).toBe(true)
  })

  it('stub 模式跳过向量路：recall 不调用 embedText', async () => {
    const adapter = HermesAdapter.getInstance() as any
    const tag = `no-embed-call-${process.pid}`
    await adapter.store(mem(tag, `用户偏好 14 寸深色笔记本 ${tag}`))

    const embedSpy = vi.spyOn(adapter.embedder, 'embedText')
    try {
      await adapter.recall(`${tag} 深色笔记本`, { topK: 3, minScore: 0.7, useKeyword: false })
      expect(embedSpy).not.toHaveBeenCalled()
    } finally {
      embedSpy.mockRestore()
    }
  })

  it('stub 模式按关键词覆盖率排序，不是伪向量噪声', async () => {
    const adapter = HermesAdapter.getInstance()
    const tag = `rank-${process.pid}`
    await adapter.store(mem(`${tag}-strong`, `${tag} 用户要求把 PDF 文档统一归档到专门文件夹`))
    await adapter.store(mem(`${tag}-weak`, `今天天气适合出门散步 与工作无关`))

    const recalled = await adapter.recall(`${tag} PDF 文档 归档`, {
      topK: 3,
      minScore: 0.7,
      useKeyword: false,
    })
    expect(recalled.length).toBeGreaterThanOrEqual(1)
    expect(recalled[0].content).toContain('PDF 文档统一归档')
  })

  it('改写后的中文查询仍能召回（bigram 字面重叠，不要求原文完全一致）', async () => {
    const adapter = HermesAdapter.getInstance()
    const tag = `paraphrase-${process.pid}`
    await adapter.store(mem(tag, `${tag} 用户习惯把桌面上那些 PDF 文件归拢到一个目录里`))

    const recalled = await adapter.recall('文件怎么归类整理', {
      topK: 3,
      minScore: 0.7,
      useKeyword: false,
    })
    expect(recalled.some((m) => m.content.includes(tag))).toBe(true)
  })

  it('空记忆库零配置不报错', async () => {
    const adapter = HermesAdapter.getInstance()
    const recalled = await adapter.recall(`不存在的查询 ${process.pid}-${Date.now()}`, {
      topK: 3,
      minScore: 0.7,
      useKeyword: false,
    })
    expect(Array.isArray(recalled)).toBe(true)
  })
})
