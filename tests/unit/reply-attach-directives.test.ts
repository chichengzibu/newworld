import { describe, it, expect } from 'vitest'
import { parseAttachDirectives, ATTACH_TAG_MAX_PATH_LENGTH } from '../../electron/channel/ReplyAttachDirectives'

/**
 * inc-326: 附件指令标签解析单元测试 —— openclaw rich-output-protocol 指令纪律等价。
 * 围栏不消费 / 畸形原样 / 去重保序 / 边界修剪。
 */
describe('inc-326: parseAttachDirectives', () => {
  it('无标签 → 恒等返回', () => {
    expect(parseAttachDirectives('普通回复')).toEqual({ text: '普通回复', paths: [] })
    expect(parseAttachDirectives('')).toEqual({ text: '', paths: [] })
  })

  it('单标签 → 剥离 + 路径捕获', () => {
    const r = parseAttachDirectives('文件已备好 [[attach:/tmp/a.png]] 请查收')
    expect(r.text).toBe('文件已备好  请查收')
    expect(r.paths).toEqual(['/tmp/a.png'])
  })

  it('多标签 → 全捕获 + 去重保序; 路径 trim', () => {
    const r = parseAttachDirectives('[[attach:/a.png]] 和 [[attach: /b.png ]] 再来 [[attach:/a.png]]')
    expect(r.paths).toEqual(['/a.png', '/b.png'])
  })

  it('畸形标签原样保留(未闭合/路径含右括号/空路径)', () => {
    expect(parseAttachDirectives('[[attach:/a.png').paths).toEqual([])
    expect(parseAttachDirectives('[[attach:/a]b.png]]').paths).toEqual([])
    expect(parseAttachDirectives('[[attach:]]').paths).toEqual([])
  })

  it('围栏代码块内不消费(模型讲解语法不误发), 围栏外照常', () => {
    const input = ['示例:', '```', '[[attach:/inside.png]]', '```', '真附件 [[attach:/out.png]]'].join(String.fromCharCode(10))
    const r = parseAttachDirectives(input)
    expect(r.paths).toEqual(['/out.png'])
    expect(r.text).toContain('[[attach:/inside.png]]')
    expect(r.text).not.toContain('[[attach:/out.png]]')
  })

  it('超长路径(> 1024 码元)视为畸形不消费', () => {
    const long = 'x'.repeat(ATTACH_TAG_MAX_PATH_LENGTH + 1)
    expect(parseAttachDirectives('[[attach:' + long + ']]').paths).toEqual([])
  })

  it('边界修剪: 仅标签行剥离后不留空壳正文', () => {
    const r = parseAttachDirectives(String.fromCharCode(10) + '[[attach:/a.png]]' + String.fromCharCode(10) + '  ')
    expect(r.text).toBe('')
    expect(r.paths).toEqual(['/a.png'])
  })
})
