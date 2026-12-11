import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
}))

vi.mock('../../electron/connector/WebDavConnector', () => ({
  WebDavConnector: class {
    execute = mocks.execute
  },
}))

import { WebDavFilesTool, WebDavFileTool } from '../../electron/agent/tools/WebDavReadTool'

describe('WebDavReadTool', () => {
  const filesTool = new WebDavFilesTool()
  const fileTool = new WebDavFileTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('元数据：两个工具都是只读声明（免权限门、无副作用、connector 域）', () => {
    expect(filesTool.metadata.name).toBe('read_webdav_files')
    expect(fileTool.metadata.name).toBe('read_webdav_file')
    for (const tool of [filesTool, fileTool]) {
      expect(tool.metadata.requiresPermission).toBe(false)
      expect(tool.metadata.sideEffect).toBe(false)
      expect(tool.metadata.domain).toBe('connector')
    }
  })

  it('read_webdav_file 缺 path 在工具层拦截', async () => {
    const r = await fileTool.execute({})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('path')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('list：path 透传，目录优先条目与 truncated 如实格式化', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        folder: '方案',
        count: 3,
        truncated: true,
        entries: [
          { name: '子目录', path: '方案/子目录', isCollection: true },
          { name: '周报.docx', path: '方案/周报.docx', isCollection: false, size: 2048 },
        ],
      },
    })
    const r = await filesTool.execute({ path: '方案' })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'list_files', args: { path: '方案' } },
      {},
    )
    expect(r.result).toContain('云盘目录「方案」')
    expect(r.result).toContain('共 3 项，仅显示前 2 项')
    expect(r.result).toContain('- [夹] 方案/子目录')
    expect(r.result).toContain('- [文] 方案/周报.docx（2048 B）')
  })

  it('list：空目录如实提示（folder 缺省显示根目录）', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { folder: '', count: 0, truncated: false, entries: [] } })
    const r = await filesTool.execute({})
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'list_files', args: {} }, {})
    expect(r.result).toContain('云盘目录「根目录」为空')
  })

  it('read_file：路径/大小/正文格式化', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: { path: '方案/周报.docx', size: 42, text: '本周进展：完成连接器只读 v1。' },
    })
    const r = await fileTool.execute({ path: '方案/周报.docx' })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'read_file', args: { path: '方案/周报.docx' } },
      {},
    )
    expect(r.result).toContain('云盘文件「方案/周报.docx」（42 B）')
    expect(r.result).toContain('本周进展：完成连接器只读 v1。')
  })

  it('连接器未接入失败如实透传', async () => {
    mocks.execute.mockResolvedValue({
      ok: false,
      error: '云盘未接入：无法执行 list_files。配置 WebDAV 服务（服务器地址与账号）后即可读取目录与文本文件。',
    })
    const r = await filesTool.execute({})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('云盘未接入')
  })
})
