/**
 * New World - 对话框路径记忆面: 目录段推导(inc-371)
 *
 * 记忆路径为系统对话框返回的完整路径; 对话框预填时仅消费目录段 ——
 * 导出对话框组合默认文件名(避免默认覆写旧文件), 导入对话框无文件名预填概念。
 * '/' 与 Windows 反斜杠分隔符均处理(Electron 返回平台原生分隔符; 反斜杠经
 * String.fromCharCode(92) 避免源码转义歧义); 无分隔符/非字符串/空串返回 null
 * (调用方回退默认行为, fail-open 纪律)。
 */
const BACKSLASH = String.fromCharCode(92);

/** 推导路径的目录段: 无分隔符(纯文件名)或非字符串/空串返回 null。 */
export function deriveDialogDirectory(p: string): string | null {
  if (typeof p !== 'string' || p === '') return null;
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf(BACKSLASH));
  if (idx < 0) return null;
  return p.slice(0, idx);
}