/**
 * inc-157 shortcut 配置 IPC 域对抗矩阵(electron/ipc/shortcut.ts)
 *
 * 背景:设置页「全局唤起快捷键」经 useShortcutConfig 调用 electronAPI.shortcut.get/set,
 * 此前 preload 命名空间从未有这两个方法(UI 静默失效,inc-143 调用点守卫冻结清单入账);
 * 本批新增 shortcut:get/set 通道桥接主进程 GlobalShortcut(getShortcutConfig/updateShortcut)。
 * 本矩阵钉住桥接层:
 *   A get 契约与 fail-soft;B set 键白名单(只收渲染端契约键 'toggle');
 *   C 键映射(toggle→toggleWindow)与加速键基础校验;D 失败传播与异常兜底;
 *   E 响应键集与渲染端契约同构(Settings.test.ts mock 同构)。
 * GlobalShortcut 模块整体 mock——本文件只测桥接层;GlobalShortcut 本体的
 * updateShortcut 行为由 global-shortcut-update.test.ts 钉住。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ipcMain } from 'electron'

const { state, facade } = vi.hoisted(() => {
  const state = {
    config: { toggleWindow: 'Ctrl+Alt+P', newConversation: 'Ctrl+Alt+N', sendMessage: 'CommandOrControl+Enter' },
    getConfigThrows: null as Error | null,
    updateResult: true,
    updateThrows: null as Error | null,
  }
  const facade = {
    getShortcutConfig: vi.fn(() => {
      if (state.getConfigThrows) throw state.getConfigThrows
      return state.config
    }),
    updateShortcut: vi.fn(() => {
      if (state.updateThrows) throw state.updateThrows
      return state.updateResult
    }),
  }
  return { state, facade }
})

vi.mock('../../electron/core/GlobalShortcut', () => ({
  GlobalShortcut: { getInstance: () => facade },
}))

import { registerShortcutIpc } from '../../electron/ipc/shortcut'

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }

function invokeChannel(channel: string, ...args: unknown[]): unknown {
  const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)
  if (!call) throw new Error(`missing IPC handler: ${channel}`)
  return (call[1] as (event: unknown, ...rest: unknown[]) => unknown)({}, ...args)
}

beforeEach(() => {
  vi.clearAllMocks()
  state.getConfigThrows = null
  state.updateResult = true
  state.updateThrows = null
  state.config = { toggleWindow: 'Ctrl+Alt+P', newConversation: 'Ctrl+Alt+N', sendMessage: 'CommandOrControl+Enter' }
  registerShortcutIpc({ log, novaBoot: null } as never)
})

describe('A get 契约', () => {
  it('A1 返回渲染端契约形状 { success, data: { toggle } },值为 toggleWindow 配置', async () => {
    state.config.toggleWindow = 'Ctrl+Alt+J'
    const result = await invokeChannel('shortcut:get')
    expect(result).toEqual({ success: true, data: { toggle: 'Ctrl+Alt+J' } })
  })

  it('A2 getShortcutConfig 抛异常时 fail-soft 回 success:false 并记日志,不外抛', async () => {
    state.getConfigThrows = new Error('config read failed')
    const result = await invokeChannel('shortcut:get')
    expect(result).toMatchObject({ success: false })
    expect(log.error).toHaveBeenCalled()
  })
})

describe('B set 键白名单', () => {
  it.each([
    ['newConversation'],
    ['sendMessage'],
    ['__proto__'],
    ['constructor'],
    [''],
  ])('B 拒绝未知键 %s', async (key) => {
    const result = await invokeChannel('shortcut:set', key, 'Ctrl+Alt+P')
    expect(result).toMatchObject({ success: false })
    expect(facade.updateShortcut).not.toHaveBeenCalled()
  })

  it('B6 拒绝一切非字符串键', async () => {
    for (const key of [42, null, undefined, {}, []]) {
      const result = await invokeChannel('shortcut:set', key, 'Ctrl+Alt+P')
      expect(result).toMatchObject({ success: false })
    }
    expect(facade.updateShortcut).not.toHaveBeenCalled()
  })
})

describe('C 键映射与加速键校验', () => {
  it('C1 渲染端键 toggle 映射主进程 toggleWindow 档并返回 success', async () => {
    const result = await invokeChannel('shortcut:set', 'toggle', 'Ctrl+Alt+J')
    expect(facade.updateShortcut).toHaveBeenCalledWith('toggleWindow', 'Ctrl+Alt+J')
    expect(result).toEqual({ success: true })
  })

  it('C2 加速键两端空白被 trim 后透传', async () => {
    await invokeChannel('shortcut:set', 'toggle', '  Ctrl+Alt+K  ')
    expect(facade.updateShortcut).toHaveBeenCalledWith('toggleWindow', 'Ctrl+Alt+K')
  })

  it('C3 非字符串加速键拒绝', async () => {
    for (const acc of [42, null, undefined, {}, ['Ctrl+Alt+P']]) {
      const result = await invokeChannel('shortcut:set', 'toggle', acc)
      expect(result).toMatchObject({ success: false })
    }
    expect(facade.updateShortcut).not.toHaveBeenCalled()
  })

  it('C4 空字符串与纯空白加速键拒绝', async () => {
    for (const acc of ['', '   ', '\t\n']) {
      const result = await invokeChannel('shortcut:set', 'toggle', acc)
      expect(result).toMatchObject({ success: false })
    }
    expect(facade.updateShortcut).not.toHaveBeenCalled()
  })

  it('C5 超长加速键(>64)拒绝', async () => {
    const result = await invokeChannel('shortcut:set', 'toggle', 'Ctrl+' + 'A'.repeat(64))
    expect(result).toMatchObject({ success: false })
    expect(facade.updateShortcut).not.toHaveBeenCalled()
  })
})

describe('D 失败传播与异常兜底', () => {
  it('D1 updateShortcut 返回 false 时回 success:false 并携带 error', async () => {
    state.updateResult = false
    const result = await invokeChannel('shortcut:set', 'toggle', 'Ctrl+Alt+P')
    expect(result).toMatchObject({ success: false })
    expect((result as { error?: string }).error).toBeTruthy()
  })

  it('D2 updateShortcut 抛异常时 handler 兜底回 success:false 并记日志,不外抛', async () => {
    state.updateThrows = new Error('register exploded')
    const result = await invokeChannel('shortcut:set', 'toggle', 'Ctrl+Alt+P')
    expect(result).toMatchObject({ success: false })
    expect(log.error).toHaveBeenCalled()
  })
})

describe('E 响应键集与渲染端契约同构', () => {
  it('E1 get 回 success+data;set 成功仅回 success(与 Settings.test.ts mock 契约一致)', async () => {
    const get = (await invokeChannel('shortcut:get')) as Record<string, unknown>
    expect(Object.keys(get).sort()).toEqual(['data', 'success'])
    const set = (await invokeChannel('shortcut:set', 'toggle', 'Ctrl+Alt+P')) as Record<string, unknown>
    expect(Object.keys(set).sort()).toEqual(['success'])
  })
})
