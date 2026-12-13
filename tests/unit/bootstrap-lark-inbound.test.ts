/**
 * inc-251: Lark 入站接线 —— getInboundStatus 的 im-lark 条目纪律。
 * 主进程仅在 im-lark 回调配置齐备且启用时报告该条目(与飞书同形状, 失败关闭);
 * 单测上下文不启动端点(initChannels 显式拉起), running=false / 计数 0 如实。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { getInboundStatus } from '../../electron/channel/bootstrap'
import { IMConfigStore } from '../../electron/channel/IMConfigStore'

const store = IMConfigStore.getInstance()

afterEach(() => {
  store.remove('im-lark')
  store.remove('im-feishu')
})

describe('inc-251: Lark 入站状态条目', () => {
  it('im-lark 回调配置齐备且启用 → 报告条目(单测上下文端点未启动, running=false 计数 0)', () => {
    store.set('im-lark', { enabled: true, callbackToken: 'lark-vtoken' })
    const st = getInboundStatus()['im-lark']
    expect(st).toBeDefined()
    expect(st?.running).toBe(false)
    expect(st?.messages).toBe(0)
  })

  it('im-lark 启用但凭证缺失 → 不报告条目(失败关闭, 与飞书同纪律)', () => {
    store.remove('im-lark')
    store.set('im-lark', { enabled: true })
    expect(getInboundStatus()['im-lark']).toBeUndefined()
  })

  it('im-lark 未启用 → 不报告条目', () => {
    store.remove('im-lark')
    store.set('im-lark', { enabled: false, callbackToken: 'lark-vtoken' })
    expect(getInboundStatus()['im-lark']).toBeUndefined()
  })

  it('回归: im-feishu 条目语义不变(配置齐备即报告)', () => {
    store.set('im-feishu', { enabled: true, callbackToken: 'feishu-vtoken' })
    expect(getInboundStatus()['im-feishu']).toBeDefined()
  })
})
