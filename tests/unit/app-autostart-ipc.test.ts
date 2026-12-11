/**
 * inc-169 app 域开机自启 IPC 桥接测试(electron/ipc/app-config.ts)
 *
 * 背景:设置页「开机自启」此前为纯装饰开关(局部 ref 翻转,无持久化无主进程消费);
 * 本批新增 app:isAutoLaunch/app:setAutoLaunch 通道桥接 OS 登录项
 * (app.getLoginItemSettings/setLoginItemSettings)。本矩阵钉住桥接层:
 *   A isAutoLaunch 契约(openAtLogin true/false → data 布尔;缺失/坏形状 → false;异常 → 失败信封);
 *   B setAutoLaunch 非打包环境失败关闭(不调 setLoginItemSettings,error 文案如实);
 *   C 打包环境 set 成功(openAtLogin 如实传递;非布尔输入防御归一 false;关闭路径);
 *   D 异常兜底(setLoginItemSettings 抛错 → 失败信封)。
 * electron 模块走全局 mock(tests/unit/electron-setup.ts,inc-169 补 isPackaged/
 * getLoginItemSettings/setLoginItemSettings 测试面);app-config.ts 同文件还注册
 * config 域与 recovery 域等其他 handler,本矩阵只调用开机自启两通道。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ipcMain, app } from 'electron'

import { registerAppConfigIpc } from '../../electron/ipc/app-config'

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }

function invokeChannel(channel: string, ...args: unknown[]): unknown {
  const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)
  if (!call) throw new Error(`missing IPC handler: ${channel}`)
  return (call[1] as (event: unknown, ...rest: unknown[]) => unknown)({}, ...args)
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(app as any).isPackaged = false
  vi.mocked(app.getLoginItemSettings).mockReturnValue({ openAtLogin: false } as never)
  registerAppConfigIpc({ log } as never)
})

describe('A isAutoLaunch 契约', () => {
  it('openAtLogin true → { success: true, data: true }', async () => {
    vi.mocked(app.getLoginItemSettings).mockReturnValue({ openAtLogin: true } as never)
    const r = await invokeChannel('app:isAutoLaunch')
    expect(r).toEqual({ success: true, data: true })
  })

  it('openAtLogin false → data false', async () => {
    const r = await invokeChannel('app:isAutoLaunch')
    expect(r).toEqual({ success: true, data: false })
  })

  it('openAtLogin 缺失/坏形状 → false(=== true 防御读取)', async () => {
    vi.mocked(app.getLoginItemSettings).mockReturnValue({} as never)
    const r = await invokeChannel('app:isAutoLaunch')
    expect(r).toEqual({ success: true, data: false })
  })

  it('getLoginItemSettings 抛错 → 失败信封', async () => {
    vi.mocked(app.getLoginItemSettings).mockImplementation(() => {
      throw new Error('os failure')
    })
    const r = (await invokeChannel('app:isAutoLaunch')) as any
    expect(r.success).toBe(false)
    expect(typeof r.error).toBe('string')
  })
})

describe('B setAutoLaunch 非打包环境失败关闭', () => {
  it('isPackaged false → 不调 setLoginItemSettings,error 文案如实', async () => {
    const r = (await invokeChannel('app:setAutoLaunch', true)) as any
    expect(r.success).toBe(false)
    expect(r.error).toContain('打包')
    expect(app.setLoginItemSettings).not.toHaveBeenCalled()
  })
})

describe('C 打包环境 set 成功', () => {
  it('packaged + true → setLoginItemSettings({ openAtLogin: true }) 且 success', async () => {
    ;(app as any).isPackaged = true
    const r = await invokeChannel('app:setAutoLaunch', true)
    expect(r).toEqual({ success: true })
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true })
  })

  it('packaged + false → openAtLogin false(关闭路径)', async () => {
    ;(app as any).isPackaged = true
    await invokeChannel('app:setAutoLaunch', false)
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: false })
  })

  it('非布尔输入 → 防御归一 false', async () => {
    ;(app as any).isPackaged = true
    await invokeChannel('app:setAutoLaunch', 'yes' as never)
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: false })
  })
})

describe('D 异常兜底', () => {
  it('setLoginItemSettings 抛错 → 失败信封', async () => {
    ;(app as any).isPackaged = true
    vi.mocked(app.setLoginItemSettings).mockImplementation(() => {
      throw new Error('os failure')
    })
    const r = (await invokeChannel('app:setAutoLaunch', true)) as any
    expect(r.success).toBe(false)
    expect(typeof r.error).toBe('string')
  })
})
