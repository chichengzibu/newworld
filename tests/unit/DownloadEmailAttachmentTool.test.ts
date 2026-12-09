/**
 * DownloadEmailAttachmentTool 测试（inc-58：邮件附件下载落盘）
 *
 * 【这个测试守的是什么】
 * download_email_attachment 是 agent 工具环里「从邮箱取字节写进本地工作区」的写操作：
 *   · 元数据必须声明 requiresPermission/sideEffect（ToolGate confirm 门控的依据）；
 *   · 参数校验 + 路径词法校验在工具层前置拦截（越界目标不浪费一次 IMAP 拉取）；
 *   · 落盘真实写文件（父目录自动创建），结果如实报告文件名/路径/大小；
 *   · 目标已存在拒绝覆盖，不静默毁掉用户文件；
 *   · 连接器失败（含「邮件未接入」）与响应形状不符都如实失败，绝不伪造下载成功。
 *
 * EmailConnector 经模块级 mock 注入，全程无真实网络；落盘走 TEST_USER_DATA 真实目录。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
}))

vi.mock('../../electron/connector/EmailConnector', () => ({
  EmailConnector: class {
    execute = mocks.execute
  },
}))

import { DownloadEmailAttachmentTool, DownloadEmailAttachmentToolMetadata } from '../../electron/agent/tools/DownloadEmailAttachmentTool'

const WORKSPACE = path.join(TEST_USER_DATA, 'workspace')

describe('DownloadEmailAttachmentTool', () => {
  const tool = new DownloadEmailAttachmentTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('元数据：权限门、副作用、connector 域', () => {
    expect(DownloadEmailAttachmentToolMetadata.name).toBe('download_email_attachment')
    expect(tool.metadata.requiresPermission).toBe(true)
    expect(tool.metadata.sideEffect).toBe(true)
    expect(tool.metadata.domain).toBe('connector')
  })

  it('缺 uid / index / path 在工具层拦截，不触连接器', async () => {
    const noUid = await tool.execute({ index: 0, path: 'a.pdf' })
    expect(noUid.ok).toBe(false)
    expect(noUid.error).toContain('uid')
    const noIndex = await tool.execute({ uid: '101', path: 'a.pdf' })
    expect(noIndex.ok).toBe(false)
    expect(noIndex.error).toContain('index')
    const noPath = await tool.execute({ uid: '101', index: 0 })
    expect(noPath.ok).toBe(false)
    expect(noPath.error).toContain('path')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('路径越界（../ 逃逸）在工具层前置拦截，不触连接器', async () => {
    const r = await tool.execute({ uid: '101', index: 0, path: '../escape.pdf' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('工作区内')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform !== 'win32')('附件目标路径带 NTFS 交换数据流前置拦截，不触连接器（inc-100）', async () => {
    const rel = await tool.execute({ uid: '101', index: 0, path: 'invoice.pdf:payload' })
    expect(rel.ok).toBe(false)
    expect(rel.error).toContain('交换数据流')
    const abs = await tool.execute({ uid: '101', index: 0, path: path.join(WORKSPACE, 'x.pdf::$DATA') })
    expect(abs.ok).toBe(false)
    expect(abs.error).toContain('交换数据流')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('下载成功：verb/args 透传，真实落盘（父目录自动创建），结果如实', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        uid: '101',
        index: 0,
        filename: '报表.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: 1,
        bytes: Buffer.from('x'),
      },
    })
    const r = await tool.execute({ uid: '101', index: 0, path: 'test/报表.xlsx' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('已下载附件')
    expect(r.result).toContain('报表.xlsx')
    expect(r.result).toContain('test/报表.xlsx')
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'download_attachment', args: { uid: '101', index: 0 } }, {})
    const written = fs.readFileSync(path.join(WORKSPACE, 'test', '报表.xlsx'))
    expect(written.toString('utf8')).toBe('x')
  })

  it('目标已存在：拒绝覆盖，原文件保持不变', async () => {
    fs.writeFileSync(path.join(WORKSPACE, 'exists.pdf'), 'old')
    mocks.execute.mockResolvedValue({
      ok: true,
      data: { filename: 'exists.pdf', contentType: 'application/pdf', size: 3, bytes: Buffer.from('new') },
    })
    const r = await tool.execute({ uid: '101', index: 0, path: 'exists.pdf' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('已存在')
    expect(fs.readFileSync(path.join(WORKSPACE, 'exists.pdf'), 'utf8')).toBe('old')
  })

  it('连接器失败（邮件未接入）如实透传，不落盘', async () => {
    mocks.execute.mockResolvedValue({ ok: false, error: '邮件未接入：请先在设置中配置邮箱' })
    const r = await tool.execute({ uid: '101', index: 0, path: 'a.pdf' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('邮件未接入')
    expect(fs.existsSync(path.join(WORKSPACE, 'a.pdf'))).toBe(false)
  })

  it('响应缺少 bytes：形状不符如实失败，不猜结果', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { filename: 'a', size: 1 } })
    const r = await tool.execute({ uid: '101', index: 0, path: 'a.pdf' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('形状不符')
    expect(fs.existsSync(path.join(WORKSPACE, 'a.pdf'))).toBe(false)
  })
})
