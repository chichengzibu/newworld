/**
 * WebDavXml 测试（inc-44）
 *
 * 【这个测试守的是什么】
 * PROPFIND multistatus 解析是云盘目录列举的唯一数据源 —— 解析半真则目录全半真。
 * 守住的纪律：
 *   · 命名空间宽容（D: 前缀 / 无前缀都识别）；
 *   · 实体全解码（命名 + 十/十六进制数字引用），href 再经 URI 解码（percent-encoding 中文文件名很常见）；
 *   · 非法数字引用与坏 URI 序列保留原文，绝不猜；
 *   · 失败关闭：缺 multistatus 根、缺 response、response 无 href 一律显式抛错，绝不返回半真目录；
 *   · 缺失/非数字属性如实为 undefined，绝不编造默认值。
 * 纯函数、无 IO、确定性。
 */
import { describe, expect, it } from 'vitest'
import {
  decodeXmlEntities,
  entryNameOf,
  parsePropfindResponse,
} from '../../electron/connector/webdav/WebDavXml'

/** 完整样例：D: 命名空间、集合 + 文件、全属性、命名实体与 percent-encoding */
const MULTISTATUS_D = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<D:multistatus xmlns:D="DAV:">',
  '  <D:response>',
  '    <D:href>/dav/</D:href>',
  '    <D:propstat>',
  '      <D:prop>',
  '        <D:resourcetype><D:collection/></D:resourcetype>',
  '        <D:getlastmodified>Tue, 09 Dec 2026 02:00:00 GMT</D:getlastmodified>',
  '      </D:prop>',
  '      <D:status>HTTP/1.1 200 OK</D:status>',
  '    </D:propstat>',
  '  </D:response>',
  '  <D:response>',
  '    <D:href>/dav/docs/%E6%8A%A5%E5%91%8A%20A.md</D:href>',
  '    <D:propstat>',
  '      <D:prop>',
  '        <D:resourcetype/>',
  '        <D:getcontenttype>text/markdown</D:getcontenttype>',
  '        <D:getcontentlength>1234</D:getcontentlength>',
  '        <D:getlastmodified>Mon, 08 Dec 2026 10:00:00 GMT</D:getlastmodified>',
  '        <D:displayname>A &amp; B &lt;draft&gt;</D:displayname>',
  '      </D:prop>',
  '      <D:status>HTTP/1.1 200 OK</D:status>',
  '    </D:propstat>',
  '  </D:response>',
  '</D:multistatus>',
].join('\n')

describe('decodeXmlEntities', () => {
  it('命名实体全解码', () => {
    expect(decodeXmlEntities('&amp;&lt;&gt;&quot;&apos;')).toBe('&<>"\'')
  })

  it('十进制/十六进制数字引用解码', () => {
    expect(decodeXmlEntities('&#20320;&#x4F60;')).toBe('你你')
  })

  it('非法引用保留原文（绝不猜）', () => {
    expect(decodeXmlEntities('&#999999999;')).toBe('&#999999999;')
    expect(decodeXmlEntities('&foo;')).toBe('&foo;')
    expect(decodeXmlEntities('&#xZZ;')).toBe('&#xZZ;')
  })
})

describe('entryNameOf', () => {
  it('取 href 末段（去尾斜杠）', () => {
    expect(entryNameOf('/dav/docs/a.txt')).toBe('a.txt')
    expect(entryNameOf('/dav/docs/')).toBe('docs')
    expect(entryNameOf('/dav/')).toBe('dav')
    expect(entryNameOf('a.txt')).toBe('a.txt')
    expect(entryNameOf('/a/b/c/')).toBe('c')
  })
})

describe('parsePropfindResponse', () => {
  it('D: 命名空间完整样例：集合 + 文件、属性齐全、实体与 URI 解码', () => {
    const entries = parsePropfindResponse(MULTISTATUS_D)
    expect(entries).toHaveLength(2)
    expect(entries[0]).toEqual({
      href: '/dav/',
      name: 'dav',
      isCollection: true,
      lastModified: 'Tue, 09 Dec 2026 02:00:00 GMT',
    })
    expect(entries[1]).toEqual({
      href: '/dav/docs/报告 A.md',
      name: '报告 A.md',
      isCollection: false,
      displayName: 'A & B <draft>',
      contentType: 'text/markdown',
      size: 1234,
      lastModified: 'Mon, 08 Dec 2026 10:00:00 GMT',
    })
  })

  it('无前缀命名空间同样识别', () => {
    const xml =
      '<multistatus><response><href>/dav/x.txt</href>' +
      '<prop><getcontentlength>7</getcontentlength></prop>' +
      '</response></multistatus>'
    const entries = parsePropfindResponse(xml)
    expect(entries).toHaveLength(1)
    expect(entries[0].name).toBe('x.txt')
    expect(entries[0].size).toBe(7)
    expect(entries[0].isCollection).toBe(false)
  })

  it('href 实体 + URI 组合解码', () => {
    // &#47; 是 '/'，%20 经 URI 解码为空格
    const xml =
      '<D:multistatus><D:response><D:href>&#47;dav/x%20y.txt</D:href></D:response></D:multistatus>'
    expect(parsePropfindResponse(xml)[0].href).toBe('/dav/x y.txt')
  })

  it('坏 URI 序列保留原文', () => {
    const xml =
      '<D:multistatus><D:response><D:href>/dav/%zz.txt</D:href></D:response></D:multistatus>'
    expect(parsePropfindResponse(xml)[0].href).toBe('/dav/%zz.txt')
  })

  it('失败关闭：缺 multistatus 根 / 缺 response / response 无 href 一律抛错', () => {
    expect(() => parsePropfindResponse('<html>not dav</html>')).toThrow('缺少 multistatus 根元素')
    expect(() => parsePropfindResponse('<D:multistatus xmlns:D="DAV:"/>')).toThrow('缺少 response 条目')
    expect(() =>
      parsePropfindResponse(
        '<D:multistatus><D:response><D:propstat><D:prop/></D:propstat></D:response></D:multistatus>',
      ),
    ).toThrow('response 缺少 href')
    expect(() =>
      parsePropfindResponse(
        '<D:multistatus><D:response><D:href>   </D:href></D:response></D:multistatus>',
      ),
    ).toThrow('response 缺少 href')
  })

  it('缺失/非数字属性如实为 undefined（绝不编造默认值）', () => {
    const xml =
      '<D:multistatus>' +
      '<D:response><D:href>/dav/a.bin</D:href><D:prop>' +
      '<D:resourcetype><D:other/></D:resourcetype>' +
      '<D:getcontentlength>not-a-number</D:getcontentlength>' +
      '<D:displayname/>' +
      '</D:prop></D:response>' +
      '<D:response><D:href>/dav/b.txt</D:href><D:prop>' +
      '<D:getcontentlength></D:getcontentlength>' +
      '</D:prop></D:response>' +
      '</D:multistatus>'
    const entries = parsePropfindResponse(xml)
    expect(entries[0].isCollection).toBe(false) // resourcetype 无 collection
    expect(entries[0].size).toBeUndefined()
    expect(entries[0].displayName).toBeUndefined()
    expect(entries[0].contentType).toBeUndefined()
    expect(entries[0].lastModified).toBeUndefined()
    expect(entries[1].size).toBeUndefined()
  })
})