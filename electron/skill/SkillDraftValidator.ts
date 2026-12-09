/**
 * SkillDraftValidator: 技能结构验证器(inc-78 草稿口径 / inc-79 已安装技能宽松口径)。
 *
 * 背景:AutoCreator / D5 产出的都是 draft-only SKILL.md,此前没有任何环节
 * 验证结构——name 缺失、步骤为空、frontmatter 解析不出来,都要等到
 * SkillLoader 加载时才有告警,而那时草稿已经落盘并签名。本模块在草稿
 * 生成时做结构检查,把 errors / warnings 统一返回给调用方附着到结果里,
 * 补上「生成 → 验证」闭环。
 *
 * 设计约束:
 * - 零依赖、无副作用、无 IO,同一输入永远得到同一输出。
 * - 双格式兼容:New World 原生(中文小节、无 frontmatter)与
 *   OpenClaw / Claude 风格(YAML frontmatter)。小节分类规则与
 *   SkillLoader.parseSkillMd 对齐,保证「验证通过 ≈ 加载时可解析」。
 * - 只验结构不验语义:步骤是否真实可执行、触发词是否精准仍需人工审阅
 *   (草稿本来就 draft-only、executable=false,验证器不改变这个边界)。
 */

export interface DraftValidationIssue {
  /** 稳定机器码,如 no-steps;调用方与测试都按 code 断言,不要依赖 message 文案 */
  code: string
  /** 人类可读中文说明 */
  message: string
}

export interface DraftValidationResult {
  /** errors 为空即 true;warnings 不影响 valid */
  valid: boolean
  errors: DraftValidationIssue[]
  warnings: DraftValidationIssue[]
  checkedAt: number
}

/** 解析中间态;字段口径与 SkillLoader.parseSkillMd 的分区一致 */
interface ParsedDraft {
  hasFrontmatter: boolean
  /** 以 --- 开头但没有闭合 ---:按原生格式处理,但提示可能是生成缺陷 */
  frontmatterUnterminated: boolean
  name: string
  description: string
  whenToUse: string
  frontmatterTriggers: string[]
  keywords: string[]
  steps: string[]
}

/**
 * 小节标题分类。顺序与 SkillLoader.parseSkillMd 完全一致——
 * 「触发条件」必须先于「触发/关键词」判定,否则整句触发条件会被误当关键词。
 */
const SECTION_RULES: Array<{ section: string; pattern: RegExp }> = [
  { section: 'description', pattern: /描述|description/i },
  { section: 'whenToUse', pattern: /触发条件|when to use|when_to_use/i },
  { section: 'keywords', pattern: /触发|trigger|关键词|keyword/i },
  { section: 'examples', pattern: /示例|example/i },
  { section: 'gotchas', pattern: /陷阱|gotcha|注意/i },
  { section: 'steps', pattern: /步骤|step|操作|instruction|指令/i },
]

function classifySection(heading: string): string {
  const h = heading.replace(/^#+\s*/, '').trim().toLowerCase()
  for (const rule of SECTION_RULES) {
    if (rule.pattern.test(h)) return rule.section
  }
  return 'other'
}

function stripListMarker(line: string): string {
  return line.replace(/^[-*]\s*/, '').trim()
}

function stripStepMarker(line: string): string {
  return line.replace(/^\d+[.)、]\s*/, '').replace(/^[-*]\s*/, '').trim()
}

function stripQuotes(value: string): string {
  return value.trim().replace(/^['"]|['"]$/g, '')
}

/**
 * 解析 YAML frontmatter。正则口径与 SkillLoader.parseFrontmatter 对齐,
 * 额外支持 triggers: 列表(AutoCreator 模板使用)。
 */
function parseFrontmatterBlock(content: string): { text: string; body: string } | null {
  const m = content.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/)
  if (!m) return null
  return { text: m[1], body: m[2] }
}

function parseFrontmatterTriggers(fmText: string): string[] {
  const m = fmText.match(/^triggers:\s*\n((?:[ \t]+-[ \t]*.*\n?)+)/m)
  if (!m) return []
  return m[1]
    .split('\n')
    .map(line => line.match(/^[ \t]*-[ \t]*(.*)$/))
    .filter((match): match is RegExpMatchArray => Boolean(match))
    .map(match => stripQuotes(match[1]))
    .filter(Boolean)
}

function parseDraft(content: string): ParsedDraft {
  const parsed: ParsedDraft = {
    hasFrontmatter: false,
    frontmatterUnterminated: false,
    name: '',
    description: '',
    whenToUse: '',
    frontmatterTriggers: [],
    keywords: [],
    steps: [],
  }

  const fm = parseFrontmatterBlock(content)
  let body = content
  if (fm) {
    parsed.hasFrontmatter = true
    body = fm.body
    const nameMatch = fm.text.match(/^name:\s*(.+)$/m)
    if (nameMatch) parsed.name = stripQuotes(nameMatch[1])
    const descMatch = fm.text.match(/^description:\s*([\s\S]+?)(?:\n[a-zA-Z_-]+:|$)/m)
    if (descMatch) parsed.description = descMatch[1].trim()
    const whenMatch = fm.text.match(/^when_to_use:\s*(.+?)(?=\n[a-zA-Z_-]+:|$)/ms)
    if (whenMatch) {
      parsed.whenToUse = whenMatch[1]
        .trim()
        .replace(/^[>|]-?\s*/, '')
        .replace(/\s+/g, ' ')
        .trim()
    }
    parsed.frontmatterTriggers = parseFrontmatterTriggers(fm.text)
  } else if (content.trimStart().startsWith('---')) {
    // 以 --- 开头但没有闭合分隔线:SkillLoader 会按原生格式解析,这里保持一致
    parsed.frontmatterUnterminated = true
  }

  let currentSection = ''
  const leadLines: string[] = []
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('# ')) {
      // frontmatter 存在时标题不参与命名(与 SkillLoader 一致)
      if (!parsed.hasFrontmatter && !parsed.name) parsed.name = line.substring(2).trim()
      continue
    }
    if (line.startsWith('##')) {
      currentSection = classifySection(line)
      continue
    }
    if (line.startsWith('#')) continue
    switch (currentSection) {
      case 'description':
        parsed.description += (parsed.description ? '\n' : '') + line
        break
      case 'whenToUse':
        parsed.whenToUse += (parsed.whenToUse ? ' ' : '') + line
        break
      case 'keywords': {
        const keyword = stripListMarker(line)
        if (keyword) parsed.keywords.push(keyword)
        break
      }
      case 'steps': {
        const step = stripStepMarker(line)
        if (step) parsed.steps.push(step)
        break
      }
      case '':
        // 标题与第一个 ## 小节之间的正文:草稿里通常是简介段落
        leadLines.push(line)
        break
      default:
        break
    }
  }

  if (!parsed.description.trim() && leadLines.length > 0) {
    parsed.description = leadLines.join('\n')
  }
  return parsed
}

/**
 * 验证技能草稿结构。
 *
 * errors(结构缺陷,应修复后再生成):
 * - empty-content: 内容为空
 * - no-name: frontmatter name 与 `# 标题` 均缺失
 * - no-description: 描述缺失(frontmatter / ## 描述 / 标题下简介段落均为空)
 * - no-trigger: 触发信号缺失(when_to_use / triggers / 触发关键词小节均为空)
 * - no-steps: 操作步骤小节没有可用步骤
 *
 * warnings(质量提示,不阻塞):
 * - no-frontmatter: 无 frontmatter 的 New World 原生格式(信息性)
 * - frontmatter-unterminated: 以 --- 开头但未闭合,疑似生成缺陷
 * - few-triggers / few-steps: 触发或步骤少于 2 条
 * - short-description: 描述少于 8 字符
 * - desc-eq-name: 描述与名称相同,对触发判断无增益
 * - no-draft-marker: 内容未标注 draft-only(草稿应显式声明未经执行验证)
 */
export function validateSkillDraft(content: string): DraftValidationResult {
  const errors: DraftValidationIssue[] = []
  const warnings: DraftValidationIssue[] = []

  if (!content || !content.trim()) {
    errors.push({ code: 'empty-content', message: '草稿内容为空' })
    return { valid: false, errors, warnings, checkedAt: Date.now() }
  }

  const parsed = parseDraft(content)
  const triggerSignalCount =
    parsed.frontmatterTriggers.length +
    parsed.keywords.length +
    (parsed.whenToUse.trim() ? 1 : 0)

  if (!parsed.name.trim()) {
    errors.push({ code: 'no-name', message: '缺少技能名称(frontmatter name 或 `# 标题` 均为空)' })
  }
  if (!parsed.description.trim()) {
    errors.push({ code: 'no-description', message: '缺少技能描述(frontmatter description、## 描述 小节与标题下简介段落均为空)' })
  }
  if (triggerSignalCount === 0) {
    errors.push({ code: 'no-trigger', message: '缺少触发信号(when_to_use、triggers 与触发关键词小节均为空)' })
  }
  if (parsed.steps.length === 0) {
    errors.push({ code: 'no-steps', message: '操作步骤小节没有可用步骤' })
  }

  if (!parsed.hasFrontmatter && !parsed.frontmatterUnterminated) {
    warnings.push({ code: 'no-frontmatter', message: '未使用 YAML frontmatter,按 New World 原生格式解析' })
  }
  if (parsed.frontmatterUnterminated) {
    warnings.push({ code: 'frontmatter-unterminated', message: '内容以 --- 开头但没有闭合分隔线,frontmatter 不会被解析' })
  }
  if (triggerSignalCount === 1) {
    warnings.push({ code: 'few-triggers', message: '触发信号只有 1 条,建议补充同类说法提高命中率' })
  }
  if (parsed.steps.length === 1) {
    warnings.push({ code: 'few-steps', message: '只有 1 个操作步骤,建议核对是否遗漏了中间动作' })
  }
  const description = parsed.description.trim()
  if (description.length > 0 && description.length < 8) {
    warnings.push({ code: 'short-description', message: '描述少于 8 个字符,建议补充使用场景' })
  }
  if (description.length > 0 && parsed.name.trim() && description === parsed.name.trim()) {
    warnings.push({ code: 'desc-eq-name', message: '描述与名称相同,建议改为说明触发场景与预期结果' })
  }
  if (!content.includes('draft-only')) {
    warnings.push({ code: 'no-draft-marker', message: '内容未标注 draft-only,草稿应声明未经过可执行链路验证' })
  }

  return { valid: errors.length === 0, errors, warnings, checkedAt: Date.now() }
}

/**
 * 已安装技能的宽松口径健康检查(inc-79)。
 *
 * 与草稿口径(validateSkillDraft)的区别:第三方技能遵循 Anthropic 规范,
 * 正文完全自由形式——没有操作步骤小节、没有触发关键词小节都合法;
 * SkillLoader 也会用目录名兜底 name、用名称兜底 description。所以:
 * - error 只保留真正的结构缺陷:empty-content(空文件解析不出任何内容)
 * - name / description / 触发信号缺失降级为 warning(加载器有兜底,
 *   但技能卡应如实告知用户「这个技能可能不会被自动触发」)
 * - 草稿专属提示(few-steps / no-draft-marker 等)一概不适用
 *
 * 消费链:SkillLoader.loadSkill(启动加载与文件/URL/ZIP/目录导入全部汇聚)
 * → skills:list 透传 → 技能卡「结构缺陷 / 结构提示」徽标。
 */
export function validateInstalledSkill(content: string): DraftValidationResult {
  const errors: DraftValidationIssue[] = []
  const warnings: DraftValidationIssue[] = []

  if (!content || !content.trim()) {
    errors.push({ code: 'empty-content', message: '技能文档为空,无法解析出任何内容' })
    return { valid: false, errors, warnings, checkedAt: Date.now() }
  }

  const parsed = parseDraft(content)
  const triggerSignalCount =
    parsed.frontmatterTriggers.length +
    parsed.keywords.length +
    (parsed.whenToUse.trim() ? 1 : 0)

  if (!parsed.name.trim()) {
    warnings.push({ code: 'no-name', message: '文档没有名称(frontmatter name 与一级标题均缺失),技能卡将按目录名显示' })
  }
  if (!parsed.description.trim()) {
    warnings.push({ code: 'no-description', message: '文档没有描述,技能卡将按名称显示' })
  }
  if (triggerSignalCount === 0) {
    warnings.push({ code: 'no-trigger', message: '缺少触发信号(when_to_use、triggers 与触发关键词小节均为空),自动触发可能失效' })
  }

  return { valid: errors.length === 0, errors, warnings, checkedAt: Date.now() }
}
