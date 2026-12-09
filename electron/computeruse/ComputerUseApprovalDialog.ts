import { BrowserWindow, dialog } from 'electron'
import type { WindowsInputPlan } from './WindowsInputController'

/**
 * OS-level approval used by the legacy A5 demo workflow. The production Agent
 * tool uses the chat confirmation dialog through ToolGate instead.
 */
export async function approveSingleComputerUseAction(
  _plan: WindowsInputPlan,
  description: string,
): Promise<boolean> {
  const owner = BrowserWindow.getFocusedWindow()
    ?? BrowserWindow.getAllWindows().find(window => !window.isDestroyed())
    ?? undefined
  if (!owner) return false

  const result = await dialog.showMessageBox(owner, {
    type: 'warning',
    title: '确认 Computer Use 桌面动作',
    message: '是否允许本次单步桌面输入？',
    detail: `${description}\n\n只批准这一次动作。窗口切换、超时、敏感应用或多显示器会失败关闭。`,
    buttons: ['允许本次动作', '拒绝'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  })
  return result.response === 0
}
