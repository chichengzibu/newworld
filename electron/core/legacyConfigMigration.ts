/**
 * New World - 旧版明文配置迁移统一协议
 *
 * 【要补的短板】LLM / IM 两个加密配置存储曾各自携带一份旧版明文迁移
 * 逻辑,协议逐行重复(读取 → 归一化 → 写入新存储 → 持久化 → 删除旧
 * 文件;任一环节失败则保留原件、隔离诊断副本并阻塞写入)。协议重复意味
 * 着修一处 fail-closed 行为要修两处,容易漏改造成行为分叉。本模块把
 * 协议收敛为单一实现,各 store 只保留自己的归一化规则与主键策略。
 *
 * 【信任模型 / fail-closed】
 * 1. 任一环节失败(JSON 解析、归一化、apply、持久化)都不删除旧明文
 *    文件;先做诊断副本(preserveJsonFile 复制而非移动),副本本身失败
 *    也保留原件,绝不因"清理现场"丢用户数据。
 * 2. protected 结果要求调用方阻塞写入(writeBlocked),当前版本不覆盖
 *    受保护数据;migrated 结果由调用方落到健康度上报。
 * 3. helper 不决定"什么是合法数据"——那是 normalize 回调(各 store 的
 *    schema 校验)的职责;它只保证协议顺序与失败语义。
 *
 * 【为什么不并入 MCP】McpConfigStore 的迁移源是内存 ConfigStore
 * (config.json 的 mcp.servers),不是明文文件:成功后删配置键而非删
 * 文件,失败无文件可保留,且对非法条目有部分隔离语义。强行套进文件
 * 协议只会扭曲语义,故保持独立。
 */
import * as fs from 'node:fs'
import { preserveJsonFile, type PersistenceHealth } from './persistedJson'

export type LegacyPlaintextMigrationResult =
  | { kind: 'absent' }
  | { kind: 'migrated'; count: number; health: PersistenceHealth }
  | { kind: 'protected'; health: PersistenceHealth }

export interface LegacyPlaintextMigrationOptions<TItem> {
  /** 旧版明文文件路径(userData/ 下的 legacy 文件) */
  legacyPath: string
  /** 新加密存储路径,用于健康度上报 */
  storePath: string
  schemaVersion: number
  /** 日志前缀,如 'LlmConfigStore' */
  label: string
  log: {
    info(message: string, ...args: unknown[]): void
    error(message: string, ...args: unknown[]): void
  }
  /** 归一化旧版 JSON 为条目;抛错视为迁移失败 */
  normalize: (raw: unknown) => TItem[]
  /** 把归一化条目写入新存储(仅内存,不持久化) */
  apply: (items: TItem[]) => void
  /** 持久化新存储;抛错视为迁移失败(旧文件保留) */
  persist: () => void
}

/**
 * 执行旧版明文文件迁移协议。
 *
 * - absent:旧文件不存在,什么都不做(正常路径,非错误)。
 * - migrated:读取、归一化、apply、日志、持久化、删除旧文件全部成功;
 *   health 指向新存储,sourceSchemaVersion 固定为 1(旧版明文无版本)。
 * - protected:任一环节失败;旧文件保留且已做诊断副本,health 指向旧
 *   文件并携带 preservedPath / error,调用方必须阻塞写入。
 */
export function migrateLegacyPlaintextFile<TItem>(
  options: LegacyPlaintextMigrationOptions<TItem>,
): LegacyPlaintextMigrationResult {
  const { legacyPath, storePath, schemaVersion, label, log, normalize, apply, persist } = options
  if (!fs.existsSync(legacyPath)) return { kind: 'absent' }
  try {
    const data = fs.readFileSync(legacyPath, 'utf-8')
    const items = normalize(JSON.parse(data))
    apply(items)
    log.info(`${label}: migrated ${items.length} entries from legacy plaintext file`)
    persist()
    fs.unlinkSync(legacyPath)
    return {
      kind: 'migrated',
      count: items.length,
      health: {
        status: 'migrated',
        filePath: storePath,
        schemaVersion,
        sourceSchemaVersion: 1,
        detectedAt: Date.now(),
      },
    }
  } catch (error) {
    let preservedPath: string | undefined
    try {
      preservedPath = preserveJsonFile(legacyPath, 'corrupt', undefined, false)
    } catch {
      // 诊断副本做不出来时,原件原样保留,不额外报错
    }
    const health: PersistenceHealth = {
      status: 'protected',
      filePath: legacyPath,
      schemaVersion,
      preservedPath,
      error: error instanceof Error ? error.message : String(error),
      detectedAt: Date.now(),
    }
    log.error(`${label}: legacy migration failed; writes are blocked`, health)
    return { kind: 'protected', health }
  }
}