/**
 * CalendarConnector 测试
 *
 * 【这个测试守的是什么】
 * 此前的实现对所有 verb 都返回 `ok: true` + 硬编码的假日程
 * （"今日会议 10:00-11:00"、"午休"、"项目复盘"）。
 *
 * 危险之处在于：D3RemoteCommand 会调它，用户问"今天有什么安排"，
 * 得到的是一份**编造的日程**，且界面完全没有提示这是假的。
 * 返回 ok:true 还会让上层的模型把它当成真实结果继续推理。
 *
 * 所以这里锁死一条底线：**未接入真实 API 时，必须显式失败，绝不返回数据。**
 * 将来接了真实日历，把 ok:false 的断言改成 mock provider 的结果即可，
 * 但"不许伪造"这条不能松。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

const { CalendarConnector } = await import('../../electron/connector/CalendarConnector')

describe('CalendarConnector 未接入时的行为', () => {
  const connector = new CalendarConnector()
  const ctx = { userId: 'u1' } as never

  const verbs = ['list_today', 'list_upcoming', 'add_event', 'find_free_slot'] as const

  for (const verb of verbs) {
    it(`${verb} → 显式失败，不返回任何数据`, async () => {
      const r = await connector.execute({ verb, args: {} } as never, ctx)
      expect(r.ok, `${verb} 未接入时必须 ok:false`).toBe(false)
      expect(r.data, `${verb} 不得返回伪造数据`).toBeUndefined()
      expect(r.error).toBeTruthy()
      expect(r.error).toContain('日历未接入')
    })
  }

  it('错误信息告诉用户该怎么做（不是干巴巴的报错）', async () => {
    const r = await connector.execute({ verb: 'list_today', args: {} } as never, ctx)
    expect(r.error).toContain('设置')
  })

  it('未知 verb 仍然报错', async () => {
    const r = await connector.execute({ verb: 'nonsense', args: {} } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('unknown verb')
  })

  it('回归护栏：不得出现"今日会议/午休/项目复盘"这类硬编码假日程', () => {
    // 直接读源码断言 —— 有人把假数据加回来会立刻失败。
    // 必须先剥掉注释：说明性注释里提到这些词是正常的（本文件头部就写了
    // "此前的实现是硬编码的今日会议/午休/项目复盘"），只有**代码里**出现才算回归。
    const raw = require('node:fs').readFileSync(
      require('node:path').resolve(__dirname, '../../electron/connector/CalendarConnector.ts'),
      'utf8',
    )
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    for (const fake of ['今日会议', '午休', '项目复盘', 'W8+ stub']) {
      expect(code.includes(fake), `代码里出现了伪造数据"${fake}"`).toBe(false)
    }
  })
})
