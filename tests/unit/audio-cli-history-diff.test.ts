/**
 * [inc-355] 诊断历史对比面单测 —— diffFindingsByCheckId 纯函数。
 * SonarQube 分析间比较语义: added = 较上次新增检测 / removed = 较上次已修复;
 * checkId 身份键; 复发按新增重新计; 顺序保持与入参不可变。
 */
import { describe, it, expect } from 'vitest'
import { diffFindingsByCheckId } from '../../src/utils/audioCliHistoryDiff'

const a = { checkId: 'check-a', message: 'a' }
const b = { checkId: 'check-b', message: 'b' }
const c = { checkId: 'check-c', message: 'c' }

describe('[inc-355] diffFindingsByCheckId(SonarQube 分析间语义)', () => {
  it('新增: next 有而 prev 无(current issue has no match)', () => {
    const r = diffFindingsByCheckId([a], [a, b])
    expect(r.added).toEqual([b])
    expect(r.removed).toEqual([])
  })

  it('修复: prev 有而 next 无(状态由比较自动判定)', () => {
    const r = diffFindingsByCheckId([a, b], [a])
    expect(r.removed).toEqual([b])
    expect(r.added).toEqual([])
  })

  it('still present: 同 checkId 内容变化不进入差分(身份键是 checkId)', () => {
    const a2 = { checkId: 'check-a', message: 'a changed' }
    const r = diffFindingsByCheckId([a], [a2])
    expect(r.added).toEqual([])
    expect(r.removed).toEqual([])
  })

  it('空对空: 两侧皆空', () => {
    const r = diffFindingsByCheckId([], [])
    expect(r.added).toEqual([])
    expect(r.removed).toEqual([])
  })

  it('复发语义: 消失后复现按新增重新计(per-transition 诚实)', () => {
    const gone = diffFindingsByCheckId([a], [])
    expect(gone.removed).toEqual([a])
    const back = diffFindingsByCheckId([], [a])
    expect(back.added).toEqual([a])
  })

  it('顺序保持: added/removed 跟随输入顺序', () => {
    const x = { checkId: 'check-x', message: 'x' }
    const r = diffFindingsByCheckId([b, a, c], [c, b, x])
    expect(r.removed.map((f) => f.checkId)).toEqual(['check-a'])
    expect(r.added.map((f) => f.checkId)).toEqual(['check-x'])
    const r2 = diffFindingsByCheckId([], [c, b])
    expect(r2.added.map((f) => f.checkId)).toEqual(['check-c', 'check-b'])
  })

  it('不改动入参', () => {
    const prev = [a, b]
    const next = [b, c]
    diffFindingsByCheckId(prev, next)
    expect(prev).toEqual([a, b])
    expect(next).toEqual([b, c])
  })

  it('重复 checkId 按集合语义去重', () => {
    const dup = { checkId: 'check-a', message: 'a dup' }
    const r = diffFindingsByCheckId([a], [a, dup])
    expect(r.added).toEqual([])
    expect(r.removed).toEqual([])
  })
})