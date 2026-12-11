import {
  ScreenVision,
  type ScreenFrame,
  type VisionUnderstanding,
} from '../../computeruse/ScreenVision'
import { AutoCreator } from '../AutoCreator'
import { SkillRuntime } from '../../runtime/skill/SkillRuntime'
import { SkillSigner } from '../SkillSigner'
import { SkillVersioning } from '../SkillVersioning'
import { HermesImporter } from '../HermesImporter'
import { validateSkillDraft, type DraftValidationResult } from '../SkillDraftValidator'
import { LogManager } from '../../core/LogManager'
import { LlmClient } from '../../llm/LlmClient'
import {
  readAuditTimeline,
  AUDIT_PHASE_LABEL,
  type AuditTimelineResult,
} from '../../computeruse/AuditTimeline'

export const D5_SKILL_NAME = 'd5:recording-to-skill'

export interface D5Input {
  triggerPhrase: string
  description?: string
}

export interface D5Result {
  ok: boolean
  status?: 'draft-only'
  skillName?: string
  draftPath?: string
  executable?: false
  frameCount?: number
  analyzedFrameCount?: number
  /** P1-4:录制窗口内系统审计动作时间线的动作条数 */
  actionCount?: number
  durationMs?: number
  /** inc-78: 落盘/签名前对最终内容(含 Hermes 关联记忆)的结构验证结果 */
  draftValidation?: DraftValidationResult
  /** 【inc-90】描述与触发短语是否来自 LLM 结构化归纳（诚实来源标注） */
  llmDraftMetadata?: boolean
  warning?: string
  error?: string
}

interface FrameObservation {
  frameIndex: number
  ts: number
  description: string
  elements: VisionUnderstanding['elements']
  clickable: VisionUnderstanding['clickable']
}

/**
 * D5RecordingToSkill: 录屏 → 关键帧视觉理解 → SKILL.md 草稿。
 */
export async function runD5(input: D5Input): Promise<D5Result> {
  const log = LogManager.getInstance()
  const vision = ScreenVision.getInstance()
  const creator = AutoCreator.getInstance()
  const signer = SkillSigner.getInstance()
  const versioning = SkillVersioning.getInstance()
  const hermes = HermesImporter.getInstance()

  try {
    if (vision.isRecording()) {
      return { ok: false, error: 'D5: 请先停止当前录制再生成 skill' }
    }
    await vision.startRecording(1)
    await new Promise(r => setTimeout(r, 1500))
    const recording = await vision.stopRecording()
    if (!recording) return { ok: false, error: 'D5: 录屏失败(无可用帧)' }
    if (recording.frames.length === 0) return { ok: false, error: 'D5: 录屏获得 0 帧' }

    const analysis = await analyzeRecordingFrames(vision, recording.frames, log)
    if (analysis.observations.length === 0) {
      const reason = analysis.errors[0] ?? '视觉模型不可用'
      return {
        ok: false,
        error: `D5: 已捕获 ${recording.frames.length} 帧，但没有关键帧能被视觉模型理解，未生成技能草稿。${reason}`,
      }
    }

    // P1-4 视觉轨迹学习 v1:录制窗口内的系统审计动作时间线(Computer Use 动作)。
    // fail-soft —— 审计读取失败(宿主未注入/IO 错误)只记日志,不阻塞草稿生成。
    let timeline: AuditTimelineResult = { actions: [], corruptLines: 0, totalRecords: 0, missing: true, truncated: false }
    try {
      timeline = readAuditTimeline({
        sinceTs: recording.startedAt ?? recording.frames[0].ts,
        untilTs: recording.endedAt ?? Date.now(),
      })
    } catch (e) {
      log.warn('D5: 动作时间线读取失败,仅用关键帧生成草稿', e)
    }

    const synthesis = await synthesizeDraftWithLlm(
      input,
      analysis.observations,
      recording.frames.length,
      recording.durationMs,
      timeline,
      log,
    )

    const draft = await creator.createSkill({
      triggerPhrase: input.triggerPhrase,
      steps: synthesis.stepsText,
      description: synthesis.description,
      triggers: synthesis.triggers,
    })

    draft.content += hermes.importContext(input.triggerPhrase)

    // inc-78: 落盘/签名前对最终内容复验;fail-soft——验证结果只随返回值
    // 呈现,不阻塞草稿生成,草稿本来就不可执行(executable=false)。
    const draftValidation = validateSkillDraft(draft.content)
    if (draftValidation.errors.length > 0) {
      log.warn(`D5: 草稿结构验证发现 ${draftValidation.errors.length} 个错误: ${draftValidation.errors.map(e => e.code).join(', ')}`)
    }

    const filePath = await creator.saveDraftToDisk(draft)
    signer.sign(draft.name, draft.content)
    const versionMatch = draft.content.match(/version:\s*(\S+)/)
    const version = versionMatch?.[1] ?? '1.0.0'
    versioning.record(draft.name, draft.content, version, 'D5 recording')

    log.info(`D5: skill 草稿 ${draft.name} 已生成,${recording.frames.length} 帧,落盘 ${filePath}`)
    return {
      ok: true,
      status: 'draft-only',
      skillName: draft.name,
      draftPath: filePath,
      executable: false,
      frameCount: recording.frames.length,
      analyzedFrameCount: analysis.observations.length,
      durationMs: recording.durationMs,
      actionCount: timeline.actions.length,
      draftValidation,
      llmDraftMetadata: synthesis.fromLlm,
      warning:
        '仅生成 SKILL.md 草稿，未注册可执行技能。已融合关键帧视觉观察与系统审计动作时间线' +
        `(${timeline.actions.length} 个动作)；审计外的手动操作未被捕获，请审阅步骤并补齐可验证动作后再启用。` +
        (synthesis.fromLlm ? '描述与触发短语由 LLM 归纳，请重点核对。' : ''),
    }
  } catch (e) {
    log.error('D5: 失败', e)
    return { ok: false, error: String(e) }
  }
}

export const d5SkillHandler = {
  name: D5_SKILL_NAME,
  description: '录屏 + 描述触发 → SKILL.md',
  requiresPermission: true,
  async execute(args: { triggerPhrase: string; description?: string }) {
    return runD5(args)
  },
}

/** W7.0.1:由 main.ts 调用,把 D5 skill 注册到 SkillRuntime */
export function registerD5RecordingToSkill(): void {
  const runtime = SkillRuntime.getInstance()
  runtime.register({
    name: D5_SKILL_NAME,
    description: '录屏 + 描述触发 → SKILL.md',
    requiresPermission: true,
    handler: async (args: unknown) => runD5((args ?? {}) as { triggerPhrase: string; description?: string }),
  })
}

/**
 * 选择录屏首帧、中间帧和末帧做有界视觉分析，避免把整段录屏全部发给模型。
 */
async function analyzeRecordingFrames(
  vision: ScreenVision,
  frames: ScreenFrame[],
  log: ReturnType<typeof LogManager.getInstance>,
): Promise<{ observations: FrameObservation[]; errors: string[] }> {
  const candidateIndexes = [...new Set([
    0,
    Math.floor((frames.length - 1) / 2),
    frames.length - 1,
  ])]
  const observations: FrameObservation[] = []
  const errors: string[] = []

  for (const frameIndex of candidateIndexes) {
    const frame = frames[frameIndex]
    const understanding = await vision.understandFrame(
      frame,
      '这是录屏中的关键帧。请描述当前应用或网页、可见状态和可交互元素，' +
      '用于整理技能草稿。只描述画面中真实存在的内容，不要推断未看见的鼠标或键盘操作。',
    )
    if (!understanding.available) {
      errors.push(`第 ${frameIndex + 1} 帧：${understanding.unavailableReason ?? '视觉理解不可用'}`)
      continue
    }
    observations.push({
      frameIndex,
      ts: frame.ts,
      description: understanding.description,
      elements: understanding.elements,
      clickable: understanding.clickable,
    })
  }

  log.info(`D5: 关键帧视觉理解完成 ${observations.length}/${candidateIndexes.length}`)
  return { observations, errors }
}

/**
 * 把审计动作时间线格式化为草稿区块(P1-4)。
 * 无动作时如实说明原因(文件缺失/手动操作不在审计内),绝不虚构动作。
 */
function formatTimelineSection(timeline: AuditTimelineResult): string {
  const header = '## 动作时间线(系统审计)'
  const notes: string[] = []
  if (timeline.corruptLines > 0) notes.push(`另有 ${timeline.corruptLines} 条损坏审计记录已跳过`)
  if (timeline.truncated) notes.push('动作数超过上限,仅保留最近条目')
  if (timeline.actions.length === 0) {
    const reason = timeline.missing
      ? '审计文件不存在(Computer Use 从未执行)'
      : '录屏窗口内没有审计动作(操作可能为手动完成)'
    return [header, '', `${reason};相关步骤需人工补齐并标注为待验证。`, ...notes].join('\n')
  }
  const body = timeline.actions.map((a, i) => {
    const bits: string[] = []
    if (a.targetProcess) bits.push(`目标 ${a.targetProcess}`)
    if (a.key) bits.push(`按键 ${a.key}`)
    if (a.textLength !== undefined) bits.push(`文本长度 ${a.textLength}`)
    if (a.durationMs !== undefined) bits.push(`耗时 ${a.durationMs}ms`)
    if (a.error) bits.push(`错误 ${a.error}`)
    return `${i + 1}. [${AUDIT_PHASE_LABEL[a.phase] ?? a.phase}] ${a.kind}${bits.length > 0 ? `(${bits.join(', ')})` : ''}`
  })
  return [header, '', ...body, ...notes].join('\n')
}

/**
 * 用真实关键帧观察结果与系统审计动作时间线生成步骤；文本模型不可用时仍保留画面+审计的fallback。
 */
/** 【inc-90】合成结果：步骤文本 + 可选 LLM 归纳元数据（诚实来源标注）。 */
interface DraftSynthesis {
  stepsText: string
  description?: string
  triggers?: string[]
  /** 描述与触发短语是否来自 LLM 结构化输出（false = 回落基础文本） */
  fromLlm: boolean
}

async function synthesizeDraftWithLlm(
  input: D5Input,
  observations: FrameObservation[],
  frameCount: number,
  durationMs: number,
  timeline: AuditTimelineResult,
  log: ReturnType<typeof LogManager.getInstance>,
): Promise<DraftSynthesis> {
  const observationText = observations.map((observation, index) => {
    const labels = observation.elements
      .map(element => element.text)
      .filter((text): text is string => Boolean(text?.trim()))
      .slice(0, 12)
    const clickable = observation.clickable
      .map(item => item.label)
      .filter((label): label is string => Boolean(label?.trim()))
      .slice(0, 8)
    return [
      `关键帧 ${index + 1}（原帧 ${observation.frameIndex + 1}，ts=${observation.ts}）`,
      `界面：${observation.description || '未返回整体描述'}`,
      `可见元素：${labels.length > 0 ? labels.join('；') : '无可用文字标签'}`,
      `可点击区域：${clickable.length > 0 ? clickable.join('；') : '未标注'}`,
    ].join('\n')
  }).join('\n\n')

  const timelineSection = formatTimelineSection(timeline)

  const compose = (stepsBody: string): string => [
    '1. 用户打开屏幕录制(本 skill 自动触发)',
    `2. 录屏时长 ${durationMs}ms，捕获 ${frameCount} 帧，分析 ${observations.length} 个关键帧，系统审计动作 ${timeline.actions.length} 个`,
    stepsBody,
    '',
    timelineSection,
    '',
    '## 关键帧观察',
    '',
    observationText,
  ].join('\n')
  const baseSteps = [
    `3. 用户填写的描述:${input.description ?? '(无)'}`,
    '4. 根据动作时间线核对操作步骤,根据关键帧观察核对界面与操作对象',
    '5. 为每个动作补充预期结果和失败检查后再启用',
  ].join('\n')

  const llm = LlmClient.getInstance()
  const systemPrompt = [
    '你是 New World 的 SKILL.md 草稿助手。',
    '根据触发短语、用户描述和录屏关键帧的真实视觉观察，输出一个 JSON 对象(不要 markdown 围栏、不要额外说明)，格式:',
    '{"description": "一句话技能描述(不超过40字)", "triggers": ["2-6个简短触发短语"], "steps": "4-8行候选步骤,每行以 N. 开头"}',
    '动作时间线来自系统审计(只有动作类型/目标进程/按键/文本长度/耗时/结果,不含文本内容);执行成功/失败/已取消是已发生的动作,已批准未执行/仅请求不是。',
    '优先从动作时间线归纳步骤,关键帧观察用作界面上下文;时间线之外的操作(如手动鼠标键盘)要写成待验证步骤,不要声称发生过。',
    'steps 使用简体中文,可包含鼠标动作 / 键盘动作 / 等待 / 截图 / 检查等动词;description 与 triggers 也用简体中文。',
  ].join('')
  const userPrompt = [
    `触发短语:${input.triggerPhrase}`,
    `用户描述:${input.description ?? '(无)'}`,
    `录屏：${frameCount} 帧，总时长 ${durationMs}ms`,
    timelineSection,
    '',
    '关键帧视觉观察：',
    observationText,
    '请基于动作时间线与视觉观察输出一个 JSON 草稿对象（含 description、triggers、steps）。',
  ].join('\n')

  try {
    const res = await llm.complete(userPrompt, {
      system: systemPrompt,
      maxTokens: 768,
      temperature: 0.4,
    })
    if (res.ok && res.content.trim()) {
      const parsed = parseDraftJson(res.content)
      if (parsed) {
        log.info(`D5: LLM draft OK (${res.model}, ${res.durationMs}ms)`)
        return {
          stepsText: compose(parsed.steps),
          ...(parsed.description ? { description: parsed.description } : {}),
          ...(parsed.triggers ? { triggers: parsed.triggers } : {}),
          fromLlm: true,
        }
      }
      log.warn('D5: LLM 输出不是有效草稿 JSON，回落基础文本')
    } else {
      log.warn(`D5: LLM unavailable, fallback to base text. reason=${res.error ?? 'empty'}`)
    }
  } catch (e) {
    log.warn('D5: LLM call failed', e)
  }
  return { stepsText: compose(baseSteps), fromLlm: false }
}

/**
 * 【inc-90】从 LLM 输出中稳健提取草稿 JSON 对象：容忍 markdown 围栏与前后多余散文，
 * 取第一个完整 {...} 块；steps 缺失或为空视为整体解析失败（返回 null，调用方回落
 * 基础文本）；description/triggers 类型缺失按缺失处理（AutoCreator 端还会再消毒）。
 */
function parseDraftJson(raw: string): { description?: string; triggers?: string[]; steps: string } | null {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  const steps = typeof record.steps === 'string' ? record.steps.trim() : ''
  if (!steps) return null
  const description = typeof record.description === 'string' && record.description.trim()
    ? record.description.trim()
    : undefined
  let triggers: string[] | undefined
  if (Array.isArray(record.triggers)) {
    const cleaned = record.triggers
      .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      .map((item) => item.trim())
    triggers = cleaned.length > 0 ? cleaned : undefined
  }
  return { ...(description ? { description } : {}), ...(triggers ? { triggers } : {}), steps }
}
