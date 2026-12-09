/**
 * WebDavWriteTool 测试（inc-47）
 *
 * 【这个测试守的是什么】
 * write_webdav_file 是 agent 工具环里第一个云盘写操作：
 *   · 元数据必须声明 requiresPermission/sideEffect（ToolGate confirm 门控的依据）；
 *   · 参数校验在工具层拦截（缺 path/text 不触连接器，不浪费一次外连）；
 *   · 薄适配层：verb/args 原样透传，结果如实格式化，绝不伪造上传成功；
 *   · 连接器失败（含「云盘未接入」）如实透传。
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

import { WebDavWriteTool } from '../../electron/agent/tools/WebDavWriteTool'

describe('WebDavWriteTool', () => {
  const tool = new WebDavWriteTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('元数据：写操作声明（权限门、有副作用、connector 域）', () => {
    expect(tool.metadata.name).toBe('write_webdav_file')
    expect(tool.metadata.requiresPermission).toBe(true)
    expect(tool.metadata.sideEffect).toBe(true)
    expect(tool.metadata.domain).toBe('connector')
  })

  it('缺 path 在工具层拦截，不触连接器', async () => {
    const r = await tool.execute({ text: '正文' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('path')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('缺 text 在工具层拦截，不触连接器', async () => {
    const r = await tool.execute({ path: 'a.txt' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('text')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('上传成功：verb/args 透传，结果含路径与字节数', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { path: '报告/周报.txt', size: 12 } })
    const r = await tool.execute({ path: '报告/周报.txt', text: '周报正文' })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'upload_file', args: { path: '报告/周报.txt', text: '周报正文' } },
      {},
    )
    expect(r.result).toContain('已上传到云盘')
    expect(r.result).toContain('报告/周报.txt')
    expect(r.result).toContain('12 字节')
  })

  it('path trim；contentType 缺省不传', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { path: 'a.txt', size: 1 } })
    await tool.execute({ path: '  a.txt  ', text: 'x' })
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'upload_file', args: { path: 'a.txt', text: 'x' } },
      {},
    )
  })

  it('contentType 透传', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { path: 'a.txt', size: 1 } })
    await tool.execute({ path: 'a.txt', text: 'x', contentType: 'text/plain' })
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'upload_file', args: { path: 'a.txt', text: 'x', contentType: 'text/plain' } },
      {},
    )
  })

  it('连接器未接入失败如实透传', async () => {
    mocks.execute.mockResolvedValue({
      ok: false,
      error: '云盘未接入：无法执行 upload_file。配置 WebDAV 服务（服务器地址与账号）后即可使用。',
    })
    const r = await tool.execute({ path: 'a.txt', text: 'x' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('云盘未接入')
  })

  it('连接器失败无 error 字段 → 兜底文案', async () => {
    mocks.execute.mockResolvedValue({ ok: false })
    const r = await tool.execute({ path: 'a.txt', text: 'x' })
    expect(r.ok).toBe(false)
    expect(r.error).toBe('云盘文件上传失败')
  })
})
