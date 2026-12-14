/**
 * [inc-371] 对话框路径记忆面单测 —— deriveDialogDirectory 纯函数。
 * 目录段推导: 正斜杠/反斜杠/混合分隔符 / 无分隔符回 null /
 * 空串与非字符串防御回 null(fail-open 调用方回退纪律)。
 */
import { describe, it, expect } from 'vitest'
import { deriveDialogDirectory } from '../../src/utils/dialogPathMemory'

const BS = String.fromCharCode(92)

describe('[inc-371] deriveDialogDirectory', () => {
  it('正斜杠路径: 返回目录段', () => {
    expect(deriveDialogDirectory('C:/evidence/export.json')).toBe('C:/evidence')
  })

  it('反斜杠路径(Windows 原生): 返回目录段', () => {
    expect(deriveDialogDirectory('C:' + BS + 'evidence' + BS + 'export.json')).toBe('C:' + BS + 'evidence')
  })

  it('混合分隔符: 取最后分隔符位置', () => {
    expect(deriveDialogDirectory('C:/evidence' + BS + 'export.json')).toBe('C:/evidence')
  })

  it('无分隔符(纯文件名): 返回 null', () => {
    expect(deriveDialogDirectory('export.json')).toBeNull()
  })

  it('空串: 返回 null', () => {
    expect(deriveDialogDirectory('')).toBeNull()
  })

  it('非字符串输入: 防御回 null', () => {
    expect(deriveDialogDirectory(null as unknown as string)).toBeNull()
    expect(deriveDialogDirectory(42 as unknown as string)).toBeNull()
  })
})