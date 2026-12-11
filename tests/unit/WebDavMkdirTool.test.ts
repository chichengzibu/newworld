/**
 * WebDavMkdirTool 测试（inc-61：云盘目录创建，confirm 门控）
 *
 * 【这个测试守的是什么】
 * create_webdav_folder 是 agent 工具环里的写操作（在云盘留下真实目录）：
 *   · 元数据必须声明 requiresPermission/sideEffect（ToolGate confirm 门控的依据）；
 *   · 参数校验在工具层拦截（缺 path 不触连接器）；
 *   · 薄适配层：verb/args 原样透传，结果如实格式化，绝不伪造创建成功；
 *   · 连接器失败（含「云盘未接入」与 405 目录已存在）如实透传。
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

import { WebDavMkdirTool, WebDavMkdirToolMetadata } from '../../electron/agent/tools/WebDavMkdirTool'

describe('WebDavMkdirTool', () => {
  const tool = new WebDavMkdirTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('元数据：写操作声明（权限门、副作用、connector 域）', () => {
    expect(WebDavMkdirToolMetadata.name).toBe('create_webdav_folder')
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

  it('创建成功：verb/args 透传（path trim），结果含完整路径', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: { path: '报告/2026', name: '2026' },
    })
    const r = await tool.execute({ path: '  报告/2026  ' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('已在云盘创建目录：')
    expect(r.result).toContain('报告/2026')
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'mkdir', args: { path: '报告/2026' } }, {})
  })

  it('连接器未接入失败如实透传', async () => {
    mocks.execute.mockResolvedValue({
      ok: false,
      error: '云盘未接入：无法执行 mkdir。配置 WebDAV 服务（服务器地址与账号）后即可读取目录与文本文件。',
    })
    const r = await tool.execute({ path: '报告' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('云盘未接入')
  })

  it('目录已存在（405）如实透传，不伪造成功', async () => {
    mocks.execute.mockResolvedValue({ ok: false, error: '创建云盘目录失败：WebDAV 服务器返回 HTTP 405：https://dav.example.com/dav/报告' })
    const r = await tool.execute({ path: '报告' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('405')
  })

  it('连接器失败无 error 字段 → 兜底文案', async () => {
    mocks.execute.mockResolvedValue({ ok: false })
    const r = await tool.execute({ path: '报告' })
    expect(r.ok).toBe(false)
    expect(r.error).toBe('云盘目录创建失败')
  })
})
