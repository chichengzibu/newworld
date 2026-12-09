/**
 * New World - ZIP 中央目录声明大小解析(纯解析、零依赖、零解压)
 *
 * 【要补的短板】备份预算与 Office 母版导入此前都通过 JSZip 私有的
 * `_data.uncompressedSize` 字段读取声明解压大小。该字段在 JSZip 官方
 * 类型定义(index.d.ts)中标注为私有,升级可能让这两条 fail-closed 防线
 * 静默失效。本模块直接解析 ZIP 中央目录,拿到每个条目声明的未解压大小,
 * 两个调用方从此不再依赖 JSZip 内部结构。
 *
 * 【信任模型】
 * 1. 只读中央目录元数据,从不解压任何条目内容;解析本身没有解压炸弹面,
 *    大小上限校验属于调用方策略。
 * 2. fail-closed:任何解析不出的形态(无 EOCD、截断、ZIP64 额外字段缺失
 *    或非法、偏移越界)都体现为 map 里缺条目或值为 null,由调用方决定
 *    是否整包拒绝 —— 备份预算无法确认即拒绝,母版导入降级为解压后复核。
 * 3. 条目名一律按 UTF-8 解码,并执行与 JSZip 相同的 utils.resolve 路径
 *    归一化(解析 "." / ".." / 空组件,越过根部的 ".." 直接丢弃):JSZip
 *    加载时对所有名字先 UTF-8 解码(loadOptions.decodeFileName 默认
 *    utf8.utf8decode,与 UTF-8 标志位无关)再 resolve,此处同口径保证键
 *    与 zip.files 一一对齐。resolve 是 JSZip 公开工具函数行为而非私有
 *    字段;即使未来其口径变化,对不上的条目也只降级为 fail-closed 拒绝。
 *    对非法 UTF-8 字节两者同样产出 U+FFFD,行为一致。
 *
 * 【ZIP64】中央目录未解压大小为 0xFFFFFFFF 时,真值取 ZIP64 额外字段
 * (header id 0x0001,首 8 字节为未解压大小);EOCD 的条目数 / 中央目录
 * 偏移为哨兵值时,读 EOCD 紧邻前方的 ZIP64 EOCD locator(0x07064b50)
 * 与 ZIP64 EOCD 记录(0x06064b50)取真实中央目录位置。
 */

/** 中央目录结束记录:PK\x05\x06 */
const EOCD_SIGNATURE = 0x06054b50
const EOCD_MIN_SIZE = 22
/** zip 注释最长 uint16,EOCD 必然落在文件末尾 22 + 65535 字节内 */
const MAX_ZIP_COMMENT_BYTES = 0xffff
/** ZIP64 中央目录定位器:PK\x06\x07,紧邻 EOCD 前方 20 字节 */
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50
const ZIP64_EOCD_LOCATOR_SIZE = 20
/** ZIP64 中央目录结束记录:PK\x06\x06 */
const ZIP64_EOCD_SIGNATURE = 0x06064b50
const ZIP64_EOCD_MIN_SIZE = 56
/** 中央目录文件头:PK\x01\x02 */
const CENTRAL_FILE_SIGNATURE = 0x02014b50
const CENTRAL_FILE_MIN_SIZE = 46
const UINT16_MAX = 0xffff
const UINT32_MAX = 0xffffffff
const ZIP64_EXTRA_FIELD_ID = 0x0001
/** ZIP64 额外字段首项(未解压大小)固定 8 字节 */
const ZIP64_UNCOMPRESSED_SIZE_FIELD = 8

interface Zip64CentralDirectory {
  entryCount: number
  centralDirOffset: number
}

/**
 * 解析 ZIP 中央目录,返回 条目名 → 声明未解压大小(字节) 的映射。
 *
 * - 值为 null:条目在中央目录里,但声明大小无法确认(ZIP64 哨兵值而无
 *   合法额外字段等),调用方应视为不可信。
 * - 条目不在 map:容器整体无法解析,或中央目录在该条目处截断。
 * - 非法输入 / 无 EOCD / 空输入:返回空 map。
 *
 * 本函数不抛异常、不解压、不触网、不落盘。同名条目后者覆盖前者,
 * 与 JSZip 对 zip.files 的赋值语义一致。
 */
export function readZipDeclaredSizes(buffer: Buffer): Map<string, number | null> {
  const sizes = new Map<string, number | null>()
  if (!buffer || buffer.length < EOCD_MIN_SIZE) return sizes

  const eocdOffset = findEndOfCentralDirectory(buffer)
  if (eocdOffset < 0) return sizes

  let entryCount = buffer.readUInt16LE(eocdOffset + 10)
  let centralDirOffset = buffer.readUInt32LE(eocdOffset + 16)
  if (entryCount === UINT16_MAX || centralDirOffset === UINT32_MAX) {
    const zip64 = readZip64CentralDirectory(buffer, eocdOffset)
    if (!zip64) return sizes
    entryCount = zip64.entryCount
    centralDirOffset = zip64.centralDirOffset
  }

  let pos = centralDirOffset
  for (let i = 0; i < entryCount; i++) {
    if (pos + CENTRAL_FILE_MIN_SIZE > buffer.length) break
    if (buffer.readUInt32LE(pos) !== CENTRAL_FILE_SIGNATURE) break
    const uncompressedSize = buffer.readUInt32LE(pos + 24)
    const nameLength = buffer.readUInt16LE(pos + 28)
    const extraLength = buffer.readUInt16LE(pos + 30)
    const commentLength = buffer.readUInt16LE(pos + 32)
    const nameStart = pos + CENTRAL_FILE_MIN_SIZE
    const extraStart = nameStart + nameLength
    if (extraStart + extraLength + commentLength > buffer.length) break
    const name = resolveEntryPath(buffer.toString('utf8', nameStart, extraStart))

    // 标准字段为哨兵值时真值在 ZIP64 额外字段;确认不了就如实给 null
    const declared = uncompressedSize === UINT32_MAX
      ? readZip64UncompressedSize(buffer, extraStart, extraLength)
      : uncompressedSize
    sizes.set(name, declared)
    pos = extraStart + extraLength + commentLength
  }
  return sizes
}

/**
 * 与 JSZip utils.resolve 同口径:按 "/" 切分,丢弃 "." 与非首尾的空组件,
 * ".." 弹出上一段(越过根部时弹空操作),保证键与 JSZip 加载后的
 * zip.files 对齐(JSZip 对 "../evil.txt" 的键是 "evil.txt")。
 */
function resolveEntryPath(name: string): string {
  const parts = name.split('/')
  const result: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part === '.' || (part === '' && i !== 0 && i !== parts.length - 1)) continue
    if (part === '..') {
      result.pop()
      continue
    }
    result.push(part)
  }
  return result.join('/')
}

/**
 * 从文件尾向前找 EOCD。注释长度字段必须与剩余字节数精确吻合,
 * 避免把压缩数据里偶然出现的签名当成 EOCD;搜索窗口被注释上限
 * (uint16)约束,最坏只扫 64 KiB。
 */
function findEndOfCentralDirectory(buffer: Buffer): number {
  const earliest = Math.max(0, buffer.length - EOCD_MIN_SIZE - MAX_ZIP_COMMENT_BYTES)
  for (let pos = buffer.length - EOCD_MIN_SIZE; pos >= earliest; pos--) {
    if (buffer.readUInt32LE(pos) !== EOCD_SIGNATURE) continue
    const commentLength = buffer.readUInt16LE(pos + 20)
    if (pos + EOCD_MIN_SIZE + commentLength !== buffer.length) continue
    return pos
  }
  return -1
}

/** EOCD 为哨兵值时,经 locator → ZIP64 EOCD 记录取真实条目数与中央目录偏移。 */
function readZip64CentralDirectory(buffer: Buffer, eocdOffset: number): Zip64CentralDirectory | null {
  const locatorOffset = eocdOffset - ZIP64_EOCD_LOCATOR_SIZE
  if (locatorOffset < 0) return null
  if (buffer.readUInt32LE(locatorOffset) !== ZIP64_EOCD_LOCATOR_SIGNATURE) return null
  const zip64EocdOffset = readUint64AsNumber(buffer, locatorOffset + 8)
  if (zip64EocdOffset === null) return null
  const recordOffset = zip64EocdOffset
  if (recordOffset + ZIP64_EOCD_MIN_SIZE > buffer.length) return null
  if (buffer.readUInt32LE(recordOffset) !== ZIP64_EOCD_SIGNATURE) return null
  const entryCount = readUint64AsNumber(buffer, recordOffset + 32)
  const centralDirOffset = readUint64AsNumber(buffer, recordOffset + 48)
  if (entryCount === null || centralDirOffset === null) return null
  return { entryCount, centralDirOffset }
}

/** 在额外字段里找 ZIP64 项,首项即未解压大小;缺失 / 截断 / 超安全整数 → null。 */
function readZip64UncompressedSize(buffer: Buffer, extraStart: number, extraLength: number): number | null {
  const end = extraStart + extraLength
  let pos = extraStart
  while (pos + 4 <= end) {
    const headerId = buffer.readUInt16LE(pos)
    const dataSize = buffer.readUInt16LE(pos + 2)
    const dataStart = pos + 4
    if (dataStart + dataSize > end) return null
    if (headerId === ZIP64_EXTRA_FIELD_ID) {
      if (dataSize < ZIP64_UNCOMPRESSED_SIZE_FIELD) return null
      return readUint64AsNumber(buffer, dataStart)
    }
    pos = dataStart + dataSize
  }
  return null
}

/** 8 字节小端整数;越界或超出 Number.MAX_SAFE_INTEGER → null(不猜)。 */
function readUint64AsNumber(buffer: Buffer, offset: number): number | null {
  if (offset < 0 || offset + 8 > buffer.length) return null
  const value = buffer.readBigUInt64LE(offset)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return Number(value)
}