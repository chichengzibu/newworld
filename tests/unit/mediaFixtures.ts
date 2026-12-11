/**
 * 测试用媒体夹具:生成真实可嵌入的 PNG(带正确 CRC 与 zlib IDAT)。
 * 只服务单测/集成测试 —— 不进入产品代码。
 */
import * as zlib from 'node:zlib'

function crc32(buf: Buffer): number {
  const table: number[] = []
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  let crc = 0xffffffff
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(typeAndData))
  return Buffer.concat([len, typeAndData, crc])
}

/** 生成 width×height 的合法 PNG(RGB,无 alpha),像素带渐变便于区分 */
export function createTestPng(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type: RGB
  const stride = 1 + width * 3
  const raw = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = y * stride + 1 + x * 3
      raw[px] = (x * 7) % 256
      raw[px + 1] = (y * 11) % 256
      raw[px + 2] = ((x + y) * 13) % 256
    }
  }
  const idat = zlib.deflateSync(raw)
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))])
}

/** 简单 LZW:每个字面码前都发 CLEAR,字典永不增长,码宽恒为 3 bit —— 体积大但绝对合法 */
function lzwEncodeStable(pixels: number[]): Buffer {
  const CLEAR = 4
  const EOI = 5
  const codes: number[] = [CLEAR]
  for (const p of pixels) {
    codes.push(CLEAR, p)
  }
  codes.push(CLEAR, EOI)
  // 3-bit 码,LSB first 打包进字节流
  const bytes: number[] = []
  let acc = 0
  let bits = 0
  for (const code of codes) {
    acc |= code << bits
    bits += 3
    while (bits >= 8) {
      bytes.push(acc & 0xff)
      acc >>= 8
      bits -= 8
    }
  }
  if (bits > 0) bytes.push(acc & 0xff)
  // GIF 子块:每段 ≤255 字节,长度前缀,0x00 结束
  const out: number[] = []
  for (let i = 0; i < bytes.length; i += 255) {
    const part = bytes.slice(i, i + 255)
    out.push(part.length, ...part)
  }
  out.push(0)
  return Buffer.from(out)
}

/**
 * 生成 width×height 的合法 GIF89a:正确 LSD 尺寸、2 色全局色表(白/黑)、
 * 图像描述符、稳定 LZW 像素数据与 0x3B 结尾。像素为棋盘格便于肉眼/结构区分。
 * 只服务单测/集成测试 —— 不进入产品代码。
 */
export function createTestGif(width: number, height: number): Buffer {
  const header = Buffer.from('GIF89a', 'ascii')
  const lsd = Buffer.alloc(7)
  lsd.writeUInt16LE(width, 0)
  lsd.writeUInt16LE(height, 2)
  lsd[4] = 0x80 // GCT 存在,size 域 0 → 2 项
  lsd[5] = 0 // 背景色索引
  lsd[6] = 0 // 像素宽高比
  const gct = Buffer.from([0xff, 0xff, 0xff, 0x00, 0x00, 0x00]) // 白、黑
  const imgDesc = Buffer.alloc(10)
  imgDesc[0] = 0x2c // 图像描述符分隔符
  imgDesc.writeUInt16LE(0, 1) // left
  imgDesc.writeUInt16LE(0, 3) // top
  imgDesc.writeUInt16LE(width, 5)
  imgDesc.writeUInt16LE(height, 7)
  imgDesc[9] = 0 // 无局部色表、非隔行
  const pixels: number[] = []
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) pixels.push((x + y) % 2)
  }
  const lzw = lzwEncodeStable(pixels)
  const imgData = Buffer.concat([Buffer.from([2]), lzw]) // LZW 最小码长 2
  const trailer = Buffer.from([0x3b])
  return Buffer.concat([header, lsd, gct, imgDesc, imgData, trailer])
}
