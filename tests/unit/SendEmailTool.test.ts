/**
 * SendEmailTool 测试（inc-42）
 *
 * 【这个测试守的是什么】
 * send_email 是 agent 工具环里第一个邮件写操作：
 *   · 元数据必须声明 requiresPermission/sideEffect（ToolGate confirm 门控的依据）；
 *   · 参数校验在工具层拦截（缺 to/text 不触连接器，不浪费一次外连）；
 *   · 薄适配层：verb/args 原样透传，结果如实格式化，绝不伪造发送成功；
 *   · 连接器失败（含「邮件未接入」）如实透传。
 *   · inc-59 附件：工作区相对路径读文件 —— 越界/不存在/空文件/目录/超限都在工具层显式拦截，
 *     不触连接器；合法附件读成 {filename, contentType, bytes} 透传，结果如实报告附件清单。
 *
 * EmailConnector 经模块级 mock 注入，全程无真实网络；附件落盘走 TEST_USER_DATA 真实目录。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
}))

// importOriginal 透传真实模块：工具还从同模块引入 MAX_SEND_* 纪律常量（inc-59），
// 整体替换会让常量变成 undefined —— 只覆盖 EmailConnector 类本身。
vi.mock('../../electron/connector/EmailConnector', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    EmailConnector: class {
      execute = mocks.execute
    },
  }
})

import { SendEmailTool } from '../../electron/agent/tools/SendEmailTool'

const WORKSPACE = path.join(TEST_USER_DATA, 'workspace')

describe('SendEmailTool', () => {
  const tool = new SendEmailTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('元数据：写操作声明（权限门、有副作用、connector 域）', () => {
    expect(tool.metadata.name).toBe('send_email')
    expect(tool.metadata.requiresPermission).toBe(true)
    expect(tool.metadata.sideEffect).toBe(true)
    expect(tool.metadata.domain).toBe('connector')
  })

  it('缺 to 在工具层拦截，不触连接器', async () => {
    const r = await tool.execute({ text: '正文' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('to')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('缺 text / 全空白 text 在工具层拦截，不触连接器', async () => {
    const r1 = await tool.execute({ to: 'a@x.com' })
    expect(r1.ok).toBe(false)
    expect(r1.error).toContain('text')
    const r2 = await tool.execute({ to: 'a@x.com', text: '   ' })
    expect(r2.ok).toBe(false)
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('发送成功：verb/args 透传，结果含收件人与 Message-ID', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: { accepted: ['a@x.com', 'b@y.com'], messageId: '<abc@newworld>' },
    })
    const r = await tool.execute({ to: 'a@x.com, b@y.com', subject: '周报', text: '正文' })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'send_message', args: { to: 'a@x.com, b@y.com', subject: '周报', text: '正文' } },
      {},
    )
    expect(r.result).toContain('邮件已发送')
    expect(r.result).toContain('a@x.com, b@y.com')
    expect(r.result).toContain('<abc@newworld>')
  })

  it('to 参数 trim；subject 缺省空串', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { accepted: ['a@x.com'], messageId: '<x@newworld>' } })
    await tool.execute({ to: '  a@x.com  ', text: 'x' })
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'send_message', args: { to: 'a@x.com', subject: '', text: 'x' } },
      {},
    )
  })

  it('带 html 发送：非空 html 透传连接器 args，结果注明「含 HTML 正文」（inc-62）', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { accepted: ['a@x.com'], messageId: '<m1@newworld>' } })
    const r = await tool.execute({ to: 'a@x.com', subject: '周报', text: '纯文本', html: '<p>富文本</p>' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('含 HTML 正文')
    const call = mocks.execute.mock.calls[0][0] as { verb: string; args: Record<string, unknown> }
    expect(call.verb).toBe('send_message')
    expect(call.args.html).toBe('<p>富文本</p>')
    expect(call.args.text).toBe('纯文本')
  })

  it('html 为空串/非字符串 → 不透传（args 无 html 键），结果无 HTML 注记（inc-62）', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { accepted: ['a@x.com'], messageId: '<m2@newworld>' } })
    const r1 = await tool.execute({ to: 'a@x.com', text: 'x', html: '' })
    expect(r1.result).not.toContain('含 HTML 正文')
    expect((mocks.execute.mock.calls[0][0] as { args: Record<string, unknown> }).args).not.toHaveProperty('html')
    const r2 = await tool.execute({ to: 'a@x.com', text: 'x', html: 123 })
    expect(r2.result).not.toContain('含 HTML 正文')
    expect((mocks.execute.mock.calls[1][0] as { args: Record<string, unknown> }).args).not.toHaveProperty('html')
  })


  it('连接器未接入失败如实透传', async () => {
    mocks.execute.mockResolvedValue({
      ok: false,
      error: '邮件未接入：无法执行 send_message。请在设置中配置邮箱账号后重试。',
    })
    const r = await tool.execute({ to: 'a@x.com', text: 'x' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('邮件未接入')
  })

  it('连接器失败无 error 字段 → 兜底文案', async () => {
    mocks.execute.mockResolvedValue({ ok: false })
    const r = await tool.execute({ to: 'a@x.com', text: 'x' })
    expect(r.ok).toBe(false)
    expect(r.error).toBe('邮件发送失败')
  })


  it('带附件发送成功：工作区文件读成 {filename, contentType, bytes} 透传，结果如实报告（inc-59）', async () => {
    fs.mkdirSync(path.join(WORKSPACE, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(WORKSPACE, 'sub', '报告.txt'), '报表内容')
    mocks.execute.mockResolvedValue({ ok: true, data: { accepted: ['a@x.com'], messageId: '<m1@newworld>' } })
    const r = await tool.execute({ to: 'a@x.com', text: '请查收', attachments: ['sub/报告.txt'] })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('附件 1 个')
    expect(r.result).toContain('报告.txt')
    const call = mocks.execute.mock.calls[0][0] as { verb: string; args: Record<string, unknown> }
    expect(call.verb).toBe('send_message')
    expect(call.args.attachments).toEqual([
      { filename: '报告.txt', contentType: 'text/plain; charset=utf-8', bytes: Buffer.from('报表内容', 'utf8') },
    ])
  })

  it('附件路径越界（../ 逃逸）在工具层拦截，不触连接器', async () => {
    const r = await tool.execute({ to: 'a@x.com', text: 'x', attachments: ['../escape.txt'] })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('工作区内')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform !== 'win32')('附件路径带 NTFS 交换数据流(:stream)在工具层拦截，不触连接器（inc-100）', async () => {
    const r = await tool.execute({ to: 'a@x.com', text: 'x', attachments: ['report.xlsx:payload'] })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('交换数据流')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('附件不存在 / 空文件 / 目录 / 超限都在工具层显式拦截，不触连接器', async () => {
    fs.writeFileSync(path.join(WORKSPACE, 'empty.txt'), '')
    fs.mkdirSync(path.join(WORKSPACE, 'adir'), { recursive: true })
    fs.writeFileSync(path.join(WORKSPACE, 'big.bin'), Buffer.alloc(8 * 1024 * 1024 + 1))
    const missing = await tool.execute({ to: 'a@x.com', text: 'x', attachments: ['nope.txt'] })
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('不存在')
    const empty = await tool.execute({ to: 'a@x.com', text: 'x', attachments: ['empty.txt'] })
    expect(empty.ok).toBe(false)
    expect(empty.error).toContain('空文件')
    const dir = await tool.execute({ to: 'a@x.com', text: 'x', attachments: ['adir'] })
    expect(dir.ok).toBe(false)
    expect(dir.error).toContain('不是文件')
    const big = await tool.execute({ to: 'a@x.com', text: 'x', attachments: ['big.bin'] })
    expect(big.ok).toBe(false)
    expect(big.error).toContain('大小上限')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('附件数量超上限（>5 个）/ 非字符串元素 / 非数组 → 工具层拦截，不触连接器', async () => {
    const many = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt']
    const r1 = await tool.execute({ to: 'a@x.com', text: 'x', attachments: many })
    expect(r1.ok).toBe(false)
    expect(r1.error).toContain('数量超过上限')
    const r2 = await tool.execute({ to: 'a@x.com', text: 'x', attachments: [123] })
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('字符串')
    const r3 = await tool.execute({ to: 'a@x.com', text: 'x', attachments: 'not-array' })
    expect(r3.ok).toBe(false)
    expect(r3.error).toContain('数组')
    expect(mocks.execute).not.toHaveBeenCalled()
  })
})
