/**
 * New World - memory_read 工具（渐进式披露第二/三层）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 *
 * 此前记忆召回的呈现方式是把 N 条记忆**全文**直接拼进 prompt：
 *
 *     ## 相关历史记忆
 *     1. （500 字全文）
 *     2. （500 字全文）
 *     …
 *
 * 召回 5 条就是 2500 字进上下文，而其中真正相关的往往只有 1 条 ——
 * 剩下 4 条在稀释模型的注意力，且在按 token 计费时是真金白银。
 *
 * claude-mem（120k star）的做法是反过来：先给一张"菜单"
 * （标题 + 类型 + 这条大概多少 token），模型自己判断要不要展开。
 * 这和本项目已有的 `load_skill` 是同一套逻辑：
 *   系统提示给 L1 摘要 → 模型判断相关 → 调工具拿 L2 正文
 *
 * 所以记忆也该这样：
 *   系统提示给「记忆索引」（memoryIndex 写入 prompt） → 模型判断相关 → 调本工具拿全文
 *
 * 【为什么只读、为什么 auto 放行】
 * 读自己的记忆没有任何副作用，也不需要确认 ——
 * 如果读记忆都要弹确认框，这个功能等于废掉（模型每轮都要读）。
 *
 * 【上限设计】
 * 单次最多 5 条。不限的话模型可能一次要 50 条，
 * 那和"全塞进 prompt"没有任何区别，渐进式披露就白做了。
 *
 * 【三通道语义（inc-232 口径统一）】
 *   · 参数错误 → ok:false 显式报错（工具入参错误必须被模型看见）；
 *   · 0 命中（所请求 id 全部不存在）→ ok:true + 如实的未找到文本 + 下一步建议 ——
 *     检索发生了、没有匹配，是合法结果而非系统失败（与 memory_search 的 0 命中
 *     纪律、openclaw memory_get 的 not_found/error 两态分立同构）；
 *   · 系统失败（存储/权限异常）→ ok:false + MemorySearchHealth 家族渲染
 *     （inc-228：「读取未完成 ≠ 该记忆不存在」）。
 */

import { LogManager } from '../../core/LogManager'
import { HermesMemory } from '../../hermes/HermesMemory'
import { MemoryFeedback } from '../../hermes/MemoryFeedback'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'
import { neutralizeUntrustedDelimiters } from './untrustedContent'
import { buildMemoryToolFailureError } from '../../hermes/MemorySearchHealth'

export const MemoryReadToolMetadata = {
  name: 'memory_read',
  description:
    '读取某条记忆的完整内容。系统提示里有一张「记忆索引」，列出了相关记忆的 id、' +
    '标题和大致 token 开销。当你判断某条记忆确实与当前任务相关时，用它的 id 调本工具取全文。' +
    '【不要一次取很多条】只取你真正需要的那 1-2 条；索引已经给了足够信息让你判断相关性。' +
    '【0 命中是合法结果】id 不存在时会如实告知并给出下一步建议（核对索引 / 换 memory_search 关键词），这不是系统错误。' +
    '单次最多 5 条。',
  parametersJson: {
    type: 'object',
    properties: {
      ids: {
        type: 'array',
        items: { type: 'string' },
        description: '要读取的记忆 id 数组（取自记忆索引，最多 5 个）',
      },
    },
    required: ['ids'],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'memory',
}

/** 单次最多取多少条 —— 与 HermesMemory.getMemoriesByIds 的默认上限一致 */
const MAX_IDS_PER_CALL = 5

export class MemoryReadTool implements PiPiTool {
  metadata = MemoryReadToolMetadata
  private log = LogManager.getInstance()

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const raw = args.ids
    if (!Array.isArray(raw) || raw.length === 0) {
      return { ok: false, result: '', error: '缺少参数 ids（字符串数组）' }
    }

    const ids = raw
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.trim())
      .filter(Boolean)

    if (ids.length === 0) {
      return { ok: false, result: '', error: 'ids 里没有有效的字符串' }
    }

    const requested = ids.length
    const capped = ids.slice(0, MAX_IDS_PER_CALL)

    try {
      const mem = HermesMemory.getInstance()
      const items = mem.getMemoriesByIds(capped, MAX_IDS_PER_CALL)

      if (items.length === 0) {
        // 【inc-232 not_found 口径统一】0 命中是合法结果（检索发生了，没有匹配），不是系统失败 ——
        // 与 memory_search 的 0 命中纪律、openclaw memory_get 的 not_found/error 两态分立同构。
        // ok:false 通道只保留给参数错误与系统失败：若「没找到」走失败通道，运行时会把它
        // 渲染成 Error: 单通道、检查点记成 failed 工具调用，污染失败信号，且模型无法区分
        // 「库里没有」与「记忆系统坏了」。诚实性由结果文本承载：未找到 + 合法结果声明 + 下一步建议。
        const notFoundLines = [
          `> 未找到：${capped.join(', ')}`,
          '',
          '> 检索已执行，库中没有匹配 —— 这是合法结果，不是系统错误。',
          '> 下一步：核对记忆索引中的 id 是否仍然有效（记忆可能已被压缩或淘汰）；',
          '> 或改用 memory_search 按关键词重新定位。',
        ]
        if (requested > MAX_IDS_PER_CALL) {
          notFoundLines.push(
            `> 本次请求 ${requested} 条，超出单次上限，只检索了前 ${MAX_IDS_PER_CALL} 条。如需更多请分批调用。`,
          )
        }
        return { ok: true, result: notFoundLines.join('\n') }
      }

      // 使用反馈（强信号）：模型主动展开 = 它自己判断这条与当前任务相关。
      // 只记真实命中的 id（未命中的不记 —— 不给不存在的记忆发证据）。fail-soft。
      try {
        MemoryFeedback.getInstance().recordExpand(items.map(m => m.id))
      } catch {
        /* 补充证据，异常不影响读取 */
      }

      const lines: string[] = []
      for (const m of items) {
        const typeLabel =
          m.type === 'core' ? '画像' : m.type === 'experience' ? '经验' : '对话'
        lines.push(`### [${typeLabel}] ${m.id}`)
        lines.push(`时间：${new Date(m.timestamp).toLocaleString('zh-CN')}`)
        // 【inc-190】memory_write 可由模型写入(记忆投毒面):回显前对内容/标签做定界符中和
        // 记忆是助手自身持久上下文:只中和定界符,不做语义包装,避免误伤合法记忆内容
        if (m.tags && m.tags.length > 0) lines.push(`标签：${neutralizeUntrustedDelimiters(m.tags.join(', '))}`)
        lines.push('')
        lines.push(neutralizeUntrustedDelimiters(m.content.trim()))
        lines.push('')
      }

      // 部分命中时明确说明，避免模型以为全都拿到了
      const missing = capped.filter((id) => !items.some((m) => m.id === id))
      if (missing.length > 0) {
        lines.push(`> 未找到：${missing.join(', ')}`)
      }
      if (requested > MAX_IDS_PER_CALL) {
        lines.push(
          `> 本次请求 ${requested} 条，超出单次上限，只返回了前 ${MAX_IDS_PER_CALL} 条。如需更多请分批调用。`,
        )
      }

      return { ok: true, result: lines.join('\n') }
    } catch (e) {
      this.log.error('[MemoryReadTool] 读取记忆失败', e)
      // 【inc-228】三态诚实失败(家族统一渲染) —— 读取未完成 ≠ 该记忆不存在
      return { ok: false, result: '', error: buildMemoryToolFailureError('read', e) }
    }
  }
}
