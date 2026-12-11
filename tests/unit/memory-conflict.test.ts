/**
 * 写入冲突裁决测试(inc-207 · 记忆与自进化 v2)
 *
 * 【守的是什么】
 *   ① 候选检测的口径: 矛盾对(词面高关联)与语义近旁对(向量高余弦)
 *      都能进候选, 无关对与短碎片一律不进;
 *   ② LLM 裁决解析的防御: targetId 必须真实存在, 非法输出一律 null
 *      (调用方回退 keep-both, 宁多记不误删);
 *   ③ 执行方案的四种映射与防御降级。
 */
import { describe, it, expect } from 'vitest'
import {
  findConflictCandidates,
  parseConflictVerdict,
  applyConflictPlan,
  CONFLICT_VECTOR_MIN_SIMILARITY,
  CONFLICT_LEXICAL_MIN,
  CONFLICT_MAX_CANDIDATES,
  CONFLICT_REINFORCE_BOOST,
} from '../../electron/hermes/MemoryConflict'

describe('findConflictCandidates 候选检测', () => {
  it('常量口径', () => {
    expect(CONFLICT_VECTOR_MIN_SIMILARITY).toBe(0.85)
    expect(CONFLICT_LEXICAL_MIN).toBe(0.5)
    expect(CONFLICT_MAX_CANDIDATES).toBe(5)
    expect(CONFLICT_REINFORCE_BOOST).toBe(5)
  })

  it('词面矛盾对进入候选', () => {
    const cands = findConflictCandidates(
      { content: '用户不再偏好深色主题' },
      [{ id: 'old1', content: '用户偏好深色主题', importance: 60 }],
    )
    expect(cands).toHaveLength(1)
    expect(cands[0].id).toBe('old1')
    expect(cands[0].lexical).toBeGreaterThanOrEqual(0.5)
  })

  it('语义近旁对(词面低关联但向量高余弦)进入候选', () => {
    // 「喜欢深色界面」vs「讨厌浅色界面」: 词面 containment ≈ 0.44 < 0.5,
    // 但矛盾语义下余弦很高 —— 向量路必须能兜住。
    const cands = findConflictCandidates(
      { content: '喜欢使用深色界面主题', vector: [1, 0] },
      [{ id: 'old1', content: '讨厌浅色界面主题风格', vector: [0.99, 0.141] }],
    )
    expect(cands).toHaveLength(1)
    expect(cands[0].semantic).toBeGreaterThanOrEqual(0.85)
    expect(cands[0].lexical).toBeLessThan(0.5)
  })

  it('无关对与低余弦对不进候选', () => {
    const cands = findConflictCandidates(
      { content: '用户不再偏好深色主题', vector: [1, 0] },
      [
        { id: 'u1', content: '文件归档到D盘目录', vector: [0, 1] },
        { id: 'u2', content: '会议安排改到线上进行' },
      ],
    )
    expect(cands).toHaveLength(0)
  })

  it('短内容与超短 incoming 不参与', () => {
    expect(findConflictCandidates({ content: '好的' }, [{ id: 'a', content: '用户偏好深色主题' }])).toHaveLength(0)
    expect(findConflictCandidates({ content: '用户不再偏好深色主题' }, [{ id: 'a', content: '好的' }])).toHaveLength(0)
  })

  it('自身 id 跳过', () => {
    const cands = findConflictCandidates(
      { id: 'same', content: '用户偏好深色主题' },
      [{ id: 'same', content: '用户偏好深色主题' }],
    )
    expect(cands).toHaveLength(0)
  })

  it('候选上限与确定性排序', () => {
    const incoming = { content: '用户偏好深色主题设置' }
    const existing = Array.from({ length: 8 }, (_, i) => ({
      id: `m${String(i).padStart(2, '0')}`,
      content: '用户偏好深色主题设置项',
    }))
    const cands = findConflictCandidates(incoming, existing)
    expect(cands).toHaveLength(CONFLICT_MAX_CANDIDATES)
    const again = findConflictCandidates(incoming, existing)
    expect(cands.map((c) => c.id)).toEqual(again.map((c) => c.id))
  })

  it('维度不齐的向量按 0 处理(防御)', () => {
    const cands = findConflictCandidates(
      { content: '用户不再偏好深色主题', vector: [1, 0, 0] },
      [{ id: 'old1', content: '用户偏好深色主题', vector: [1, 0] }],
    )
    // 词面关联足够高仍进候选, 但 semantic 记 0
    expect(cands).toHaveLength(1)
    expect(cands[0].semantic).toBe(0)
  })
})

describe('parseConflictVerdict 裁决解析', () => {
  const ids = ['a1', 'b2']

  it('纯 JSON / 围栏包裹 / 前后杂字均可解析', () => {
    expect(parseConflictVerdict('{"verdict":"noop","reason":"重复"}', ids)?.verdict).toBe('noop')
    expect(parseConflictVerdict('```json\n{"verdict":"keep-both","reason":"不同事"}\n```', ids)?.verdict).toBe('keep-both')
    expect(parseConflictVerdict('好的, 裁决如下: {"verdict":"supersede","targetId":"a1","reason":"过时"} 以上', ids)?.verdict).toBe('supersede')
  })

  it('supersede/reinforce 必须带真实 targetId', () => {
    expect(parseConflictVerdict('{"verdict":"supersede","reason":"x"}', ids)).toBeNull()
    expect(parseConflictVerdict('{"verdict":"supersede","targetId":"zzz","reason":"x"}', ids)).toBeNull()
    expect(parseConflictVerdict('{"verdict":"reinforce","reason":"x"}', ids)).toBeNull()
    expect(parseConflictVerdict('{"verdict":"reinforce","targetId":"b2","reason":"重申"}', ids)?.targetId).toBe('b2')
  })

  it('非法 verdict / 垃圾输入 → null(调用方回退 keep-both)', () => {
    expect(parseConflictVerdict('{"verdict":"delete","targetId":"a1"}', ids)).toBeNull()
    expect(parseConflictVerdict('not json at all', ids)).toBeNull()
    expect(parseConflictVerdict('', ids)).toBeNull()
    expect(parseConflictVerdict('{}', ids)).toBeNull()
  })

  it('reason 截断到 200 字', () => {
    const plan = parseConflictVerdict('{"verdict":"noop","reason":"' + '长'.repeat(300) + '"}', ids)
    expect(plan?.reason).toHaveLength(200)
  })
})

describe('applyConflictPlan 执行方案', () => {
  it('supersede → 删旧存新', () => {
    const exec = applyConflictPlan({ verdict: 'supersede', targetId: 'a1', reason: '过时' })
    expect(exec.deleteIds).toEqual(['a1'])
    expect(exec.storeIncoming).toBe(true)
    expect(exec.boostTargetId).toBeUndefined()
  })

  it('supersede 缺 targetId → 防御降级为只存不删', () => {
    const exec = applyConflictPlan({ verdict: 'supersede', reason: '无目标' })
    expect(exec.deleteIds).toEqual([])
    expect(exec.storeIncoming).toBe(true)
  })

  it('reinforce → 不存新, 旧记忆加分', () => {
    const exec = applyConflictPlan({ verdict: 'reinforce', targetId: 'a1', reason: '重申' })
    expect(exec.storeIncoming).toBe(false)
    expect(exec.boostTargetId).toBe('a1')
    expect(exec.boostAmount).toBe(CONFLICT_REINFORCE_BOOST)
    expect(exec.deleteIds).toEqual([])
  })

  it('noop → 不存; keep-both → 照存', () => {
    expect(applyConflictPlan({ verdict: 'noop', reason: '重复' }).storeIncoming).toBe(false)
    expect(applyConflictPlan({ verdict: 'keep-both', reason: '不同事' }).storeIncoming).toBe(true)
  })
})
