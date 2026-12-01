/**
 * 记忆写入侧策展：来源合格校验 + 改写前备份
 *
 * 【守的两条】
 * ① 低质量记忆不能进长期记忆 —— importance 是写入时的估计，不代表内容有用。
 *    一条被误标成 80 的"好的，我明白了"不该永久写进 MEMORY.md 稀释 prompt。
 * ② 改写前必须备份 —— 压缩逻辑出 bug（或 kept 意外为空）时，
 *    用户的历史经验不能永久丢失。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

const { isEligibleForLongTerm } = await import('../../electron/hermes/HermesMemory')

describe('isEligibleForLongTerm 来源合格校验', () => {
  it('正常内容 → 合格', () => {
    expect(isEligibleForLongTerm({ content: '用户偏好用 pnpm 而不是 npm，因为速度更快' })).toBe(true)
    expect(isEligibleForLongTerm({ content: 'The project uses Vue 3 with Composition API' })).toBe(true)
  })

  it('【关键】纯确认词 → 不合格（哪怕 importance 很高）', () => {
    for (const noise of ['好的', '收到', '嗯', 'ok', 'OK', '继续', '明白了', '谢谢', '好的，继续。', '没问题']) {
      expect(isEligibleForLongTerm({ content: noise }), `"${noise}" 不该进长期记忆`).toBe(false)
    }
  })

  it('太短且无实质内容 → 不合格', () => {
    expect(isEligibleForLongTerm({ content: '短' })).toBe(false)
    expect(isEligibleForLongTerm({ content: '嗯嗯' })).toBe(false)
    expect(isEligibleForLongTerm({ content: '行吧' })).toBe(false)
  })

  it('【反例】短但有信息量 → 合格（不能只按长度砍）', () => {
    // 这条来自既有测试的真实数据：10 个有效字符，内容是有效的
    expect(isEligibleForLongTerm({ content: '重复的经验内容 ABC' })).toBe(true)
    expect(isEligibleForLongTerm({ content: '用 pnpm 管理' })).toBe(true)
  })

  it('纯数字/时间戳 → 不合格', () => {
    expect(isEligibleForLongTerm({ content: '1735689600000' })).toBe(false)
    expect(isEligibleForLongTerm({ content: '2026-12-01 17:00:00' })).toBe(false)
  })

  it('空内容 → 不合格，不崩', () => {
    expect(isEligibleForLongTerm({ content: '' })).toBe(false)
    expect(isEligibleForLongTerm({ content: '   ' })).toBe(false)
    expect(isEligibleForLongTerm({ content: undefined as never })).toBe(false)
  })

  it('带标点噪音的确认词仍不合格', () => {
    expect(isEligibleForLongTerm({ content: '好的！！！' })).toBe(false)
    expect(isEligibleForLongTerm({ content: '  嗯嗯~  ' })).toBe(false)
  })

  it('确认词后面跟真实内容 → 合格（不能因为开头是"好的"就丢掉）', () => {
    expect(
      isEligibleForLongTerm({ content: '好的，以后生成文档都用 Markdown 格式并带目录' }),
    ).toBe(true)
  })

  it('边界：6 个有效字符', () => {
    expect(isEligibleForLongTerm({ content: '一二三四五六' })).toBe(true)
    expect(isEligibleForLongTerm({ content: '一二三四五' })).toBe(false)
  })
})
