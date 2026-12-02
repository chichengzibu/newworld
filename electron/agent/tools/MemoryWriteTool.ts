/**
 * New World - memory_write 工具（记忆自编辑）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个工具】
 *
 * 此前记忆只能被动写入：对话结束后由蒸馏流程提炼。
 * 模型本身没有任何手段修正记忆 —— 即使它发现"我记的这条是错的"，
 * 也只能干看着错误信息在后续每一轮里被注入上下文。
 *
 * Letta（25.6k star）的核心设计就是把「编辑记忆」做成显式的工具调用：
 * memory_insert / memory_replace / memory_rethink。
 * 模型可以在对话中随时更新对用户的理解，而不必等某个后台流程。
 *
 * 【关于"不做防投毒限制"的说明】
 *
 * Letta 的自编辑机制有公认风险：第三方代码评估指出，记忆正确性依赖
 * 工具规则、精确串替换、只读标志等多重兜底 —— 因为一个被提示注入
 * 策反的模型，可以改写自己的记忆，从而污染后续所有会话。
 *
 * 本实现**主动不设这些限制**。理由：
 *
 *   记忆的价值就在于能被修正。若限制成"只能追加不能改"，
 *   "记错了"就变成永久错误 —— 这比偶尔被污染更糟，
 *   因为污染至少还能被下一次正确写入覆盖。
 *
 * 代价如实承认：一次错误或恶意的改写会直接影响后续上下文。
 * 应对方式不是预防，是**可追溯**：每次增删改都写审计行，
 * 记下操作类型、目标 id、改动前后的内容摘要。出了问题能查到、能改回。
 *
 * 用追溯代替限制，是这里刻意的选择。
 */

import { app } from 'electron'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { LogManager } from '../../core/LogManager'
import { HermesMemory } from '../../hermes/HermesMemory'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'

export const MemoryWriteToolMetadata = {
  name: 'memory_write',
  description:
    '新增、修改或删除一条长期记忆。当用户明确表达了一条值得长期记住的偏好/约定/事实，' +
    '或者你发现之前记的某条记忆是错的时候，用这个工具更新它。\n' +
    'action=add: 新增（content 必填）\n' +
    'action=update: 修改（id 必填，content/importance/tags 至少给一个）\n' +
    'action=delete: 删除（id 必填）\n' +
    '【不要滥用】只记真正跨会话有价值的东西。一次性的任务细节不要写进长期记忆。' +
    '也不要把对话原文整段存进来 —— 提炼成一两句可复用的事实。',
  parametersJson: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['add', 'update', 'delete'],
        description: '操作类型',
      },
      id: {
        type: 'string',
        description: 'update / delete 时必填，要操作哪条记忆',
      },
      content: {
        type: 'string',
        description: 'add 必填；update 时用于替换正文。写成可复用的一两句事实，不要贴对话原文。',
      },
      importance: {
        type: 'number',
        description: '重要度 0-100。用户明确强调的偏好给 70+，一般事实 40-60。',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: '可选标签，便于后续检索',
      },
    },
    required: ['action'],
  },
  requiresPermission: true,
  domain: 'memory',
}

/** 审计用：把内容截断成摘要，避免审计文件被长文撑大 */
function summarize(text: string | undefined, max = 80): string {
  if (!text) return ''
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine
}

export class MemoryWriteTool implements PiPiTool {
  metadata = MemoryWriteToolMetadata
  private log = LogManager.getInstance()

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const action = String(args.action ?? '').trim()
    const mem = HermesMemory.getInstance()

    try {
      if (action === 'add') {
        const content = typeof args.content === 'string' ? args.content.trim() : ''
        if (!content) return { ok: false, result: '', error: 'action=add 时 content 必填' }

        const tags = Array.isArray(args.tags)
          ? args.tags.filter((t): t is string => typeof t === 'string')
          : undefined
        const item = mem.addExperienceMemory(content, tags)

        // 显式指定 importance（addExperienceMemory 默认 50）
        if (typeof args.importance === 'number') {
          mem.updateMemory(item.id, { importance: args.importance })
        }

        this.audit('add', item.id, '', summarize(content))
        return { ok: true, result: `已新增记忆 ${item.id}：${summarize(content, 60)}` }
      }

      if (action === 'update') {
        const id = typeof args.id === 'string' ? args.id.trim() : ''
        if (!id) return { ok: false, result: '', error: 'action=update 时 id 必填' }

        const before = mem.getAllMemories().find((m) => m.id === id)
        if (!before) return { ok: false, result: '', error: `记忆不存在：${id}` }

        const patch: { content?: string; importance?: number; tags?: string[] } = {}
        if (typeof args.content === 'string' && args.content.trim()) patch.content = args.content.trim()
        if (typeof args.importance === 'number') patch.importance = args.importance
        if (Array.isArray(args.tags)) {
          patch.tags = args.tags.filter((t): t is string => typeof t === 'string')
        }
        if (Object.keys(patch).length === 0) {
          return { ok: false, result: '', error: 'update 至少需要 content / importance / tags 之一' }
        }

        const ok = mem.updateMemory(id, patch)
        if (!ok) return { ok: false, result: '', error: `修改失败：${id}` }

        this.audit('update', id, summarize(before.content), summarize(patch.content))
        return { ok: true, result: `已更新记忆 ${id}` }
      }

      if (action === 'delete') {
        const id = typeof args.id === 'string' ? args.id.trim() : ''
        if (!id) return { ok: false, result: '', error: 'action=delete 时 id 必填' }

        const before = mem.getAllMemories().find((m) => m.id === id)
        if (!before) return { ok: false, result: '', error: `记忆不存在：${id}` }

        const r = mem.deleteMemory(id)
        if (!r.ok) return { ok: false, result: '', error: r.error ?? '删除失败' }

        // 删除是最危险的操作 —— 审计里把被删的全文摘要留下
        this.audit('delete', id, summarize(before.content), '')
        return { ok: true, result: `已删除记忆 ${id}` }
      }

      return { ok: false, result: '', error: `未知 action：${action}（只支持 add/update/delete）` }
    } catch (e) {
      this.log.error('[MemoryWriteTool] 执行失败', e)
      return { ok: false, result: '', error: `记忆操作出错：${String(e)}` }
    }
  }

  /**
   * 审计：每次增删改落一行到 openclaw.audit.jsonl。
   *
   * 【为什么一定要真写文件】
   * 这个工具刻意不加防投毒限制（见文件头说明），那么"出了问题能查回来"
   * 就是唯一的兜底手段。如果审计只写日志缓冲区，重启就没了，
   * 那等于既没有预防、也没有追溯 —— 两头都空。
   *
   * 落点与命令审计同一个目录，用户查的时候还是一个地方。
   * 写失败不阻断操作（记忆改动已经生效，回滚数据在日志里也有），
   * 但要打 warn 出来，不能让失败静默。
   */
  private audit(action: string, id: string, before: string, after: string): void {
    this.log.info('[MemoryWriteTool] 记忆被模型主动修改', { action, id, before, after })
    try {
      const file = path.join(app.getPath('userData'), 'audit', 'openclaw.audit.jsonl')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.appendFileSync(
        file,
        JSON.stringify({
          ts: new Date().toISOString(),
          kind: 'memory-edit',
          action,
          id,
          before,
          after,
        }) + '\n',
        'utf8',
      )
    } catch (e) {
      this.log.warn('[MemoryWriteTool] 审计写入失败（改动已生效）', { error: String(e) })
    }
  }
}
