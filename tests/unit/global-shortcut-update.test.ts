/**
 * inc-157 GlobalShortcut.updateShortcut 单元测试(electron/core/GlobalShortcut.ts)
 *
 * 钉住 inc-157 修正:newConversation 分支此前在 configStore.set 之后才读旧配置,
 * 拿到的恒为新值——旧加速键永不注销、残留注册(旧快捷键继续生效,违背用户配置)。
 * 修正为先取旧配置再落新值。同时如实钉住既有语义:toggleWindow 分支全量重注册;
 * sendMessage 分支仅持久化不注册(registerAll 只覆盖 toggleWindow/newConversation 两档)。
 *
 * electron 模块级 mock:globalShortcut register/unregister 间谍;
 * WindowManager / D1ScreenshotQA 模块 mock(重依赖图,本测试路径不触达其逻辑)。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const spies = vi.hoisted(() => ({
  register: vi.fn(() => true),
  unregister: vi.fn(),
  isRegistered: vi.fn(() => false),
}))

vi.mock('electron', () => ({
  globalShortcut: {
    register: spies.register,
    unregister: spies.unregister,
    isRegistered: spies.isRegistered,
  },
  BrowserWindow: class {},
  app: { getPath: () => '/tmp', getVersion: () => '0.0.0', getPlatform: () => 'linux', getAppPath: () => '/tmp' },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  dialog: { showMessageBox: vi.fn(), showSaveDialog: vi.fn() },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() },
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
}))

vi.mock('../../electron/core/WindowManager', () => ({
  WindowManager: { getInstance: () => ({ getMainWindow: () => null }) },
}))

vi.mock('../../electron/skill/builtin/D1ScreenshotQA', () => ({
  handleD1Shortcut: vi.fn(() => false),
}))

import { GlobalShortcut } from '../../electron/core/GlobalShortcut'
import { ConfigStore } from '../../electron/core/ConfigStore'

beforeEach(() => {
  // 全新单例(destroy 清空实例与注册表);随后清间谍,保证断言只计本用例的调用。
  GlobalShortcut.getInstance().destroy()
  vi.clearAllMocks()
  // ConfigStore 内存缓存跨用例存活:每个用例显式落三个键,保证确定性。
  const store = ConfigStore.getInstance()
  store.set('shortcuts.toggleWindow', 'CommandOrControl+Alt+P')
  store.set('shortcuts.newConversation', 'CommandOrControl+Alt+N')
  store.set('shortcuts.sendMessage', 'CommandOrControl+Enter')
})

describe('T1 toggleWindow 更新:持久化 + 全量重注册', () => {
  it('T1 新值落盘,unregisterAll+registerAll 按新配置重注册两个档', () => {
    const gs = GlobalShortcut.getInstance()
    const ok = gs.updateShortcut('toggleWindow', 'Ctrl+Alt+J')
    expect(ok).toBe(true)
    expect(gs.getShortcutConfig().toggleWindow).toBe('Ctrl+Alt+J')
    expect(spies.register).toHaveBeenCalledWith('Ctrl+Alt+J', expect.any(Function))
    expect(spies.register).toHaveBeenCalledWith('CommandOrControl+Alt+N', expect.any(Function))
  })
})

describe('T2 newConversation 更新:按旧值注销(inc-157 修正钉)', () => {
  it('T2 第二次更新注销旧加速键并注册新加速键', () => {
    const gs = GlobalShortcut.getInstance()
    gs.updateShortcut('newConversation', 'Ctrl+Alt+N')
    spies.unregister.mockClear()
    spies.register.mockClear()
    const ok = gs.updateShortcut('newConversation', 'Ctrl+Alt+M')
    expect(ok).toBe(true)
    // 修正钉:注销的必须是旧值 Ctrl+Alt+N(set 之前捕获的旧配置)。
    // 若回退到 set 之后读取的旧写法,oldAccelerator 恒为新值(不在注册表,
    // 实际不会注销),且旧键 Ctrl+Alt+N 残留注册——本断言立即报红。
    expect(spies.unregister).toHaveBeenCalledWith('Ctrl+Alt+N')
    expect(spies.register).toHaveBeenCalledWith('Ctrl+Alt+M', expect.any(Function))
    expect(gs.getShortcutConfig().newConversation).toBe('Ctrl+Alt+M')
  })
})

describe('T3 sendMessage 更新:仅持久化不注册(既有语义如实)', () => {
  it('T3 落盘但不触发任何注册', () => {
    const gs = GlobalShortcut.getInstance()
    const ok = gs.updateShortcut('sendMessage', 'CommandOrControl+J')
    expect(ok).toBe(true)
    expect(gs.getShortcutConfig().sendMessage).toBe('CommandOrControl+J')
    expect(spies.register).not.toHaveBeenCalled()
  })
})
