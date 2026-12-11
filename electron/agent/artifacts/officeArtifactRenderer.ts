import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  PageNumber,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx'
import ExcelJS from 'exceljs'
import PptxGenJS from 'pptxgenjs'
import {
  type MarkdownBlock,
  type MarkdownTable,
  numericSeriesFromTable,
  parseCsvCell,
  parseCsvRows,
  parseInlineEmphasis,
  parseMarkdownBlocks,
  splitMarkdownSections,
} from './officeContent'
import type { OfficeRenderTheme } from './officeTemplates'
import { loadImageAsset, type MediaFormat } from './mediaAssets'
import { repairDocxGifMedia } from './docxMediaRepair'

export interface OfficeRenderInput {
  content: string
  filenameStem: string
  theme: OfficeRenderTheme
  /** 电子表格标题行(仅 renderSpreadsheetArtifact 消费):渲染为跨表头合并的大标题,表头与数据整体下移一行 */
  title?: string
}

function textColor(theme: OfficeRenderTheme): string {
  return theme.text
}

interface InlineTextStyle {
  color?: string
  size?: number
  bold?: boolean
}

/** 行内 emphasis 片段映射为 docx TextRun:基础样式(颜色/字号/表头加粗)恒定,加粗/斜体/代码标记叠加其上。 */
function inlineSpansToTextRuns(text: string, base: InlineTextStyle): TextRun[] {
  const spans = parseInlineEmphasis(text)
  if (spans.length === 0) spans.push({ text: '' })
  return spans.map(span =>
    new TextRun({
      text: span.text,
      color: base.color,
      size: base.size,
      bold: span.bold || base.bold || undefined,
      italics: span.italics || undefined,
      font: span.code ? 'Consolas' : undefined,
    }),
  )
}

function paragraphFromBlock(block: MarkdownBlock, theme: OfficeRenderTheme): Paragraph {
  if (block.kind === 'heading') {
    const heading = block.level === 1
      ? HeadingLevel.HEADING_1
      : block.level === 2
        ? HeadingLevel.HEADING_2
        : HeadingLevel.HEADING_3
    return new Paragraph({
      heading,
      // 标题孤行控制:keepNext 让标题与后文同页,keepLines 防止标题自身跨页拆行
      keepNext: true,
      keepLines: true,
      spacing: { before: block.level === 1 ? 240 : 160, after: 80 },
      children: inlineSpansToTextRuns(block.text, { color: theme.primaryDark }),
    })
  }
  if (block.kind === 'bullet') {
    return new Paragraph({
      bullet: { level: 0 },
      widowControl: true,
      spacing: { after: 80 },
      children: inlineSpansToTextRuns(block.text, { color: textColor(theme) }),
    })
  }
  if (block.kind === 'paragraph') {
    return new Paragraph({
      widowControl: true,
      spacing: { after: 100, line: 320 },
      children: inlineSpansToTextRuns(block.text, { color: textColor(theme) }),
    })
  }
  throw new Error('table blocks must be rendered as a table')
}

/** 围栏代码块渲染为等宽底纹代码段:每行一个段落,保留缩进与空行,短块整体不跨页拆行。 */
function docxCodeBlock(block: Extract<MarkdownBlock, { kind: 'code' }>, theme: OfficeRenderTheme): Paragraph[] {
  const lines = block.text.split('\n')
  const keepTogether = lines.length <= 6
  return lines.map((rawLine, index) => {
    const line = rawLine.replace(/\t/g, '    ')
    return new Paragraph({
      keepLines: keepTogether,
      shading: { type: ShadingType.CLEAR, fill: theme.surfaceAlt },
      spacing: {
        before: index === 0 ? 120 : 0,
        after: index === lines.length - 1 ? 120 : 0,
        line: 276,
      },
      indent: { left: 120, right: 120 },
      children: [
        new TextRun({
          text: line.length > 0 ? line : ' ',
          font: 'Consolas',
          size: 18,
          color: textColor(theme),
        }),
      ],
    })
  })
}

function docxTable(table: MarkdownTable, theme: OfficeRenderTheme): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    style: 'TableGrid',
    rows: [table.headers, ...table.rows].map((row, rowIndex) =>
      new TableRow({
        tableHeader: rowIndex === 0,
        cantSplit: true,
        children: row.map(cell =>
          new TableCell({
            verticalAlign: VerticalAlign.CENTER,
            shading: rowIndex === 0
              ? { type: ShadingType.CLEAR, fill: theme.primary }
              : rowIndex % 2 === 0
                ? { type: ShadingType.CLEAR, fill: theme.surface }
                : undefined,
            children: [
              new Paragraph({
                spacing: { before: 40, after: 40 },
                children: inlineSpansToTextRuns(cell, {
                  bold: rowIndex === 0,
                  color: rowIndex === 0 ? 'FFFFFF' : textColor(theme),
                  size: rowIndex === 0 ? 20 : 18,
                }),
              }),
            ],
          }),
        ),
      }),
    ),
  })
}

/** document 图片占位的嵌入上限(px):等比缩放到这个框内,不放大、不变形 */
const DOCX_IMAGE_MAX_WIDTH = 480
const DOCX_IMAGE_MAX_HEIGHT = 640

async function docxImageBlock(block: Extract<MarkdownBlock, { kind: 'image' }>, mediaState: { usedGif: boolean }): Promise<Paragraph> {
  const loaded = await loadImageAsset(block.src)
  if (!loaded.ok) throw new Error(loaded.error)
  const { asset } = loaded
  // GIF 不再失败关闭（inc-101）：docx 8.5 把媒体部件键硬编码为 .png，
  // renderDocumentArtifact 末尾由 repairDocxGifMedia 按文件头魔数做最小后处理
  // （改名 + rels + content types），落真实 .gif 部件，与演示文稿/电子表格一致。
  if (asset.format === 'gif') mediaState.usedGif = true
  const scale = Math.min(DOCX_IMAGE_MAX_WIDTH / asset.width, DOCX_IMAGE_MAX_HEIGHT / asset.height, 1)
  const width = Math.max(1, Math.round(asset.width * scale))
  const height = Math.max(1, Math.round(asset.height * scale))
  const alt = block.alt.trim() || '图片'
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 120, after: 120 },
    children: [
      new ImageRun({
        data: asset.buffer,
        transformation: { width, height },
        altText: { name: alt, description: alt, title: alt },
      }),
    ],
  })
}

export async function renderDocumentArtifact(input: OfficeRenderInput): Promise<Buffer> {
  const blocks = parseMarkdownBlocks(input.content)
  const titleBlock = blocks.find(block => block.kind === 'heading' && block.level === 1)
    ?? blocks.find(block => block.kind === 'heading')
  const title = titleBlock && titleBlock.kind === 'heading'
    ? titleBlock.text
    : input.filenameStem
  const children: Array<Paragraph | Table> = []
  const mediaState = { usedGif: false }
  for (const block of blocks) {
    if (block.kind === 'table') {
      children.push(docxTable(block.table, input.theme))
    } else if (block.kind === 'image') {
      children.push(await docxImageBlock(block, mediaState))
    } else if (block.kind === 'code') {
      children.push(...docxCodeBlock(block, input.theme))
    } else {
      children.push(paragraphFromBlock(block, input.theme))
    }
  }

  const document = new Document({
    title,
    subject: input.theme.label,
    creator: 'New World',
    lastModifiedBy: 'New World',
    description: `New World ${input.theme.id} template`,
    styles: {
      default: {
        document: {
          run: {
            font: input.theme.fontFamily,
            size: 21,
            color: textColor(input.theme),
          },
          paragraph: {
            spacing: { line: 320, after: 100 },
          },
        },
      },
      paragraphStyles: [
        {
          id: 'Title',
          name: 'Title',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: {
            font: input.theme.titleFontFamily,
            size: 36,
            bold: true,
            color: input.theme.primaryDark,
          },
          paragraph: { spacing: { before: 80, after: 240 } },
        },
        {
          id: 'Heading1',
          name: 'Heading 1',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: {
            font: input.theme.titleFontFamily,
            size: 30,
            bold: true,
            color: input.theme.primaryDark,
          },
          paragraph: { spacing: { before: 240, after: 120 } },
        },
        {
          id: 'Heading2',
          name: 'Heading 2',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: {
            font: input.theme.titleFontFamily,
            size: 25,
            bold: true,
            color: input.theme.primary,
          },
          paragraph: { spacing: { before: 200, after: 100 } },
        },
      ],
    },
    sections: [
      {
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                border: {
                  bottom: {
                    color: input.theme.border,
                    style: BorderStyle.SINGLE,
                    size: 4,
                    space: 4,
                  },
                },
                children: [
                  new TextRun({
                    text: title,
                    bold: true,
                    color: input.theme.primary,
                    size: 18,
                  }),
                  new TextRun({
                    text: `   |   ${input.theme.label}`,
                    color: input.theme.muted,
                    size: 16,
                  }),
                ],
              }),
            ],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({ text: '第 ', color: input.theme.muted, size: 16 }),
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    color: input.theme.primary,
                    size: 16,
                  }),
                  new TextRun({ text: ' 页 / 共 ', color: input.theme.muted, size: 16 }),
                  new TextRun({
                    children: [PageNumber.TOTAL_PAGES],
                    color: input.theme.primary,
                    size: 16,
                  }),
                  new TextRun({ text: ' 页', color: input.theme.muted, size: 16 }),
                ],
              }),
            ],
          }),
        },
        properties: {
          page: {
            margin: {
              top: 1134,
              right: 1134,
              bottom: 1020,
              left: 1134,
              header: 540,
              footer: 540,
              gutter: 0,
            },
          },
        },
        children,
      },
    ],
  })

  let buffer = await Packer.toBuffer(document)
  if (mediaState.usedGif) {
    try {
      buffer = (await repairDocxGifMedia(buffer)).buffer
    } catch (error) {
      throw new Error(
        '文档成品 GIF 媒体部件后处理修复失败:' + (error as Error).message +
          '。请把图片转为 PNG/JPEG 后重试,或在演示文稿/电子表格成品中使用 GIF。',
      )
    }
  }
  return buffer
}

function uniqueHeaders(headers: string[]): string[] {
  const used = new Map<string, number>()
  return headers.map((header, index) => {
    const base = header.trim() || `列${index + 1}`
    const count = used.get(base) ?? 0
    used.set(base, count + 1)
    return count === 0 ? base : `${base}_${count + 1}`
  })
}

function columnLetter(column: number): string {
  let value = column
  let result = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    result = String.fromCharCode(65 + remainder) + result
    value = Math.floor((value - 1) / 26)
  }
  return result
}

/** spreadsheet 图片列的嵌入上限(px):等比缩放到这个框内,不放大、不变形 */
const XLSX_IMAGE_MAX_WIDTH_PX = 160
const XLSX_IMAGE_MAX_HEIGHT_PX = 120

export async function renderSpreadsheetArtifact(input: OfficeRenderInput): Promise<Buffer> {
  const rows = parseCsvRows(input.content)
  if (rows.length === 0 || rows[0].length === 0) {
    throw new Error('CSV 至少需要一行表头')
  }

  // 标题行(inc-76):可选的跨表头合并大标题,表头/数据整体下移一行。
  // 合并范围始终落在数据表区域之外(OOXML 表格区域内不允许合并单元格)。
  const title = input.title?.trim() ?? ''
  const titleOffset = title ? 1 : 0

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'New World'
  workbook.lastModifiedBy = 'New World'
  workbook.created = new Date()
  workbook.modified = new Date()
  workbook.title = input.filenameStem
  workbook.subject = input.theme.label
  const worksheet = workbook.addWorksheet('Sheet1', {
    properties: { tabColor: { argb: `FF${input.theme.primary}` } },
    views: [{ state: 'frozen', ySplit: 1 + titleOffset, activeCell: title ? 'A3' : 'A2', showGridLines: false }],
  })

  const headers = uniqueHeaders(rows[0].map(cell => String(cell.value)))
  const body = rows.slice(1).map(row =>
    headers.map((_, index) => row[index]?.value ?? ''),
  )
  worksheet.addTable({
    name: 'NW_Data',
    ref: `A${1 + titleOffset}`,
    headerRow: true,
    style: {
      theme: 'TableStyleMedium2',
      showFirstColumn: false,
      showLastColumn: false,
      showRowStripes: true,
      showColumnStripes: false,
    },
    columns: headers.map(name => ({ name, filterButton: true })),
    rows: body,
  })
  worksheet.autoFilter = {
    from: { row: 1 + titleOffset, column: 1 },
    to: { row: Math.max(1, rows.length) + titleOffset, column: headers.length },
  }

  // 标题行渲染:跨表头合并大标题,主题色加粗;单列表格不合并(单元素合并无意义)
  if (title) {
    worksheet.getCell('A1').value = title
    worksheet.getRow(1).height = 30
    worksheet.getRow(1).alignment = { horizontal: 'center', vertical: 'middle' }
    worksheet.getCell('A1').font = {
      bold: true,
      size: 14,
      name: input.theme.fontFamily,
      color: { argb: `FF${input.theme.primary}` },
    }
    if (headers.length > 1) {
      worksheet.mergeCells(`A1:${columnLetter(headers.length)}1`)
    }
  }

  rows.forEach((row, rowIndex) => {
    row.forEach((cell, columnIndex) => {
      if (cell.numberFormat) {
        worksheet.getCell(rowIndex + 1 + titleOffset, columnIndex + 1).numFmt = cell.numberFormat
      }
    })
  })

  worksheet.getRow(1 + titleOffset).height = 24
  worksheet.getRow(1 + titleOffset).font = { bold: true, color: { argb: 'FFFFFFFF' }, name: input.theme.fontFamily, size: 11 }
  worksheet.getRow(1 + titleOffset).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: `FF${input.theme.primary}` },
  }
  worksheet.getRow(1 + titleOffset).alignment = { horizontal: 'center', vertical: 'middle' }
  for (let rowIndex = 2 + titleOffset; rowIndex <= rows.length + titleOffset; rowIndex++) {
    worksheet.getRow(rowIndex).height = 21
    worksheet.getRow(rowIndex).font = { name: input.theme.fontFamily, size: 10.5 }
    worksheet.getRow(rowIndex).alignment = { vertical: 'middle', wrapText: true }
    if (rowIndex % 2 === 0) {
      worksheet.getRow(rowIndex).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: `FF${input.theme.surfaceAlt}` },
      }
    }
  }

  headers.forEach((header, index) => {
    const values = body.map(row => String(row[index] ?? ''))
    const width = Math.min(40, Math.max(
      10,
      ...values.map(value => value.length * 1.4 + 4),
      header.length * 1.6 + 4,
    ))
    worksheet.getColumn(index + 1).width = width
    worksheet.getColumn(index + 1).alignment = {
      vertical: 'middle',
      wrapText: true,
    }
  })

  // 图片列:表头为「图片」/image/img 的列,单元格值按工作区相对路径嵌入 PNG/JPEG
  const imageColIndex = headers.findIndex(header => {
    const name = header.trim()
    return name === '图片' || name.toLowerCase() === 'image' || name.toLowerCase() === 'img'
  })
  if (imageColIndex >= 0) {
    let maxImageWidthPx = 0
    for (let bodyIndex = 0; bodyIndex < body.length; bodyIndex++) {
      const rawPath = String(body[bodyIndex][imageColIndex] ?? '').trim()
      if (!rawPath) continue
      const loaded = await loadImageAsset(rawPath)
      if (!loaded.ok) {
        throw new Error(`第 ${bodyIndex + 2} 行「图片」列加载失败：${loaded.error}`)
      }
      const { asset } = loaded
      const scale = Math.min(XLSX_IMAGE_MAX_WIDTH_PX / asset.width, XLSX_IMAGE_MAX_HEIGHT_PX / asset.height, 1)
      const displayWidth = Math.max(1, Math.round(asset.width * scale))
      const displayHeight = Math.max(1, Math.round(asset.height * scale))
      maxImageWidthPx = Math.max(maxImageWidthPx, displayWidth)
      const imageId = workbook.addImage({
        extension: asset.format,
        base64: asset.buffer.toString('base64'),
      })
      worksheet.addImage(imageId, {
        tl: { col: imageColIndex, row: bodyIndex + 1 + titleOffset },
        ext: { width: displayWidth, height: displayHeight },
        editAs: 'oneCell',
      })
      const rowIndex = bodyIndex + 2 + titleOffset
      worksheet.getRow(rowIndex).height = Math.max(21, displayHeight * 0.75 + 6)
      worksheet.getCell(rowIndex, imageColIndex + 1).value = ''
    }
    if (maxImageWidthPx > 0) {
      worksheet.getColumn(imageColIndex + 1).width = Math.min(60, Math.max(12, (maxImageWidthPx + 8) / 7))
    }
  }

  for (let columnIndex = 1; columnIndex < rows[0].length; columnIndex++) {
    const values = rows.slice(1).map(row => parseCsvCell(String(row[columnIndex]?.value ?? '')).value)
    if (values.length < 2 || values.some(value => typeof value !== 'number')) continue
    const letter = columnLetter(columnIndex + 1)
    worksheet.addConditionalFormatting({
      ref: `${letter}${2 + titleOffset}:${letter}${rows.length + titleOffset}`,
      rules: [
        {
          type: 'dataBar',
          priority: 1,
          gradient: true,
          showValue: true,
          border: false,
          minLength: 0,
          maxLength: 100,
          cfvo: [{ type: 'min' }, { type: 'max' }],
        },
      ],
    })
  }

  worksheet.pageSetup = {
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.35, right: 0.35, top: 0.55, bottom: 0.55, header: 0.2, footer: 0.2 },
    printTitlesRow: title ? '2:2' : '1:1',
  }
  worksheet.headerFooter = {
    differentFirst: false,
    differentOddEven: false,
    oddHeader: `&L&"${input.theme.fontFamily}"&B${input.filenameStem}&R${input.theme.label}`,
    oddFooter: '&LNew World&C&D&R第 &P 页 / 共 &N 页',
    evenHeader: '',
    evenFooter: '',
    firstHeader: '',
    firstFooter: '',
  }

  return Buffer.from(await workbook.xlsx.writeBuffer())
}

interface SlideImage {
  alt: string
  src: string
}

interface SlideCode {
  lang: string
  lines: string[]
}

interface SlideBlock {
  title: string
  bullets: string[]
  table?: MarkdownTable
  image?: SlideImage
  code?: SlideCode
}

function toSlideBlock(raw: string): SlideBlock {
  const blocks = parseMarkdownBlocks(raw)
  let title = ''
  const bullets: string[] = []
  let table: MarkdownTable | undefined
  let image: SlideImage | undefined
  let code: SlideCode | undefined
  let codeOverflow = false
  for (const block of blocks) {
    if (!title && (block.kind === 'heading' || block.kind === 'paragraph')) {
      title = block.text
    } else if (block.kind === 'bullet' || block.kind === 'paragraph' || block.kind === 'heading') {
      bullets.push(block.text)
    } else if (block.kind === 'table' && !table) {
      table = block.table
    } else if (block.kind === 'image') {
      const item: SlideImage = { alt: block.alt.trim(), src: block.src }
      if (!image) {
        image = item
      } else {
        bullets.push(`【图片未嵌入：${item.alt || item.src}】（每页最多嵌入一张图片）`)
      }
    } else if (block.kind === 'code') {
      if (!code) {
        code = { lang: block.lang, lines: block.text.split('\n') }
      } else if (!codeOverflow) {
        codeOverflow = true
        bullets.push('【另有代码块未嵌入：每页最多展示一个代码块】')
      }
    }
  }
  // 表格与图片同页时以表格为准,图片降级为占位说明,避免静默丢弃
  if (table && image) {
    bullets.push(`【图片未嵌入：${image.alt || image.src}】（与表格同页时以表格为准）`)
    image = undefined
  }
  // 代码块与表格/图片同页时同样降级为占位说明,不静默丢弃
  if (code && table) {
    bullets.push('【代码未嵌入：与表格同页时以表格为准】')
    code = undefined
  }
  if (code && image) {
    bullets.push('【代码未嵌入：与图片同页时以图片为准】')
    code = undefined
  }
  return {
    title: title
      || (code ? (code.lang ? `代码示例（${code.lang}）` : '代码示例') : '未命名'),
    bullets,
    table,
    image,
    code,
  }
}

function addChrome(
  pptx: PptxGenJS,
  slide: PptxGenJS.Slide,
  theme: OfficeRenderTheme,
  title: string,
  slideNumber: number,
): void {
  slide.addShape(pptx.ShapeType.rect, {
    x: 0,
    y: 0,
    w: 0.16,
    h: 7.5,
    fill: { color: theme.primary },
    line: { color: theme.primary, transparency: 100 },
  })
  slide.addText(title, {
    x: 0.72,
    y: 0.56,
    w: 11.8,
    h: 0.7,
    fontFace: theme.titleFontFamily,
    fontSize: 25,
    bold: true,
    color: theme.primaryDark,
    margin: 0,
    breakLine: false,
  })
  slide.addShape(pptx.ShapeType.line, {
    x: 0.72,
    y: 1.34,
    w: 11.9,
    h: 0,
    line: { color: theme.border, width: 1 },
  })
  slide.addText('NEW WORLD', {
    x: 0.72,
    y: 7.04,
    w: 2.2,
    h: 0.2,
    fontFace: theme.fontFamily,
    fontSize: 7.5,
    bold: true,
    color: theme.muted,
    margin: 0,
  })
  slide.addText(String(slideNumber), {
    x: 12.1,
    y: 7.02,
    w: 0.48,
    h: 0.22,
    fontFace: theme.fontFamily,
    fontSize: 8,
    color: theme.muted,
    align: 'right',
    margin: 0,
  })
}

function addTableAndChart(
  pptx: PptxGenJS,
  slide: PptxGenJS.Slide,
  table: MarkdownTable,
  theme: OfficeRenderTheme,
): void {
  const maxRows = 8
  const limitedRows = table.rows.slice(0, maxRows)
  const series = numericSeriesFromTable({ headers: table.headers, rows: limitedRows })
  const hasChart = series.length > 0
  const rows = [table.headers, ...limitedRows].map((row, rowIndex) =>
    row.map(cell => ({
      text: cell,
      options: {
        bold: rowIndex === 0,
        color: rowIndex === 0 ? 'FFFFFF' : theme.text,
        fill: { color: rowIndex === 0 ? theme.primary : theme.surface },
        fontFace: theme.fontFamily,
        fontSize: rowIndex === 0 ? 9 : 8.5,
        margin: 0.06,
      },
    })),
  )
  slide.addTable(rows, {
    x: 0.72,
    y: 1.55,
    w: hasChart ? 5.9 : 11.8,
    h: Math.min(4.4, 0.42 + limitedRows.length * 0.42),
    border: { color: theme.border, pt: 0.7 },
    rowH: 0.38,
    autoPage: false,
    valign: 'middle',
  })

  if (hasChart) {
    slide.addChart(pptx.ChartType.bar, series, {
      x: 7.0,
      y: 1.45,
      w: 5.45,
      h: 4.7,
      showTitle: false,
      showLegend: series.length > 1,
      showValue: false,
      chartColors: [theme.accent, theme.highlight, theme.primary],
      catAxisLabelFontFace: theme.fontFamily,
      catAxisLabelFontSize: 8,
      valAxisLabelFontFace: theme.fontFamily,
      valAxisLabelFontSize: 8,
      catAxisLineShow: false,
      valAxisLineShow: false,
      valGridLine: { color: theme.border, size: 0.5 },
      legendPos: 'b',
      legendFontFace: theme.fontFamily,
      legendFontSize: 8,
      border: { color: theme.border, pt: 0.5 },
    })
  }
}

/** presentation 图片占位的嵌入上限(inch):等比缩放到这个框内,不放大、不变形 */
const PPTX_IMAGE_MAX_WIDTH_IN = 8.0
const PPTX_IMAGE_MAX_HEIGHT_IN = 4.2
const PPTX_IMAGE_DPI = 96

/** format → mime:pptxgenjs 从 data URL 的 mime 提取媒体部件扩展名(png/jpeg/gif 均有内置 content type) */
const IMAGE_MIME_BY_FORMAT: Record<MediaFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
}

async function addSlideImage(
  pptx: PptxGenJS,
  slide: PptxGenJS.Slide,
  image: SlideImage,
  theme: OfficeRenderTheme,
  bullets: string[],
): Promise<void> {
  const loaded = await loadImageAsset(image.src)
  if (!loaded.ok) throw new Error(loaded.error)
  const { asset } = loaded
  const mime = IMAGE_MIME_BY_FORMAT[asset.format]
  const naturalW = asset.width / PPTX_IMAGE_DPI
  const naturalH = asset.height / PPTX_IMAGE_DPI
  const scale = Math.min(PPTX_IMAGE_MAX_WIDTH_IN / naturalW, PPTX_IMAGE_MAX_HEIGHT_IN / naturalH, 1)
  const w = naturalW * scale
  const h = naturalH * scale
  const x = (13.33 - w) / 2
  const y = 1.7
  slide.addImage({
    data: `${mime};base64,${asset.buffer.toString('base64')}`,
    x,
    y,
    w,
    h,
    altText: image.alt || '图片',
  })
  if (bullets.length) {
    slide.addText(
      bullets.slice(0, 3).map(text => ({
        text,
        options: { bullet: true, breakLine: true },
      })),
      {
        x: 0.78,
        y: y + h + 0.15,
        w: 11.4,
        h: 7.35 - (y + h + 0.15),
        fontFace: theme.fontFamily,
        fontSize: 12,
        color: theme.text,
        valign: 'top',
        margin: 0,
      },
    )
  }
}

/** pptx 代码框最多展示的行数,超出部分以占位行说明,避免溢出幻灯片 */
const PPTX_CODE_MAX_LINES = 20

/** 代码块渲染为等宽代码框:主题浅底 + Consolas,下方保留至多 3 条要点。 */
function addCodeBox(
  pptx: PptxGenJS,
  slide: PptxGenJS.Slide,
  code: SlideCode,
  theme: OfficeRenderTheme,
  bullets: string[],
): void {
  const shown = code.lines.slice(0, PPTX_CODE_MAX_LINES)
  const omitted = code.lines.length - shown.length
  const display = shown.map(line => line.replace(/\t/g, '    '))
  if (omitted > 0) display.push(`…… 其余 ${omitted} 行未显示`)
  const boxHeight = Math.min(display.length * 0.19 + 0.3, 4.6)
  slide.addShape(pptx.ShapeType.rect, {
    x: 0.78,
    y: 1.56,
    w: 11.4,
    h: boxHeight,
    fill: { color: theme.surfaceAlt },
    line: { color: theme.surfaceAlt, transparency: 100 },
  })
  slide.addText(
    display.map(text => ({
      text: text.length > 0 ? text : ' ',
      options: { breakLine: true },
    })),
    {
      x: 0.98,
      y: 1.71,
      w: 11.0,
      h: boxHeight - 0.3,
      fontFace: 'Consolas',
      fontSize: 10.5,
      color: theme.text,
      margin: 0,
      valign: 'top',
      lineSpacingMultiple: 1.12,
    },
  )
  if (bullets.length > 0) {
    const bulletsY = 1.56 + boxHeight + 0.16
    slide.addText(
      bullets.slice(0, 3).map(text => ({
        text,
        options: { bullet: { indent: 18 }, breakLine: true },
      })),
      {
        x: 0.78,
        y: bulletsY,
        w: 11.4,
        h: Math.max(0.4, 6.85 - bulletsY),
        fontFace: theme.fontFamily,
        fontSize: 11,
        color: textColor(theme),
        margin: 0,
      },
    )
  }
}

export async function renderPresentationArtifact(input: OfficeRenderInput): Promise<Buffer> {
  const pptx = new PptxGenJS()
  pptx.layout = 'LAYOUT_WIDE'
  pptx.author = 'New World'
  pptx.company = 'New World'
  pptx.revision = '1'
  pptx.subject = input.theme.label
  pptx.title = input.filenameStem
  pptx.theme = {
    headFontFace: input.theme.titleFontFamily,
    bodyFontFace: input.theme.fontFamily,
  }
  pptx.defineSlideMaster({
    title: 'NW_CONTENT',
    background: { color: input.theme.surface },
    objects: [],
  })

  // 围栏感知切页:代码块内部的空行不把一页切成两页
  const rawBlocks = splitMarkdownSections(input.content)
  const slideBlocks = (rawBlocks.length ? rawBlocks : [input.content]).map(toSlideBlock)
  let slideNumber = 1

  if (slideBlocks.length === 0) {
    slideBlocks.push({ title: input.filenameStem, bullets: [] })
  }

  for (const block of slideBlocks) {
    const slide = pptx.addSlide({ masterName: 'NW_CONTENT' })
    slide.background = { color: input.theme.surface }
    addChrome(pptx, slide, input.theme, block.title, slideNumber++)

    if (block.image) {
      await addSlideImage(pptx, slide, block.image, input.theme, block.bullets)
      continue
    }

    if (block.code) {
      addCodeBox(pptx, slide, block.code, input.theme, block.bullets)
      continue
    }

    if (block.table) {
      addTableAndChart(pptx, slide, block.table, input.theme)
      if (block.bullets.length) {
        slide.addText(
          block.bullets.slice(0, 3).map(text => ({
            text,
            options: { bullet: true, breakLine: true },
          })),
          {
            x: 0.78,
            y: 6.18,
            w: 11.4,
            h: 0.68,
            fontFace: input.theme.fontFamily,
            fontSize: 9.5,
            color: input.theme.muted,
            margin: 0,
          },
        )
      }
      continue
    }

    const bulletChunks = block.bullets.length
      ? Array.from({ length: Math.ceil(block.bullets.length / 8) }, (_, index) =>
          block.bullets.slice(index * 8, index * 8 + 8),
        )
      : [[]]
    for (let index = 0; index < bulletChunks.length; index++) {
      const contentSlide = index === 0
        ? slide
        : pptx.addSlide({ masterName: 'NW_CONTENT' })
      if (index > 0) {
        contentSlide.background = { color: input.theme.surface }
        addChrome(
          pptx,
          contentSlide,
          input.theme,
          `${block.title}（续）`,
          slideNumber++,
        )
      }
      const bullets = bulletChunks[index]
      if (bullets.length > 0) {
        contentSlide.addText(
          bullets.map(text => ({
            text,
            options: {
              bullet: { indent: 18 },
              breakLine: true,
              paraSpaceAfterPt: 10,
            },
          })),
          {
            x: 0.78,
            y: 1.65,
            w: 11.4,
            h: 4.95,
            fontFace: input.theme.fontFamily,
            fontSize: bullets.length > 5 ? 16 : 18,
            color: input.theme.text,
            breakLine: false,
            valign: 'top',
            margin: 0.02,
          },
        )
      } else {
        contentSlide.addText('本页无正文', {
          x: 0.78,
          y: 2.0,
          w: 11.4,
          h: 0.6,
          fontFace: input.theme.fontFamily,
          fontSize: 12,
          color: input.theme.muted,
          margin: 0,
        })
      }
    }
  }

  const output = await pptx.write({ outputType: 'nodebuffer' })
  if (!Buffer.isBuffer(output)) {
    throw new Error('PPTX 生成器未返回 Buffer')
  }
  return output
}
