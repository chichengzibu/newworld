/**
 * New World - markdownRenderer 单测(自 Chat.vue 抽出)
 *
 * 两段口径都要钉住:
 *   ① 加载完成前的兜底:返回转义后纯文本,绝不把用户内容当 HTML 渲染
 *   ② 惰性加载管线完成后:markdown 正常渲染、已注册语言走 highlight.js、
 *      未注册语言跳过高亮但 escape,不注入原始 HTML
 * 真实动态导入 marked / highlight.js(lib/core + 10 语言),不联网。
 * 注意:模块级状态全文件共享,兜底用例必须先于管线用例执行。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { renderMarkdown, ensureMarkdownLoaded } from '../../src/utils/markdownRenderer'

describe('markdownRenderer: 加载完成前的转义兜底', () => {
  it('未加载完成时返回转义纯文本, 不当 HTML 也不当 markdown 渲染', () => {
    const out = renderMarkdown('<script>alert(1)</script> & **bold**')
    expect(out).not.toContain('<script>')
    expect(out).toContain('&lt;script&gt;')
    expect(out).toContain('&amp;')
    expect(out).toContain('**bold**')
    expect(out).not.toContain('<strong>')
  })
})

describe('markdownRenderer: 惰性加载管线', () => {
  // 注: ensureMarkdownLoaded 是 async 包装, 每次调用返回新的外层 Promise,
  // 幂等性用「重复调用不报错 + 完成后渲染正常」钉住, 不做 Promise 同一性断言。
  beforeAll(async () => {
    await ensureMarkdownLoaded()
  })

  it('重复调用幂等, 完成后 markdown 正常渲染', async () => {
    await ensureMarkdownLoaded()
    await ensureMarkdownLoaded()
    expect(renderMarkdown('**bold**')).toContain('<strong>bold</strong>')
  })

  it('已注册语言走 highlight.js 高亮', () => {
    const html = renderMarkdown('```typescript\nconst a: number = 1\n```')
    expect(html).toContain('class="hljs language-typescript"')
    expect(html).toMatch(/<span class=/)
  })

  it('未注册语言跳过高亮但 escape, 不注入原始 HTML', () => {
    const html = renderMarkdown('```not-a-real-lang\nx < y & z\n```')
    expect(html).toContain('<pre><code class="hljs">')
    expect(html).toContain('x &lt; y &amp; z')
    expect(html).not.toContain('x < y')
  })
})