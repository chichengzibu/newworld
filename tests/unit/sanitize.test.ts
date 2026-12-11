/**
 * sanitize 共享模块单测（inc-65 聊天 / inc-66 邮件）
 * jsdom 环境用真实 DOMPurify 实例；钉住两套配置的差异面与 <a> 钩子。
 */
import { describe, expect, it } from 'vitest'
import DOMPurify from 'dompurify'
import { SANITIZE_CONFIG, EMAIL_SANITIZE_CONFIG, sanitizeHtml } from '../../src/utils/sanitize'

describe('SANITIZE_CONFIG（聊天）', () => {
  it('script 连同内容移除', () => {
    const out = sanitizeHtml(DOMPurify, '<script>alert(1)</script>ok', SANITIZE_CONFIG)
    expect(out).not.toContain('<script>')
    expect(out).not.toContain('alert(1)')
    expect(out).toContain('ok')
  })

  it('普通结构标签保留（div/p/table/strong）', () => {
    const out = sanitizeHtml(DOMPurify, '<div><p><strong>x</strong></p></div>', SANITIZE_CONFIG)
    expect(out).toContain('<div>')
    expect(out).toContain('<strong>x</strong>')
  })

  it('img 在聊天配置下允许（邮件配置才禁）', () => {
    const out = sanitizeHtml(DOMPurify, '<img src="https://example.com/a.png">', SANITIZE_CONFIG)
    expect(out).toContain('<img')
  })

  it('链接保留且加 target=_blank + rel（钩子）', () => {
    const out = sanitizeHtml(DOMPurify, '<a href="https://example.com">x</a>', SANITIZE_CONFIG)
    expect(out).toContain('href="https://example.com"')
    expect(out).toContain('target="_blank"')
    expect(out).toContain('noopener')
  })

  it('javascript: 链接被默认协议白名单拦截', () => {
    const out = sanitizeHtml(DOMPurify, '<a href="javascript:alert(1)">x</a>', SANITIZE_CONFIG)
    expect(out).not.toContain('javascript:')
  })
})

describe('EMAIL_SANITIZE_CONFIG（邮件，更严）', () => {
  it('img/video/audio 等远程资源标签移除', () => {
    const out = sanitizeHtml(
      DOMPurify,
      '<img src="https://track.example/p.gif"><video src="x"></video><audio src="y"></audio>text',
      EMAIL_SANITIZE_CONFIG,
    )
    expect(out).not.toContain('<img')
    expect(out).not.toContain('<video')
    expect(out).not.toContain('<audio')
    expect(out).toContain('text')
  })

  it('style 属性移除（CSS url() 可触发远程加载）', () => {
    const out = sanitizeHtml(DOMPurify, '<p style="background:url(https://track.example/p.gif)">x</p>', EMAIL_SANITIZE_CONFIG)
    expect(out).not.toContain('style=')
    expect(out).not.toContain('track.example')
    expect(out).toContain('x')
  })

  it('srcset 移除', () => {
    const out = sanitizeHtml(DOMPurify, '<picture><source srcset="https://x/a.png"></picture>', EMAIL_SANITIZE_CONFIG)
    expect(out).not.toContain('srcset')
    expect(out).not.toContain('<picture')
  })

  it('表格/标题/列表结构保留（富文本可读性底线）', () => {
    const out = sanitizeHtml(
      DOMPurify,
      '<h1>T</h1><table><tr><td>c</td></tr></table><ul><li>i</li></ul>',
      EMAIL_SANITIZE_CONFIG,
    )
    expect(out).toContain('<h1>')
    expect(out).toContain('<table>')
    expect(out).toContain('<li>')
  })

  it('script/style 标签与邮件配置下同样移除', () => {
    const out = sanitizeHtml(DOMPurify, '<script>x</script><style>y</style>z', EMAIL_SANITIZE_CONFIG)
    expect(out).not.toContain('<script>')
    expect(out).not.toContain('<style>')
    expect(out).toContain('z')
  })
})
