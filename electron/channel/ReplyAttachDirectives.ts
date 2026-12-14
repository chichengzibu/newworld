/**
 * New World - channel / ReplyAttachDirectives (inc-326 附件指令标签消费面)
 *
 * 融合 openclaw rich-output-protocol 指令标签纪律(独立于 reply_to 投递指令的附件参照面):
 *   [[attach:<绝对路径>]] —— 回复携带一个本地文件附件(经根守卫与平台映射真实上传发出)。
 *
 * 标签为投递元数据: 投递前剥离, 永不展示给 IM 用户; 是否真的发出由 AttachDelivery 根守卫治理
 * (根外/不存在路径诚实丢弃, 本模块只做解析与剥离)。
 *
 * 纪律(与 ReplyDirectives 同族, 如实近似声明):
 *   - 仅格式良好的完整标签被消费; 畸形/未闭合/路径含右方括号或换行的标签原样保留;
 *   - 围栏代码块(``` / ~~~ 行)内的标签不消费(模型讲解语法不误发附件); 内联代码段不做判定(近似);
 *   - 路径消毒: trim; 空路径不消费; 去重保序(同路径多标签只发一次);
 *   - 有消费标签时对消息边界做修剪(前导空行/尾随空白); 无标签恒等返回。
 */

/** 附件路径码元上限(消毒截断口径; 超长标签视为畸形不消费) */
export const ATTACH_TAG_MAX_PATH_LENGTH = 1024

/** 标签正则: [[attach: + 路径(不含 ] 与换行, 1..1024 码元) + ]] */
const ATTACH_TAG_RE = /\[\[attach:([^\]\r\n]{1,1024})\]\]/g
/** 围栏行判定(``` / ~~~ 起始, 允许前导空白) */
const FENCE_LINE_RE = /^\s*(```|~~~)/

export interface AttachDirectiveParseResult {
  /** 标签剥离后的干净文本(有消费标签时做边界修剪; 无标签恒等) */
  text: string
  /** 消费到的附件路径(去重保序; 无 → []) */
  paths: string[]
}

/**
 * 附件指令解析(纯函数): 围栏内不消费; 消费标签剥离; 路径 trim + 去重保序。
 */
export function parseAttachDirectives(text: string): AttachDirectiveParseResult {
  if (!text || !text.includes('[[attach:')) return { text, paths: [] }
  const paths: string[] = []
  let consumed = 0
  let inFence = false
  const outLines: string[] = []
  for (const line of text.split('\n')) {
    if (FENCE_LINE_RE.test(line)) {
      inFence = !inFence
      outLines.push(line)
      continue
    }
    if (inFence) {
      outLines.push(line)
      continue
    }
    const stripped = line.replace(ATTACH_TAG_RE, (_match, rawPath: string) => {
      const cleaned = rawPath.trim()
      if (!cleaned) return _match
      consumed += 1
      if (!paths.includes(cleaned)) paths.push(cleaned)
      return ''
    })
    outLines.push(stripped)
  }
  if (consumed === 0) return { text, paths: [] }
  let result = outLines.join('\n')
  result = result.replace(/^(?:\s*\n)+/, '').replace(/\s+$/, '')
  return { text: result, paths }
}
