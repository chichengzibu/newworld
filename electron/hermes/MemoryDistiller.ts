/**
 * New World — MemoryDistiller（LLM 记忆提炼 + 自进化闭环）
 * ═══════════════════════════════════════════════════════════════
 * 【要解决的问题】
 * 旧实现靠中文正则门控：
 *   /(文件|文件夹|创建|整理|习惯|偏好)/.test(content)
 * 命中就把「用户原话 + AI 回复前 500 字」整段塞进记忆库。
 *
 * 三个后果：
 *   ① 与语义无关 —— "帮我删除这个文件" 会沉淀（确实是操作），
 *      但 "我以后都用中文回复我" 不会（没有关键词），而后者才是真偏好。
 *   ② 存的是原文流水账，不是结论 —— 十轮对话存十条，值不值全看运气。
 *   ③ 无法归并 —— 同一件事说五遍就有五条记忆，互相稀释。
 *
 * 【本模块做什么】
 *   用一次轻量 LLM 调用，把一段对话提炼成 **0~2 条结构化记忆**：
 *     { content, importance, kind }
 *   没有值得记的就返回空数组 —— 宁可少记，不要记废话。
 *
 * 【与 SelfLearner 的分工（X1 边界延续）】
 *   SelfLearner  = 执行侧学习（我做了什么操作 → 能不能固化成技能）
 *   Distiller    = 语义侧记忆（用户要什么 / 偏好什么 → 以后怎么服务他）
 *   两者数据不混，但 **技能落盘后会回调 `onSkillCreated` 写一条"我会这个了"的记忆**，
 *   让下次召回知道"这类任务我以前做过"，这是闭环的反向回路。
 *
 * 【红线】
 *   · 单例；LLM 不可用时静默降级（返回空），绝不阻塞聊天主链路
 *   · 超时 20s；失败只 warn
 *   · 不 import ChatManager（防循环依赖）
 */

import { LogManager } from '../core/LogManager'
import { LlmClient } from '../llm/LlmClient'
import { ModelManager } from '../models/ModelManager'
import { LlmConfigStore } from '../llm/LlmConfigStore'
import { ChatConfig } from '../chat/ChatConfig'
import type { LlmProvider } from '../llm/types'
import { parseConflictVerdict } from './MemoryConflict'
import type { ConflictPlan } from './MemoryConflict'
import { parseGraphExtraction } from './EntityGraph'
import { parseCommunitySummary } from './GraphCommunity'
import type { CommunitySummary } from './GraphCommunity'
import type { GraphExtraction } from './EntityGraph'

/** 提炼出的记忆（LLM 输出的结构化结果） */
export interface DistilledMemory {
  content: string
  /** 0-100，由 LLM 判断这条记忆有多重要 */
  importance: number
  /** preference=偏好/习惯；fact=事实；procedure=做法；correction=纠正 */
  kind: 'preference' | 'fact' | 'procedure' | 'correction'
}

const DISTILL_TIMEOUT_MS = 20_000
const MAX_DISTILL_INPUT_CHARS = 3000

const SYSTEM_PROMPT = `你是记忆提炼器。从这段对话里提取**值得长期记住**的信息。

规则：
- 只提取关于「用户」的稳定信息：偏好、习惯、常用路径/目录、工作方式、纠正过的错误做法。
- 不要提取一次性任务的具体内容（"帮我整理桌面" 不是记忆；"用户习惯把文件按类型归档到 D 盘" 才是）。
- 不要提取寒暄、确认、AI 自己的解释。
- 每条记忆必须是一句独立可读的陈述句，不超过 60 字。
- 最多 2 条。如果都不值得记，返回空数组。

importance 打分标准：
- 80-100：明确的长期偏好或反复纠正过的错误（说了多次）
- 50-79：一次性但明确的工作习惯
- 20-49：可能是习惯，但证据不足
- <20：不值得记（不要输出）

只返回 JSON，不要任何解释：
{"memories":[{"content":"...","importance":60,"kind":"preference"}]}`

/** 冲突裁决超时 —— 比提炼更短(裁决是单步判断)。 */
const CONFLICT_JUDGE_TIMEOUT_MS = 10_000

/**
 * 冲突裁决提示词(inc-207, 对齐 mem0 的 ADD/UPDATE/DELETE/NOOP)。
 * 安全默认: 拿不准 keep-both —— 宁多记不误删。
 */
const CONFLICT_SYSTEM_PROMPT = `
你是记忆冲突裁决器。给定一条新记忆和若干条既有记忆候选, 判断新记忆与最相关的既有记忆的关系。

裁决四值:
- supersede: 新记忆纠正或取代旧的(旧的已过时或错误) → 删除旧的, 存入新的
- reinforce: 新记忆与旧的说同一件事, 或新记忆是旧记忆的证据 → 不存新的, 旧记忆重要性上调
- keep-both: 两条相关但描述的是不同的事, 都值得保留 → 正常存入
- noop: 新记忆是旧记忆的纯重复, 没有新增信息 → 不存入

规则:
- 只输出一个裁决。supersede 与 reinforce 必须给出 targetId(既有记忆候选的 id)。
- 拿不准时输出 keep-both。

只返回 JSON, 不要任何解释:
{"verdict":"keep-both","targetId":"","reason":"一句话"}
`

/** 反思合成提示词(inc-207, Generative Agents 的 reflection)。 */
/** 图谱抽取超时(inc-209) —— 空闲窗口驱动, 比冲突裁决宽一些(输出长度更大) */
const GRAPH_EXTRACT_TIMEOUT_MS = 15_000

const GRAPH_EXTRACT_SYSTEM_PROMPT = `
你是知识图谱抽取器。从编号事实记忆中抽取实体与关系。

只输出一个 JSON 对象, 不要任何其他文字:
{"entities":[{"name":"实体名","kind":"类别"}],"relations":[{"from":"实体A名","to":"实体B名","label":"关系","confidence":0.9,"factIndex":0}]}

规则:
- kind 只能是: person(人员)/tool(工具)/project(项目)/place(地点)/org(组织)/concept(概念)/other(其他)
- 实体名是短名词(≤ 12 字), 必须在事实文本中出现或明显指代, 不要虚构
- 关系是短动词短语(≤ 8 字), 如: 使用/位于/负责/拥有/偏爱/属于
- from/to 必须是本次 entities 中出现的名字(字面一致)
- factIndex = 该关系溯源的事实编号(从 0 开始)
- confidence ∈ [0,1], 不确定时给 0.5
- 只抽取稳定信息: 一次性任务的临时细节不抽
- 没有可抽实体或关系时返回 {"entities":[],"relations":[]}
`
/** 社区摘要超时(inc-210) —— 空闲窗驱动, 比图谱抽取宽一些(输出是一段成文) */
const COMMUNITY_SUMMARY_TIMEOUT_MS = 20_000

const COMMUNITY_SUMMARY_SYSTEM_PROMPT = `
你是社区摘要器。下面是一组知识图谱实体及其内部关系, 这些实体属于同一个社区。
请为这个社区写一段摘要 —— 回答「这些实体是谁, 这一簇在讲什么」。

只输出一个 JSON 对象, 不要任何其他文字:
{"title":"社区名","summary":"一段摘要"}

规则:
- title 是短名词短语(≤ 12 字), 概括社区主题
- summary 是 2-4 句话(≤ 150 字), 描述社区里的主要实体、角色与关系
- 只归纳实体与关系中出现的信息, 不要虚构
- 信息太稀疏无法归纳时返回 {"title":"","summary":""}
`

const REFLECTION_SYSTEM_PROMPT = `
你是记忆反思器。下面是一组关于用户的同主题记忆, 请合成更高阶的洞察 —— 单条记忆之上, 被多条记忆共同支持的模式, 偏好或结论。

规则:
- 只合成至少被其中 2 条记忆支持的洞察。
- 每条洞察是一句独立可读的陈述句, 不超过 60 字。
- 最多 2 条。无法可靠合成时返回空数组。
- importance 打 50-80: 合成结论比单条记忆更高价值, 但低于明确的偏好或纠正。

只返回 JSON, 不要任何解释:
{"memories":[{"content":"...","importance":65,"kind":"fact"}]}
`

export class MemoryDistiller {
  private static instance: MemoryDistiller
  private log = LogManager.getInstance()
  private inFlight = 0
  private static readonly MAX_CONCURRENT = 2

  private constructor() {}

  public static getInstance(): MemoryDistiller {
    if (!MemoryDistiller.instance) MemoryDistiller.instance = new MemoryDistiller()
    return MemoryDistiller.instance
  }

  /**
   * 从一轮对话里提炼记忆。
   *
   * @returns 提炼结果；LLM 不可用/超时/解析失败一律返回 []（静默降级）
   */
  async distill(userText: string, assistantText: string): Promise<DistilledMemory[]> {
    const user = (userText ?? '').trim()
    const assistant = (assistantText ?? '').trim()
    if (!user) return []
    // 太短的对话不值得花一次 LLM 调用
    if (user.length + assistant.length < 20) return []
    if (this.inFlight >= MemoryDistiller.MAX_CONCURRENT) return []

    const resolved = this.resolveModel()
    if (!resolved) return []

    this.inFlight += 1
    try {
      const payload = [
        '## 用户说',
        user.slice(0, MAX_DISTILL_INPUT_CHARS),
        '',
        '## 助手回复',
        assistant.slice(0, MAX_DISTILL_INPUT_CHARS),
      ].join('\n')

      const res = await this.withTimeout(
        LlmClient.getInstance().chat({
          model: resolved.model,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: payload },
          ],
          temperature: 0.1,
          maxTokens: 400,
          ...(resolved.inline ? { config: resolved.inline } : {}),
          ...(resolved.provider ? { provider: resolved.provider } : {}),
        }),
        DISTILL_TIMEOUT_MS,
      )

      if (!res.ok || !res.content) return []
      return this.parse(res.content)
    } catch (e) {
      this.log.warn('[MemoryDistiller] 提炼失败（不阻塞主链路）', e)
      return []
    } finally {
      this.inFlight -= 1
    }
  }

  /**
   * 解析 LLM 输出。容忍 markdown 代码块包裹、前后多余文字。
   */
  parse(raw: string): DistilledMemory[] {
    let text = raw.trim()
    // 剥 ```json ... ``` 包裹
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/)
    if (fence) text = fence[1].trim()
    // 抓第一个 JSON 对象
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) return []
    let parsed: unknown
    try {
      parsed = JSON.parse(text.slice(start, end + 1))
    } catch {
      return []
    }
    const arr = (parsed as { memories?: unknown })?.memories
    if (!Array.isArray(arr)) return []

    const out: DistilledMemory[] = []
    for (const item of arr.slice(0, 2)) {
      const o = item as Record<string, unknown>
      const content = typeof o?.content === 'string' ? o.content.trim() : ''
      if (!content || content.length > 120) continue
      const importance = typeof o?.importance === 'number' ? Math.max(0, Math.min(100, Math.round(o.importance))) : 50
      if (importance < 20) continue
      const kindRaw = typeof o?.kind === 'string' ? o.kind : 'fact'
      const kind: DistilledMemory['kind'] =
        kindRaw === 'preference' || kindRaw === 'procedure' || kindRaw === 'correction' ? kindRaw : 'fact'
      out.push({ content, importance, kind })
    }
    return out
  }

  /**
   * 技能落盘后反哺记忆 —— 「我会做这件事了」。
   *
   * 【这是自进化闭环的反向回路】
   * 旧实现里 SelfLearner 写完 SKILL.md 就结束了，记忆库完全不知道。
   * 结果是：下次遇到同类任务，召回不到「我以前把这套流程固化成了技能」，
   * 于是又从头摸索一遍。
   *
   * 本方法生成一条 procedure 类型记忆，importance 80（技能是高价值沉淀），
   * 由调用方写入 HermesAdapter.store。
   */
  buildSkillMemory(skill: { name: string; description: string; triggerCondition: string; keywords: string[] }): DistilledMemory {
    const kw = skill.keywords?.length ? `（关键词：${skill.keywords.slice(0, 5).join('、')}）` : ''
    const trigger = skill.triggerCondition ? `触发场景：${skill.triggerCondition}。` : ''
    const content = `已固化为技能「${skill.name}」：${skill.description || skill.name}${trigger}${kw}`.slice(0, 200)
    return { content, importance: 80, kind: 'procedure' }
  }

  /**
   * 把提炼结果转换成 MemoryItem 可用的形态（保留 kind 到 tags）。
   */
  toMemoryTags(d: DistilledMemory, extra?: string[]): string[] {
    return [d.kind, 'distilled', ...(extra ?? [])]
  }

  /**
   * 写入冲突裁决(inc-207, 对齐 mem0 的 ADD/UPDATE/DELETE/NOOP)。
   *
   * LLM 不可用/超时/解析失败一律返回 null —— 调用方回退 keep-both
   * (宁多记不误删)。绝不抛, 绝不阻塞写入主链(红线同 distill)。
   */
  async adjudicateConflict(
    incoming: { content: string },
    candidates: ReadonlyArray<{ id: string; content: string; importance?: number; relation: string }>,
  ): Promise<ConflictPlan | null> {
    const resolved = this.resolveModel()
    if (!resolved || candidates.length === 0) return null
    if (this.inFlight >= MemoryDistiller.MAX_CONCURRENT) return null
    this.inFlight += 1
    try {
      const lines = ['## 新记忆', (incoming.content ?? '').trim(), '', '## 既有记忆候选']
      for (const c of candidates) {
        lines.push('- id: ' + c.id + ' | importance: ' + (c.importance ?? 50) + ' | 关联度: ' + c.relation)
        lines.push('  内容: ' + (c.content ?? '').trim().slice(0, 200))
      }
      const res = await this.withTimeout(
        LlmClient.getInstance().chat({
          model: resolved.model,
          messages: [
            { role: 'system', content: CONFLICT_SYSTEM_PROMPT },
            { role: 'user', content: lines.join('\n') },
          ],
          temperature: 0,
          maxTokens: 200,
          ...(resolved.inline ? { config: resolved.inline } : {}),
          ...(resolved.provider ? { provider: resolved.provider } : {}),
        }),
        CONFLICT_JUDGE_TIMEOUT_MS,
      )
      if (!res.ok || !res.content) return null
      return parseConflictVerdict(res.content, candidates.map((c) => c.id))
    } catch (e) {
      this.log.warn('[MemoryDistiller] 冲突裁决失败(回退 keep-both)', e)
      return null
    } finally {
      this.inFlight -= 1
    }
  }

  /**
   * 反思合成(inc-207, Generative Agents 的 reflection)。
   * 从一组同主题记忆里合成更高阶洞察; 失败/无 LLM 返回 [](静默降级)。
   */
  async synthesizeReflection(topic: { contents: readonly string[] }): Promise<DistilledMemory[]> {
    const resolved = this.resolveModel()
    if (!resolved || !topic?.contents?.length) return []
    if (this.inFlight >= MemoryDistiller.MAX_CONCURRENT) return []
    this.inFlight += 1
    try {
      const payload = topic.contents.map((c, i) => (i + 1) + '. ' + (c ?? '').trim().slice(0, 200)).join('\n')
      const res = await this.withTimeout(
        LlmClient.getInstance().chat({
          model: resolved.model,
          messages: [
            { role: 'system', content: REFLECTION_SYSTEM_PROMPT },
            { role: 'user', content: payload },
          ],
          temperature: 0.2,
          maxTokens: 300,
          ...(resolved.inline ? { config: resolved.inline } : {}),
          ...(resolved.provider ? { provider: resolved.provider } : {}),
        }),
        DISTILL_TIMEOUT_MS,
      )
      if (!res.ok || !res.content) return []
      return this.parse(res.content).slice(0, 2)
    } catch (e) {
      this.log.warn('[MemoryDistiller] 反思合成失败(不阻塞策展)', e)
      return []
    } finally {
      this.inFlight -= 1
    }
  }

  /**
   * 实体关系图谱抽取(inc-209, Graphiti 式 NER+RE 的融合取舍)。
   *
   * 从一批时序事实(数字编号)中抽取实体与关系; 严格 JSON 契约 + parseGraphExtraction 防御。
   * LLM 不可用/超时/解析失败一律 null —— 图谱不更新, 绝不拖垂策展(红线同 adjudicateConflict)。
   */
  async extractGraphFacts(facts: ReadonlyArray<{ id: string; value: string }>): Promise<GraphExtraction | null> {
    const resolved = this.resolveModel()
    if (!resolved || facts.length === 0) return null
    if (this.inFlight >= MemoryDistiller.MAX_CONCURRENT) return null
    this.inFlight += 1
    try {
      const lines = facts.map((f, i) => i + '. ' + (f.value ?? '').trim().slice(0, 200))
      const res = await this.withTimeout(
        LlmClient.getInstance().chat({
          model: resolved.model,
          messages: [
            { role: 'system', content: GRAPH_EXTRACT_SYSTEM_PROMPT },
            { role: 'user', content: lines.join('\n') },
          ],
          temperature: 0,
          maxTokens: 500,
          ...(resolved.inline ? { config: resolved.inline } : {}),
          ...(resolved.provider ? { provider: resolved.provider } : {}),
        }),
        GRAPH_EXTRACT_TIMEOUT_MS,
      )
      if (!res.ok || !res.content) return null
      return parseGraphExtraction(res.content)
    } catch (e) {
      this.log.warn('[MemoryDistiller] 图谱抽取失败(图谱不更新, 不影响策展)', e)
      return null
    } finally {
      this.inFlight -= 1
    }
  }
  /**
   * 社区摘要(inc-210, GraphRAG 式 community reports)。
   *
   * 输入 = 社区成员实体(名+类别) + 内部关系; 严格 JSON 契约 + parseCommunitySummary 防御。
   * LLM 不可用/超时/解析失败一律 null —— 社区不更新, 绝不拖垂策展(红线同 extractGraphFacts)。
   * LLM 显式返回空串(信息不足以归纳)同样按 null 处理(调用方计 failed)。
   */
  async summarizeCommunity(
    members: ReadonlyArray<{ name: string; kind: string }>,
    relations: ReadonlyArray<{ from: string; to: string; label: string }>,
  ): Promise<CommunitySummary | null> {
    const resolved = this.resolveModel()
    if (!resolved || members.length === 0) return null
    if (this.inFlight >= MemoryDistiller.MAX_CONCURRENT) return null
    this.inFlight += 1
    try {
      const lines: string[] = ['## 实体']
      members.slice(0, 30).forEach((m, i) => lines.push((i + 1) + '. ' + m.name + ' (' + m.kind + ')'))
      lines.push('## 关系')
      const rels = relations.slice(0, 40)
      if (rels.length === 0) lines.push('(无)')
      for (const r of rels) lines.push(r.from + ' --' + r.label + '--> ' + r.to)
      const res = await this.withTimeout(
        LlmClient.getInstance().chat({
          model: resolved.model,
          messages: [
            { role: 'system', content: COMMUNITY_SUMMARY_SYSTEM_PROMPT },
            { role: 'user', content: lines.join('\n') },
          ],
          temperature: 0,
          maxTokens: 300,
          ...(resolved.inline ? { config: resolved.inline } : {}),
          ...(resolved.provider ? { provider: resolved.provider } : {}),
        }),
        COMMUNITY_SUMMARY_TIMEOUT_MS,
      )
      if (!res.ok || !res.content) return null
      const parsed = parseCommunitySummary(res.content)
      if (!parsed || (!parsed.title && !parsed.summary)) return null
      return parsed
    } catch (e) {
      this.log.warn('[MemoryDistiller] 社区摘要失败(社区不更新, 不影响策展)', e)
      return null
    } finally {
      this.inFlight -= 1
    }
  }
  private resolveModel(): { model: string; provider?: LlmProvider; inline?: { provider: LlmProvider; apiKey?: string; apiBaseUrl?: string } } | null {
    try {
      const chatConfig = ChatConfig.getInstance()
      const providerId = chatConfig.getLastProvider()
      const modelId = chatConfig.getLastModel()
      const manager = ModelManager.getInstance()

      const mp = providerId ? manager.getProvider(providerId) : manager.getEnabledProviders()[0]
      if (mp?.enabled) {
        const firstUsable = mp.models?.find((m) => !m.disabled)?.id
        const provider = (mp.type as LlmProvider) ?? 'openai'
        return {
          model: modelId || mp.defaultModel || firstUsable || 'gpt-4o-mini',
          inline: { provider, apiKey: mp.apiKey, apiBaseUrl: mp.baseUrl },
        }
      }

      const active = LlmConfigStore.getInstance().getActive()
      if (active) {
        return {
          model: modelId || active.defaultModel || 'gpt-4o-mini',
          provider: active.provider,
        }
      }
      return null
    } catch {
      return null
    }
  }

  private async withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_r, rej) => {
      timer = setTimeout(() => rej(new Error(`distill timeout ${ms}ms`)), ms)
    })
    try {
      return await Promise.race([p, timeout])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
