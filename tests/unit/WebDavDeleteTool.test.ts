/**
 * WebDavDeleteTool 测试（inc-60：云盘删除，confirm 门控）
 *
 * 【这个测试守的是什么】
 * delete_webdav_file 是 agent 工具环里迄今最危险的写操作（删除不可恢复）：
 *   · 元数据必须声明 requiresPermission/sideEffect（ToolGate confirm 门控的依据）；
 *   · 参数校验在工具层拦截（缺 path 不触连接器）；
 *   · 薄适配层：verb/args 原样透传，结果如实格式化，绝不伪造删除成功；
 *   · 连接器失败（含「云盘未接入」与目录拒绝）如实透传。
 *
 * WebDavConnector 经模块级 mock 注入，全程无真实网络。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
}))

vi.mock('../../electron/connector/WebDavConnector', () => ({
  WebDavConnector: class {
    execute = mocks.execute
  },
}))

import { WebDavDeleteTool, WebDavDeleteToolMetadata } from '../../electron/agent/tools/WebDavDeleteTool'

describe('WebDavDeleteTool', () => {
  const tool = new WebDavDeleteTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('元数据：高危写操作声明（权限门、副作用、connector 域）', () => {
    expect(WebDavDeleteToolMetadata.name).toBe('delete_webdav_file')
    expect(tool.metadata.requiresPermission).toBe(true)
    expect(tool.metadata.sideEffect).toBe(true)
    expect(tool.metadata.domain).toBe('connector')
  })

  it('缺 path 在工具层拦截，不触连接器', async () => {
    const r = await tool.execute({})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('path')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('删除成功：verb/args 透传（path trim），结果含完整路径', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: { path: '报告/旧周报.txt', name: '旧周报.txt' },
    })
    const r = await tool.execute({ path: '  报告/旧周报.txt  ' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('已删除云盘文件：')
    expect(r.result).toContain('报告/旧周报.txt')
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'delete_file', args: { path: '报告/旧周报.txt' } }, {})
  })

  it('连接器未接入失败如实透传', async () => {
    mocks.execute.mockResolvedValue({
      ok: false,
      error: '云盘未接入：无法执行 delete_file。配置 WebDAV 服务（服务器地址与账号）后即可读取目录与文本文件。',
    })
    const r = await tool.execute({ path: 'a.txt' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('云盘未接入')
  })

  it('目录拒绝如实透传（v1 仅文件）', async () => {
    mocks.execute.mockResolvedValue({ ok: false, error: '不支持删除目录（v1 仅支持删除文件）：报告' })
    const r = await tool.execute({ path: '报告' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('不支持删除目录')
  })

  it('连接器失败无 error 字段 → 兜底文案', async () => {
    mocks.execute.mockResolvedValue({ ok: false })
    const r = await tool.execute({ path: 'a.txt' })
    expect(r.ok).toBe(false)
    expect(r.error).toBe('云盘文件删除失败')
  })
})
