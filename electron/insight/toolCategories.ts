/**
 * 工具名 → 类别的单一分类器(P1-9 多维下钻共用)。
 *
 * 账本汇总(AgentRunMetrics.summarize 的工具类别分布)与多维下钻的
 * toolCategory 分桶必须同一口径,否则两处数字对不上。分类器是纯函数,
 * 无 I/O;类别枚举仍在 AgentRunMetrics(类型单一真源),这里只借类型,
 * 因此不产生运行时循环依赖。
 */
import type { AgentToolCategory } from './AgentRunMetrics'

export function categoryOf(toolName: string): AgentToolCategory {
  const name = toolName.toLowerCase()
  if (name.includes('mcp')) return 'mcp'
  if (name.includes('skill')) return 'skill'
  if (name.includes('artifact')) return 'artifact'
  if (name.includes('memory')) return 'memory'
  if (/(bash|shell|command|terminal|exec)/.test(name)) return 'shell'
  if (/(browser|screen)/.test(name)) return 'browser'
  if (/(web|search|fetch|http|url)/.test(name)) return 'web'
  if (/(read|write|edit|glob|grep|file|directory|folder)/.test(name)) return 'file'
  return 'other'
}
