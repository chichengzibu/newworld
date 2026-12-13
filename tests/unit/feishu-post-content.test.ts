/**
 * inc-320: 飞书 post 富文本入站映射测试 —— FeishuPostContent(openclaw extensions/feishu/src/post.ts 融合等价)
 *
 * 锁住红线:
 *  ① 回落字面量与 openclaw FALLBACK_POST_TEXT 一致 '[Rich text message]';
 *  ② title/正文空行相接, 段落换行相接, 正文整体 trim;
 *  ③ text/at/emotion markdown 特殊字符转义, md/lark_md 原样直通;
 *  ④ 链接三形态(text+href / 仅 href 回落 / 仅 text), href 特殊字符转义;
 *  ⑤ 行内样式包裹(bold/italic/underline/lineThrough, bold 先 italic 后);
 *  ⑥ code/code_block 围栏自适应 + 语言白名单 + CRLF 归一;
 *  ⑦ locale 载荷解析(post 字段 → 嵌套值逐一探测);
 *  ⑧ 解析失败/无载荷/空渲染/内部异常 → 回落字面量(永不抛);
 *  ⑨ 结果 text + 附件事实(inc-321: img/media/顶层 files → attachments; mentionedOpenIds 仍不收集)。
 */
import { describe, expect, it } from 'vitest'
import {
  FEISHU_POST_FALLBACK_TEXT,
  parseFeishuPostContent,
} from '../../electron/channel/FeishuPostContent'

/** post 载荷 → 渲染文本(JSON.stringify 等价真实事件 content 字符串) */
function postText(payload: unknown): string {
  return parseFeishuPostContent(JSON.stringify(payload)).text
}

describe('FeishuPostContent —— post 富文本入站映射(openclaw post.ts 融合等价)', () => {
  it('回落字面量与 openclaw FALLBACK_POST_TEXT 一致', () => {
    expect(FEISHU_POST_FALLBACK_TEXT).toBe('[Rich text message]')
  })

  it('title 与正文空行相接; 段落换行相接', () => {
    const text = postText({
      title: '周报',
      content: [
        [{ tag: 'text', text: 'P1' }],
        [{ tag: 'text', text: 'P2' }],
      ],
    })
    expect(text).toBe('周报\n\nP1\nP2')
  })

  it('title 转义并 trim; 无 title → 仅正文', () => {
    expect(postText({ title: '  A*B  ', content: [[{ tag: 'text', text: 'x' }]] })).toBe('A\\*B\n\nx')
    expect(postText({ title: '', content: [[{ tag: 'text', text: 'only' }]] })).toBe('only')
  })

  it('br 渲染换行; hr 渲染分隔线(首尾换行被正文 trim 吃掉)', () => {
    expect(postText({ title: '', content: [[{ tag: 'text', text: 'A' }, { tag: 'br' }, { tag: 'text', text: 'B' }]] })).toBe('A\nB')
    expect(postText({ title: '', content: [[{ tag: 'hr' }]] })).toBe('---')
  })

  it('text 元素 markdown 特殊字符转义', () => {
    expect(postText({ title: '', content: [[{ tag: 'text', text: 'a*b_c#d' }]] })).toBe('a\\*b\\_c\\#d')
  })

  it('行内样式包裹(bold/italic/underline/lineThrough; 组合 bold 先 italic 后)', () => {
    expect(postText({ title: '', content: [[{ tag: 'text', text: '键', style: ['bold'] }]] })).toBe('**键**')
    expect(postText({ title: '', content: [[{ tag: 'text', text: '键', style: ['italic'] }]] })).toBe('*键*')
    expect(postText({ title: '', content: [[{ tag: 'text', text: '键', style: ['underline'] }]] })).toBe('<u>键</u>')
    expect(postText({ title: '', content: [[{ tag: 'text', text: '键', style: ['lineThrough'] }]] })).toBe('~~键~~')
    expect(postText({ title: '', content: [[{ tag: 'text', text: '键', style: ['bold', 'italic'] }]] })).toBe('***键***')
  })

  it('无样式 → 原样; 全空白渲染 → 回落字面量(正文 trim 纪律)', () => {
    expect(postText({ title: '', content: [[{ tag: 'text', text: 'Plain' }]] })).toBe('Plain')
    expect(postText({ title: '', content: [[{ tag: 'text', text: '  ', style: ['bold'] }]] })).toBe(FEISHU_POST_FALLBACK_TEXT)
  })

  it('链接三形态(text+href / 仅 href 回落 href / 仅 text 无 href; 空链接不贡献内容)', () => {
    expect(postText({ title: '', content: [[{ tag: 'a', text: 'Docs', href: 'https://x.dev/a' }]] })).toBe('[Docs](https://x.dev/a)')
    expect(postText({ title: '', content: [[{ tag: 'a', href: 'https://x.dev/b' }]] })).toBe('[https://x.dev/b](https://x.dev/b)')
    expect(postText({ title: '', content: [[{ tag: 'a', text: 'Plain' }]] })).toBe('Plain')
    expect(postText({ title: '', content: [[{ tag: 'a' }, { tag: 'text', text: ' tail' }]] })).toBe('tail')
  })

  it('href 特殊字符转义(括号反斜杠; 空白 URL 编码)', () => {
    const text = postText({ title: '', content: [[{ tag: 'a', text: 'L', href: 'https://x.dev/a (b)' }]] })
    expect(text).toBe('[L](https://x.dev/a%20\\(b\\))')
  })

  it('at 提及优先序 user_name → user_id → open_id; 特殊字符转义', () => {
    expect(postText({ title: '', content: [[{ tag: 'at', user_name: '张三', user_id: 'u1', open_id: 'ou_1' }]] })).toBe('@张三')
    expect(postText({ title: '', content: [[{ tag: 'at', user_name: '', user_id: 'u1', open_id: 'ou_1' }]] })).toBe('@u1')
    expect(postText({ title: '', content: [[{ tag: 'at', open_id: 'ou_1' }]] })).toBe('@ou\\_1')
    expect(postText({ title: '', content: [[{ tag: 'at', user_name: 'a*b' }]] })).toBe('@a\\*b')
  })

  it('img/media 渲染占位符(attachments 不收集 —— 无媒体管道, 偏离如实声明)', () => {
    expect(postText({ title: '', content: [[{ tag: 'img', image_key: 'img_x' }]] })).toBe('![image]')
    expect(postText({ title: '', content: [[{ tag: 'media', file_key: 'f1', file_name: 'a.pdf' }]] })).toBe('[media]')
  })

  it('emotion 字段优先序 emoji → text → emoji_type', () => {
    expect(postText({ title: '', content: [[{ tag: 'emotion', emoji: 'SMILE', text: 'X', emoji_type: 'Y' }]] })).toBe('SMILE')
    expect(postText({ title: '', content: [[{ tag: 'emotion', emoji: '', text: 'THUMBSUP' }]] })).toBe('THUMBSUP')
    expect(postText({ title: '', content: [[{ tag: 'emotion', emoji_type: 'HEART' }]] })).toBe('HEART')
  })

  it('md/lark_md 原样直通(不转义)', () => {
    expect(postText({ title: '', content: [[{ tag: 'md', text: '# 标题 *星号*' }]] })).toBe('# 标题 *星号*')
    expect(postText({ title: '', content: [[{ tag: 'lark_md', content: '**b**' }]] })).toBe('**b**')
  })

  it('code 行内代码围栏自适应(内容含反引号 → 更长围栏; 首尾反引号加空格)', () => {
    expect(postText({ title: '', content: [[{ tag: 'code', text: 'printf' }]] })).toBe('`printf`')
    expect(postText({ title: '', content: [[{ tag: 'code', text: 'a`b' }]] })).toBe('``a`b``')
    expect(postText({ title: '', content: [[{ tag: 'code', text: '`x' }]] })).toBe('`` `x ``')
    expect(postText({ title: '', content: [[{ tag: 'code', content: 'y' }]] })).toBe('`y`')
    expect(postText({ title: '', content: [[{ tag: 'code' }, { tag: 'text', text: ' tail' }]] })).toBe('tail')
  })

  it('code_block/pre: 语言白名单清洗 + 围栏自适应 + CRLF 归一 + 尾部换行不重复', () => {
    expect(postText({ title: '', content: [[{ tag: 'code_block', language: 'ts', text: 'const a=1' }]] })).toBe('```ts\nconst a=1\n```')
    expect(postText({ title: '', content: [[{ tag: 'code_block', language: 'ts eval()', text: 'x' }]] })).toBe('```tseval\nx\n```')
    expect(postText({ title: '', content: [[{ tag: 'code_block', language: 'ts', lang: 'py', text: 'x' }]] })).toBe('```ts\nx\n```')
    expect(postText({ title: '', content: [[{ tag: 'pre', lang: 'py', content: 'x=1' }]] })).toBe('```py\nx=1\n```')
    expect(postText({ title: '', content: [[{ tag: 'code_block', language: 'ts', text: 'a\r\nb' }]] })).toBe('```ts\na\nb\n```')
    expect(postText({ title: '', content: [[{ tag: 'code_block', language: 'ts', text: 'x\n' }]] })).toBe('```ts\nx\n```')
    expect(postText({ title: '', content: [[{ tag: 'code_block', language: 'ts', text: 'a\n```\nb' }]] })).toBe('````ts\na\n```\nb\n````')
  })

  it('未知 tag 走 default 分支(element.text 转义); 非对象元素转义', () => {
    expect(postText({ title: '', content: [[{ tag: 'widget', text: 'W*X' }]] })).toBe('W\\*X')
    expect(postText({ title: '', content: [[{ tag: 'widget' }, { tag: 'text', text: ' tail' }]] })).toBe('tail')
    expect(postText({ title: '', content: [['plain*str']] })).toBe('plain\\*str')
  })

  it('非数组段落跳过', () => {
    expect(postText({ title: '', content: ['oops', [{ tag: 'text', text: 'OK' }]] })).toBe('OK')
  })

  it('locale 载荷解析(post 字段 → 嵌套值逐一探测)', () => {
    expect(postText({ post: { title: 'T', content: [[{ tag: 'text', text: 'x' }]] } })).toBe('T\n\nx')
    expect(postText({ zh_cn: { title: 'CN', content: [[{ tag: 'text', text: '中' }]] } })).toBe('CN\n\n中')
  })

  it('解析失败/无有效载荷/空渲染 → 回落字面量(永不抛)', () => {
    expect(parseFeishuPostContent('{broken').text).toBe(FEISHU_POST_FALLBACK_TEXT)
    expect(parseFeishuPostContent('').text).toBe(FEISHU_POST_FALLBACK_TEXT)
    expect(parseFeishuPostContent('[1,2]').text).toBe(FEISHU_POST_FALLBACK_TEXT)
    expect(parseFeishuPostContent(JSON.stringify({ title: 'T', content: 'not-array' })).text).toBe(FEISHU_POST_FALLBACK_TEXT)
    expect(postText({ title: '', content: [[]] })).toBe(FEISHU_POST_FALLBACK_TEXT)
    expect(postText({ title: '', content: [] })).toBe(FEISHU_POST_FALLBACK_TEXT)
  })

  it('结果 text + 附件事实(inc-321: img/media → attachments; mentionedOpenIds 仍不收集 —— 偏离如实声明)', () => {
    const result = parseFeishuPostContent(JSON.stringify({
      title: 'T',
      content: [[{ tag: 'img', image_key: 'img_x' }, { tag: 'at', open_id: 'ou_1' }]],
    }))
    expect(Object.keys(result)).toEqual(['text', 'attachments'])
    expect(result.text).toBe('T\n\n![image]@ou\\_1')
    expect(result.attachments).toEqual([{ kind: 'image', key: 'img_x' }])
  })

  it('附件收集: media file_key + file_name; 顶层 files(is_folder 跳过 / 同键去重)', () => {
    const result = parseFeishuPostContent(JSON.stringify({
      title: '',
      content: [[{ tag: 'media', file_key: 'file_1', file_name: 'v.mp4' }]],
      files: [
        { file_key: 'file_top', file_name: 'top.pdf' },
        { file_key: 'file_1' },
        { file_key: 'folder_1', is_folder: true },
      ],
    }))
    expect(result.attachments).toEqual([
      { kind: 'file', key: 'file_1', fileName: 'v.mp4' },
      { kind: 'file', key: 'file_top', origin: 'top-level', fileName: 'top.pdf' },
    ])
  })

  it('附件收集: 键守卫拒绝(.. / 斜杠) → 不收集; 坏 JSON/空 → 空 attachments', () => {
    const result = parseFeishuPostContent(JSON.stringify({
      title: '',
      content: [[{ tag: 'img', image_key: '../evil' }, { tag: 'media', file_key: 'a/b' }]],
    }))
    expect(result.attachments).toEqual([])
    expect(result.text).toBe('![image][media]')
    expect(parseFeishuPostContent('{broken').attachments).toEqual([])
    expect(parseFeishuPostContent(JSON.stringify({ title: 'T', content: [] })).attachments).toEqual([])
  })
})
