/**
 * navigationGuard 单测（inc-66）
 * 口径：页内导航一律拦截；同 URL no-op（reload 类）放行；空/畸形输入失败关闭。
 */
import { describe, expect, it } from 'vitest'
import { shouldBlockNavigation } from '../../electron/core/navigationGuard'

describe('navigationGuard', () => {
  it('目标与当前不同 → 拦截', () => {
    expect(shouldBlockNavigation('file:///app/index.html', 'https://evil.example/')).toBe(true)
    expect(shouldBlockNavigation('http://localhost:5173/', 'http://localhost:5173/other')).toBe(true)
  })

  it('目标与当前一致（no-op / reload）→ 放行', () => {
    expect(shouldBlockNavigation('file:///app/index.html', 'file:///app/index.html')).toBe(false)
  })

  it('空或畸形输入 → 失败关闭拦截', () => {
    expect(shouldBlockNavigation('file:///app/index.html', '')).toBe(true)
    expect(shouldBlockNavigation('', 'https://evil.example/')).toBe(true)
    expect(shouldBlockNavigation('file:///app/index.html', undefined as unknown as string)).toBe(true)
    expect(shouldBlockNavigation(null as unknown as string, 'https://evil.example/')).toBe(true)
  })
})
