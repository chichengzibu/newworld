export const ARTIFACT_TYPES = ['document', 'spreadsheet', 'presentation'] as const
export type ArtifactType = (typeof ARTIFACT_TYPES)[number]

export const OFFICE_TEMPLATE_IDS = ['professional', 'minimal'] as const
export type OfficeTemplateId = (typeof OFFICE_TEMPLATE_IDS)[number]

export interface OfficeTheme {
  id: OfficeTemplateId
  label: string
  description: string
  fontFamily: string
  titleFontFamily: string
  primary: string
  primaryDark: string
  accent: string
  highlight: string
  surface: string
  surfaceAlt: string
  text: string
  muted: string
  border: string
}

/** 渲染器实际消费的主题:id 只是展示标识,令牌组才是视觉。用户模板可给更宽的 id。 */
export interface OfficeRenderTheme extends Omit<OfficeTheme, 'id'> {
  id: string
}
export const DEFAULT_OFFICE_TEMPLATE: OfficeTemplateId = 'professional'

const THEMES: Record<OfficeTemplateId, OfficeTheme> = {
  professional: {
    id: 'professional',
    label: '专业商务',
    description: '适用于汇报、方案、经营分析和正式交付',
    fontFamily: 'Microsoft YaHei',
    titleFontFamily: 'Microsoft YaHei',
    primary: '1F3A5F',
    primaryDark: '14263D',
    accent: '0F766E',
    highlight: 'D97706',
    surface: 'F4F7FA',
    surfaceAlt: 'E9EFF5',
    text: '172033',
    muted: '64748B',
    border: 'CBD5E1',
  },
  minimal: {
    id: 'minimal',
    label: '简洁编辑',
    description: '适用于说明、纪要、清单和轻量内容',
    fontFamily: 'DengXian',
    titleFontFamily: 'DengXian',
    primary: '24313B',
    primaryDark: '111827',
    accent: 'B45309',
    highlight: '0F766E',
    surface: 'FAFAF9',
    surfaceAlt: 'F1F3F4',
    text: '1F2937',
    muted: '6B7280',
    border: 'D1D5DB',
  },
}

export function isArtifactType(value: unknown): value is ArtifactType {
  return typeof value === 'string' && (ARTIFACT_TYPES as readonly string[]).includes(value)
}

export function resolveOfficeTemplate(
  raw: unknown,
): { ok: true; template: OfficeTheme } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, template: THEMES[DEFAULT_OFFICE_TEMPLATE] }
  }
  if (typeof raw !== 'string' || !(OFFICE_TEMPLATE_IDS as readonly string[]).includes(raw)) {
    return {
      ok: false,
      error: `template 必须是 ${OFFICE_TEMPLATE_IDS.join(' / ')}；省略时使用 ${DEFAULT_OFFICE_TEMPLATE}`,
    }
  }
  return { ok: true, template: THEMES[raw as OfficeTemplateId] }
}

export function listOfficeTemplates(): Array<Pick<OfficeTheme, 'id' | 'label' | 'description'>> {
  return OFFICE_TEMPLATE_IDS.map(id => {
    const theme = THEMES[id]
    return { id: theme.id, label: theme.label, description: theme.description }
  })
}
