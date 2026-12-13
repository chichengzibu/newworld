/**
 * IM 真连通 · ReplyDirectives 单测(inc-286 手动回复标签消费面)
 *
 * openclaw rich-output-protocol 回复指令标签融合等价:
 *  - [[reply_to_current]] / [[reply_to:<id>]] 格式良好标签被消费, 畸形原样保留
 *  - 代码区域(围栏块/内联代码段)内标签不消费
 *  - 多显式标签并存后者胜; 显式参照优先于 current
 *  - id 消毒(控制字符/方括号剥离, 256 码元截断, 空 → 无参照)
 *  - 剥离后间隙闭合(独立标签行 → 空行)与消息边界修剪
 */
import { describe, it, expect } from 'vitest'
import { parseReplyDirectives } from '../../electron/channel/ReplyDirectives'

describe('RD-1: reply_to_current', () => {
  it('[[reply_to_current]] → 消费, replyToCurrent true, 文本空', () => {
    const result = parseReplyDirectives('[[reply_to_current]]')
    expect(result.hasReplyTag).toBe(true)
    expect(result.replyToCurrent).toBe(true)
    expect(result.replyToExplicitId).toBeUndefined()
    expect(result.text).toBe('')
  })

  it('标签 + 正文 → 正文保留, 标签剥离', () => {
    const result = parseReplyDirectives('[[reply_to_current]]你好')
    expect(result.text).toBe('你好')
    expect(result.replyToCurrent).toBe(true)
  })

  it('空白容忍: [[ reply_to_current ]] 与首尾空白', () => {
    expect(parseReplyDirectives('[[ reply_to_current ]]').replyToCurrent).toBe(true)
    expect(parseReplyDirectives('  [[reply_to_current]]  ').text).toBe('')
  })

  it('独立标签行 → 退化为空行(段落结构保留)', () => {
    const result = parseReplyDirectives('第一行\n[[reply_to_current]]\n第三行')
    expect(result.text).toBe('第一行\n\n第三行')
    expect(result.replyToCurrent).toBe(true)
  })

  it('前导标签行 → 前导空行被修剪', () => {
    expect(parseReplyDirectives('[[reply_to_current]]\n回复').text).toBe('回复')
  })

  it('行内标签两侧空格 → 间隙闭合为单空格', () => {
    expect(parseReplyDirectives('Hello [[reply_to_current]] world').text).toBe('Hello world')
  })

  it('行内标签紧邻文字 → 补单空格避免粘连', () => {
    expect(parseReplyDirectives('Hello[[reply_to_current]]world').text).toBe('Hello world')
  })

  it('尾随标签 → 尾部修剪', () => {
    expect(parseReplyDirectives('回复[[reply_to_current]]').text).toBe('回复')
  })
})

describe('RD-2: 显式 id', () => {
  it('[[reply_to:abc123]]正文 → id 消费, 正文保留', () => {
    const result = parseReplyDirectives('[[reply_to:abc123]]正文')
    expect(result.replyToExplicitId).toBe('abc123')
    expect(result.text).toBe('正文')
    expect(result.hasReplyTag).toBe(true)
  })

  it('id 内空白修剪: [[reply_to: abc ]]', () => {
    expect(parseReplyDirectives('[[reply_to: abc ]]').replyToExplicitId).toBe('abc')
  })

  it('空 id [[reply_to:]] → 消费但无参照', () => {
    const result = parseReplyDirectives('[[reply_to:]]')
    expect(result.hasReplyTag).toBe(true)
    expect(result.replyToExplicitId).toBeUndefined()
    expect(result.replyToCurrent).toBe(false)
    expect(result.text).toBe('')
  })

  it('id 内含换行 → 畸形, 原样保留', () => {
    const raw = '[[reply_to:a\nb]]'
    const result = parseReplyDirectives(raw)
    expect(result.hasReplyTag).toBe(false)
    expect(result.text).toBe(raw)
  })

  it('多显式标签 → 后者胜(LAST WINS)', () => {
    const result = parseReplyDirectives('[[reply_to:a]][[reply_to:b]]正文')
    expect(result.replyToExplicitId).toBe('b')
  })

  it('current + 显式并存 → 显式参照优先(replyToCurrent 仍 true)', () => {
    const result = parseReplyDirectives('[[reply_to_current]][[reply_to:x]]')
    expect(result.replyToCurrent).toBe(true)
    expect(result.replyToExplicitId).toBe('x')
  })
})

describe('RD-3: 畸形与字面保留', () => {
  it('缺 ]] 或头不匹配 → 原样保留', () => {
    const malformed = ['[[reply_to_current]', '[[reply_to:abc]', '[[reply_to]', '[[unknown]]', '[[', '[[reply_to_current]x', '[[reply_to:']
    for (const raw of malformed) {
      const result = parseReplyDirectives(raw)
      expect(result.hasReplyTag).toBe(false)
      expect(result.text).toBe(raw)
    }
  })

  it('无 [[ 标记 → 恒等(不做边界修剪)', () => {
    const result = parseReplyDirectives('  普通回复  ')
    expect(result.text).toBe('  普通回复  ')
    expect(result.hasReplyTag).toBe(false)
    expect(result.replyToCurrent).toBe(false)
  })

  it('空串 → 空串', () => {
    const result = parseReplyDirectives('')
    expect(result.text).toBe('')
    expect(result.hasReplyTag).toBe(false)
  })
})

describe('RD-4: 代码区域内标签原样保留', () => {
  it('反引号围栏块 → 原样保留', () => {
    const raw = '示例:\n```\n[[reply_to_current]]\n```\n完毕'
    const result = parseReplyDirectives(raw)
    expect(result.hasReplyTag).toBe(false)
    expect(result.text).toBe(raw)
  })

  it('波浪号围栏 ~~~ → 原样保留', () => {
    const raw = '~~~\n[[reply_to:abc]]\n~~~'
    const result = parseReplyDirectives(raw)
    expect(result.hasReplyTag).toBe(false)
    expect(result.text).toBe(raw)
  })

  it('未闭合围栏 → 代码至文末, 原样保留', () => {
    const raw = '```\n[[reply_to_current]]'
    const result = parseReplyDirectives(raw)
    expect(result.hasReplyTag).toBe(false)
    expect(result.text).toBe(raw)
  })

  it('内联代码段 → 原样保留', () => {
    const raw = '示例 `[[reply_to_current]]` 结束'
    const result = parseReplyDirectives(raw)
    expect(result.hasReplyTag).toBe(false)
    expect(result.text).toBe(raw)
  })

  it('代码区域外的标签仍被消费', () => {
    const result = parseReplyDirectives('```\ncode\n```\n[[reply_to_current]]正文')
    expect(result.replyToCurrent).toBe(true)
    expect(result.text).toBe('```\ncode\n```\n正文')
  })
})

describe('RD-5: id 消毒', () => {
  it('方括号剥离: [[reply_to:a[b]] → ab', () => {
    expect(parseReplyDirectives('[[reply_to:a[b]]').replyToExplicitId).toBe('ab')
  })

  it('消毒后为空 → 消费但无参照', () => {
    const result = parseReplyDirectives('[[reply_to:[]]]')
    expect(result.hasReplyTag).toBe(true)
    expect(result.replyToExplicitId).toBeUndefined()
  })

  it('256 码元截断', () => {
    const longId = 'x'.repeat(300)
    const result = parseReplyDirectives(`[[reply_to:${longId}]]`)
    expect(result.replyToExplicitId?.length).toBe(256)
  })
})

describe('RD-6: 缩进代码块(inc-289 v2)', () => {
  it('空行后 4 空格缩进 → 原样保留', () => {
    const raw = '正文\n\n    [[reply_to_current]]\n'
    const result = parseReplyDirectives(raw)
    expect(result.hasReplyTag).toBe(false)
    expect(result.text).toBe(raw)
  })

  it('文首缩进 → 原样保留', () => {
    const raw = '    [[reply_to:abc]]\n'
    const result = parseReplyDirectives(raw)
    expect(result.hasReplyTag).toBe(false)
    expect(result.text).toBe(raw)
  })

  it('制表符缩进 → 原样保留', () => {
    const raw = '正文\n\n\t[[reply_to_current]]\n'
    expect(parseReplyDirectives(raw).hasReplyTag).toBe(false)
  })

  it('1-3 空格缩进不足 → 标签仍被消费', () => {
    const result = parseReplyDirectives('正文\n\n   [[reply_to_current]]')
    expect(result.replyToCurrent).toBe(true)
  })

  it('段落 lazy continuation → 缩进行非代码, 标签被消费', () => {
    const result = parseReplyDirectives('para\n    x [[reply_to_current]] y')
    expect(result.replyToCurrent).toBe(true)
    expect(result.text).toBe('para\n    x y')
  })

  it('尾随空行不入块 → 块内标签保留', () => {
    const raw = '正文\n\n    [[reply_to_current]]\n\n\n'
    expect(parseReplyDirectives(raw).hasReplyTag).toBe(false)
  })

  it('块内空行不终结块 → 多段缩进均保留', () => {
    const raw = '正文\n\n    a [[reply_to_current]]\n\n    b [[reply_to:abc]]\n'
    expect(parseReplyDirectives(raw).hasReplyTag).toBe(false)
  })

  it('围栏内缩进行不重复判定 → 原样保留', () => {
    const raw = '```\n    [[reply_to_current]]\n```\n'
    expect(parseReplyDirectives(raw).hasReplyTag).toBe(false)
  })

  it('围栏闭合后缩进块 → 标签保留', () => {
    const raw = '```\ncode\n```\n\n    [[reply_to_current]]\n'
    expect(parseReplyDirectives(raw).hasReplyTag).toBe(false)
  })

  it('缩进块外标签仍被消费', () => {
    const result = parseReplyDirectives('    [[reply_to_current]]\n\n正文 [[reply_to_current]]')
    expect(result.replyToCurrent).toBe(true)
    expect(result.text).toContain('    [[reply_to_current]]')
  })

  it('缩进块拥有尾部 → 边界修剪不吞尾部', () => {
    const result = parseReplyDirectives('x [[reply_to_current]]\n\n    code   ')
    expect(result.replyToCurrent).toBe(true)
    expect(result.text).toBe('x\n\n    code   ')
  })

  it('CRLF 闭合围栏 → 围栏外标签被消费(inc-289 附带修复)', () => {
    const result = parseReplyDirectives('```\r\ncode\r\n```\r\n[[reply_to_current]]')
    expect(result.replyToCurrent).toBe(true)
    expect(result.text).toBe('```\r\ncode\r\n```')
  })

  it('快速路径: 仅 4 空格缩进(无反引号/波浪号)仍判定', () => {
    const raw = 'a\n\n    [[reply_to:abc]]'
    expect(parseReplyDirectives(raw).hasReplyTag).toBe(false)
  })
})
