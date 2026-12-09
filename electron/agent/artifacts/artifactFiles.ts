/**
 * New World - 成品文件公共件(扩展名 / MIME / 安全文件名)
 *
 * 【为什么抽出来】
 * create_artifact 与 create_artifact_batch 共用同一套落盘约定:
 * 扩展名映射、MIME 映射、文件名清洗。清洗规则是安全边界
 * (只取 basename、字符白名单、长度截断),两处各写一份必然漂移 ——
 * 抽到单一真源,批量工具与单份工具永远不会给出不同的文件名语义。
 */
import * as path from 'node:path'
import type { ArtifactType } from './officeTemplates'

export const EXT_BY_TYPE: Record<ArtifactType, string> = {
  document: '.docx',
  spreadsheet: '.xlsx',
  presentation: '.pptx',
}

export const MIME_BY_TYPE: Record<ArtifactType, string> = {
  document: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  spreadsheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  presentation: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

/** 文件名只取 basename、字符白名单(中英文数字._-)、截断 80 —— 路径穿越与非法字符在这里被挡住 */
export function safeFileName(raw: unknown, type: ArtifactType): string {
  const stem = path.basename(String(raw ?? ''))
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]/g, '_')
    .slice(0, 80) || 'artifact'
  return `${stem}${EXT_BY_TYPE[type]}`
}
