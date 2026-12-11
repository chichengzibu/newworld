import { describe, it, expect } from 'vitest'
import { describeSkillQualityIssues, describeSecurityIssues } from '../../src/utils/skillQuality'

describe('describeSkillQualityIssues (inc-81 共享格式化)', () => {
  it('quality 缺失时返回空串', () => {
    expect(describeSkillQualityIssues(undefined)).toBe('')
    expect(describeSkillQualityIssues(null)).toBe('')
  })

  it('没有问题时返回空串', () => {
    expect(describeSkillQualityIssues({ valid: true, errors: [], warnings: [] })).toBe('')
  })

  it('errors 在前 warnings 在后,全角分号拼接', () => {
    const text = describeSkillQualityIssues({
      valid: false,
      errors: [{ code: 'empty-content', message: '技能文档为空' }],
      warnings: [{ code: 'no-trigger', message: '缺少触发信号' }],
    })
    expect(text).toBe('技能文档为空；缺少触发信号')
  })

  it('缺 message 回落 code,两者都缺的项跳过', () => {
    const text = describeSkillQualityIssues({
      warnings: [{ code: 'no-name' }, { code: '' }, undefined as unknown as { code?: string }],
    })
    expect(text).toBe('no-name')
  })
})

describe('describeSecurityIssues (inc-82 共享格式化)', () => {
  it('scan 缺失或无发现时返回空串', () => {
    expect(describeSecurityIssues(undefined)).toBe('')
    expect(describeSecurityIssues(null)).toBe('')
    expect(describeSecurityIssues({ findings: [] })).toBe('')
  })

  it('findings 的 message 全角分号拼接', () => {
    const text = describeSecurityIssues({
      findings: [
        { code: 'shell-pipe-exec', message: '检测到网络脚本管道执行' },
        { code: 'encoded-exec', message: '检测到编码执行' },
      ],
    })
    expect(text).toBe('检测到网络脚本管道执行；检测到编码执行')
  })

  it('缺 message 回落 code,两者都缺的项跳过', () => {
    const text = describeSecurityIssues({
      findings: [{ code: 'credential-access' }, { code: '' }, undefined as unknown as { code?: string }],
    })
    expect(text).toBe('credential-access')
  })
})