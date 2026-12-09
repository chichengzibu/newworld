/**
 * New World - docx GIF 媒体部件后处理修复（inc-101）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要】
 * docx 8.5 渲染库把所有媒体部件键硬编码为 `${uniqueId()}.png`，且
 * [Content_Types].xml 只声明 image/png 的 Default——GIF 字节进包会产出
 * 「.png 名字 + GIF 内容 + content type 不符」的损坏文档。此前 document
 * 路径只能失败关闭；pptx/xlsx 已落真实 .gif 部件，能力缺口只在 document 一侧。
 *
 * 【本模块做什么】
 * 对已生成的 docx 包做最小后处理：
 *   1. 按文件头魔数（GIF87a/GIF89a）识别 word/media/ 下真实为 GIF 的部件，
 *      只把它们改名为 .gif（不信扩展名、不动字节）；
 *   2. 同步改写所有 *.rels 里的 `media/<旧名>` 引用；
 *   3. [Content_Types].xml 补 Default Extension="gif" ContentType="image/gif"（已有则跳过）；
 *   4. 打包前校验新部件全部存在、rels 不再残留旧名引用。
 * PNG/JPEG 部件不动；包内没有 GIF 部件时原样返回入参 buffer（不重压缩，
 * 与修复前逐字节一致）。
 *
 * 【失败关闭契约】
 * 改名撞名、目标部件已存在、[Content_Types].xml 缺失或缺 </Types> 一律抛错，
 * 由调用方如实报告失败，绝不产出可能损坏的包。
 * 本模块提供结构级修复证据，不替代 WPS/MS Office 真机渲染验收。
 */
import * as path from 'node:path'

export interface DocxMediaRepairResult {
  /** 修复后的包；无 GIF 部件时为入参原 buffer（同一引用） */
  buffer: Buffer
  /** 实际改名清单：from/to 均为包内路径 */
  renamed: Array<{ from: string; to: string }>
}

function isGifMagic(bytes: Buffer): boolean {
  const magic = bytes.toString('ascii', 0, 6)
  return magic === 'GIF87a' || magic === 'GIF89a'
}

export async function repairDocxGifMedia(buffer: Buffer): Promise<DocxMediaRepairResult> {
  // 与 SkillLoader/PluginInstaller 一致：jszip 动态引入，非 GIF 文档不付出加载成本
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(buffer)

  const mediaNames = Object.keys(zip.files).filter(
    (name) => name.startsWith('word/media/') && !zip.files[name].dir,
  )
  const gifParts: Array<{ name: string; newName: string; bytes: Buffer }> = []
  for (const name of mediaNames) {
    const entry = zip.file(name)
    if (!entry) continue
    const bytes = Buffer.from(await entry.async('nodebuffer'))
    if (isGifMagic(bytes)) {
      gifParts.push({ name, newName: name.replace(/\.png$/i, '.gif'), bytes })
    }
  }

  // 无 GIF 部件：原样返回，不重压缩（无 GIF 文档逐字节不变）
  if (gifParts.length === 0) return { buffer, renamed: [] }

  // 预检：批内不撞名，且目标部件不得已存在（不覆盖真实部件）
  const seen = new Set<string>()
  for (const part of gifParts) {
    if (seen.has(part.newName)) throw new Error(`GIF 媒体部件改名冲突: ${part.newName}`)
    seen.add(part.newName)
    if (part.newName !== part.name && zip.file(part.newName)) {
      throw new Error(`GIF 媒体部件目标已存在，拒绝覆盖: ${part.newName}`)
    }
  }

  const renameMap = new Map<string, string>()
  for (const part of gifParts) {
    zip.remove(part.name)
    zip.file(part.newName, part.bytes)
    renameMap.set(path.posix.basename(part.name), path.posix.basename(part.newName))
  }

  // 同步改写关系引用（split/join 全量替换，规避正则与 $ 转义陷阱）
  const relsNames = Object.keys(zip.files).filter(
    (name) => name.endsWith('.rels') && !zip.files[name].dir,
  )
  for (const relsName of relsNames) {
    const entry = zip.file(relsName)
    if (!entry) continue
    let xml = await entry.async('string')
    let changed = false
    for (const [oldBase, newBase] of renameMap) {
      const from = `media/${oldBase}`
      if (xml.includes(from)) {
        xml = xml.split(from).join(`media/${newBase}`)
        changed = true
      }
    }
    if (changed) zip.file(relsName, xml)
  }

  // content type 声明：gif Default 恰好补一次
  const ctName = '[Content_Types].xml'
  const ctEntry = zip.file(ctName)
  if (!ctEntry) throw new Error('[Content_Types].xml 缺失，无法声明 image/gif')
  let ct = await ctEntry.async('string')
  if (!/Extension="gif"/i.test(ct)) {
    const idx = ct.lastIndexOf('</Types>')
    if (idx < 0) throw new Error('[Content_Types].xml 缺少 </Types> 结束标签，无法声明 image/gif')
    ct = ct.slice(0, idx) + '<Default Extension="gif" ContentType="image/gif"/>' + ct.slice(idx)
    zip.file(ctName, ct)
  }

  // 校验：新部件全部存在、rels 不再残留旧名引用
  const finalNames = new Set(Object.keys(zip.files))
  for (const part of gifParts) {
    if (!finalNames.has(part.newName)) throw new Error(`改名后的部件缺失: ${part.newName}`)
  }
  for (const relsName of relsNames) {
    const entry = zip.file(relsName)
    if (!entry) continue
    const xml = await entry.async('string')
    for (const [oldBase] of renameMap) {
      if (xml.includes(`media/${oldBase}`)) {
        throw new Error(`关系仍引用旧媒体名: ${relsName} -> media/${oldBase}`)
      }
    }
  }

  const out = Buffer.from(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
  return {
    buffer: out,
    renamed: gifParts.map((part) => ({ from: part.name, to: part.newName })),
  }
}
