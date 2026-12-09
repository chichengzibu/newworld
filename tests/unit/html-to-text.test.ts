/**
 * HtmlToText 纯函数转换器测试（inc-64）
 *
 * 口径：与浏览器容错风格一致的「尽力落文本」；安全纪律（脚本丢弃、
 * 远程不加载、危险协议不输出）与有损边界（版式丢失）都要有用例钉死。
 */
import { describe, expect, it } from 'vitest'
import { convertHtmlToText, decodeEntities } from '../../electron/connector/imap/HtmlToText'

describe('convertHtmlToText', () => {
  it('段落落成换行文本', () => {
    expect(convertHtmlToText('<p>Hello</p><p>World</p>')).toBe('Hello\nWorld')
  })

  it('内联标签只留文本', () => {
    expect(convertHtmlToText('<p><strong>bold</strong> and <em>em</em></p>')).toBe('bold and em')
  })

  it('script/style 连同内容整体丢弃（含内嵌标签与文本）', () => {
    const html = '<style>p{color:red}</style><script>var x="<b>";alert(1)</script>Hi'
    expect(convertHtmlToText(html)).toBe('Hi')
  })

  it('noscript/template/svg/iframe/object/embed/head 内容丢弃', () => {
    const html =
      '<head><title>t</title></head><noscript>n</noscript><template>tpl</template>' +
      '<svg><text>s</text></svg><iframe src="x">frame</iframe><object>obj</object>' +
      '<embed>embed</embed><p>ok</p>'
    expect(convertHtmlToText(html)).toBe('ok')
  })

  it('注释、doctype、条件注释与处理指令丢弃', () => {
    const html =
      '<!DOCTYPE html><!--[if mso]><table><tr><td>x</td></tr></table><![endif]-->' +
      '<?xml version="1.0"?><p>Hi</p><!-- trailing -->'
    expect(convertHtmlToText(html)).toBe('Hi')
  })

  it('命名/十进制/十六进制实体解码，非法实体原样保留', () => {
    expect(convertHtmlToText('<p>&amp;&lt;&gt;&quot;&copy;</p>')).toBe('&<>"\u00a9')
    expect(convertHtmlToText('<p>&#20320;&#x597D;</p>')).toBe('你好')
    expect(convertHtmlToText('<p>&notanentity;</p>')).toBe('&notanentity;')
    expect(convertHtmlToText('<p>&#0;</p>')).toBe('&#0;')
  })

  it('链接输出 text (url)；javascript:/相对路径不输出', () => {
    expect(convertHtmlToText('<a href="https://x.cn/a">link</a>')).toBe('link (https://x.cn/a)')
    expect(convertHtmlToText('<a href="mailto:a@x.cn">mail</a>')).toBe('mail (mailto:a@x.cn)')
    expect(convertHtmlToText('<a href="javascript:alert(1)">click</a>')).toBe('click')
    expect(convertHtmlToText('<a href="/relative">rel</a>')).toBe('rel')
    expect(convertHtmlToText('<a href="data:text/html,x">data</a>')).toBe('data')
  })

  it('img 只取 alt，绝不加载远程资源', () => {
    expect(convertHtmlToText('<img src="https://x.cn/a.png" alt="chart">')).toBe('[图片: chart]')
    expect(convertHtmlToText('<img src="https://x.cn/a.png">')).toBe('[图片]')
  })

  it('无序/有序/嵌套列表', () => {
    expect(convertHtmlToText('<ul><li>a</li><li>b</li></ul>')).toBe('• a\n• b')
    expect(convertHtmlToText('<ol><li>a</li><li>b</li></ol>')).toBe('1. a\n2. b')
    expect(convertHtmlToText('<ul><li>a<ul><li>a1</li></ul></li></ul>')).toBe('• a\n• a1')
  })

  it('表格压成行文本，单元格用 | 分隔', () => {
    const html = '<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>'
    expect(convertHtmlToText(html)).toBe('a | b\nc | d')
  })

  it('br 与 hr', () => {
    expect(convertHtmlToText('a<br>b')).toBe('a\nb')
    expect(convertHtmlToText('a<br/>b')).toBe('a\nb')
    expect(convertHtmlToText('<p>a</p><hr><p>b</p>')).toBe('a\n---\nb')
  })

  it('pre 保留内部空白', () => {
    expect(convertHtmlToText('<pre>a  b\nc</pre>')).toBe('a  b\nc')
  })

  it('标题块级分隔', () => {
    expect(convertHtmlToText('<h1>T</h1><h2>S</h2>')).toBe('T\nS')
  })

  it('属性值含 > 时标签边界正确（引号感知）', () => {
    expect(convertHtmlToText('<a title="a>b" href="https://x.cn">t</a>')).toBe('t (https://x.cn)')
  })

  it('标签大小写不敏感', () => {
    expect(convertHtmlToText('<P>A</P><SCRIPT>x</SCRIPT>b')).toBe('A\nb')
    expect(convertHtmlToText('<DIV><SPAN>Case</SPAN></DIV>')).toBe('Case')
  })

  it('未知标签按内联处理，内容保留', () => {
    expect(convertHtmlToText('<custom>x</custom>')).toBe('x')
  })

  it('空白收口：连续空白折叠、空行最多一个、行尾无空格、首尾 trim', () => {
    expect(convertHtmlToText('<div>a   b</div>\n\n\n\n<div>  c  </div>')).toBe('a b\nc')
  })

  it('nbsp 归一为空格，控制字符剥离', () => {
    expect(convertHtmlToText('a\u00a0b')).toBe('a b')
    expect(convertHtmlToText('a\x00\x07b')).toBe('ab')
  })

  it('CRLF 输入归一', () => {
    expect(convertHtmlToText('<p>a</p>\r\n<p>b</p>')).toBe('a\nb')
  })

  it('畸形输入不抛错：未闭合标签、裸 <、残尾', () => {
    expect(() => convertHtmlToText('<p>abc')).not.toThrow()
    expect(convertHtmlToText('<p>abc')).toBe('abc')
    expect(convertHtmlToText('a < b')).toBe('a < b')
    expect(convertHtmlToText('text<')).toBe('text<')
    expect(() => convertHtmlToText('<div <bad attr=>x')).not.toThrow()
  })

  it('深嵌套不失控（500 层 div 线性收敛）', () => {
    const depth = 500
    const html = '<div>'.repeat(depth) + 'x' + '</div>'.repeat(depth)
    expect(convertHtmlToText(html)).toBe('x')
  })

  it('空输入与纯空白', () => {
    expect(convertHtmlToText('')).toBe('')
    expect(convertHtmlToText('   \n  ')).toBe('')
    expect(convertHtmlToText('<div>  </div>')).toBe('')
  })

  it('块级标签之间的空格不产生多余空行', () => {
    expect(convertHtmlToText('<div>a</div>\n<div>b</div>')).toBe('a\nb')
  })
})

describe('decodeEntities', () => {
  it('无 & 时原样返回', () => {
    expect(decodeEntities('plain text')).toBe('plain text')
  })

  it('代理区码点不解码', () => {
    expect(decodeEntities('&#xD800;')).toBe('&#xD800;')
  })

  it('超大码点不解码', () => {
    expect(decodeEntities('&#x110000;')).toBe('&#x110000;')
  })

  it('属性值场景的引号内实体', () => {
    expect(decodeEntities('&quot;quoted&quot;')).toBe('"quoted"')
  })
})
