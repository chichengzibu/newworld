/**
 * New World — 插件 ZIP 安装器(本地安装 v1)
 *
 * 【要补的短板】插件 v1 的安装只有「手动放目录」。本模块补上 zip 包安装:
 * 解压到临时目录 → 校验 → 提交到 userData/plugins/<id>/。解压复用
 * core/safeArchive 的技能包同款加固:zip-slip 防御、符号链接拒绝、
 * 流式大小预算、不覆盖写。
 *
 * 【边界】安装 ≠ 启用:装好后由 PluginManager.refresh() 收编,用户在
 * 设置页显式启用;id 已存在即拒绝(v1 不做破坏性覆盖);任何一步失败都
 * 清理临时目录与目标目录,不留半安装插件。清单文件名校验与 PluginHost
 * 扫描口径一致(目录根部、精确 plugin.json)。
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { getHost } from '../platform/runtime'
import { LogManager } from '../core/LogManager'
import {
  extractArchiveEntry,
  hasSymlinkArchiveEntry,
  normalizeArchiveEntryPath,
  resolveArchiveEntryPath,
  type ArchiveEntryLike,
} from '../core/safeArchive'
import { parsePluginManifest } from './PluginManifest'

const MAX_PLUGIN_ZIP_ARCHIVE_BYTES = 8 * 1024 * 1024
const MAX_PLUGIN_ZIP_ENTRIES = 200
const MAX_PLUGIN_ZIP_ENTRY_BYTES = 4 * 1024 * 1024
const MAX_PLUGIN_ZIP_TOTAL_BYTES = 16 * 1024 * 1024

export type PluginInstallOutcome =
  | { ok: true; pluginId: string; dir: string }
  | { ok: false; error: string }

/** 在解压树里找清单;返回全部命中(0 / >1 都由调用方拒绝,fail-closed) */
function findPluginManifestDocs(root: string): string[] {
  const hits: string[] = []
  const walk = (dir: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.name === 'plugin.json') {
        hits.push(full)
      }
    }
  }
  walk(root)
  return hits
}

export class PluginInstaller {
  private log = LogManager.getInstance()
  private readonly pluginsDir: string

  constructor(opts: { pluginsDir?: string } = {}) {
    this.pluginsDir = opts.pluginsDir ?? path.join(getHost().getPath('userData'), 'plugins')
  }

  /** 测试注入:直接指向临时目录,避开宿主单例 */
  static createForTest(pluginsDir: string): PluginInstaller {
    return new PluginInstaller({ pluginsDir })
  }

  async installFromZip(zipPath: string): Promise<PluginInstallOutcome> {
    let tmpRoot = ''
    let committedDir = ''
    let committed = false
    try {
      if (!fs.existsSync(zipPath)) return { ok: false, error: '压缩包不存在' }
      if (!/\.zip$/i.test(zipPath)) return { ok: false, error: '仅支持 .zip 格式的插件包' }
      const archiveSize = fs.statSync(zipPath).size
      if (archiveSize > MAX_PLUGIN_ZIP_ARCHIVE_BYTES) {
        return { ok: false, error: `插件包超过 ${MAX_PLUGIN_ZIP_ARCHIVE_BYTES} bytes 压缩大小上限` }
      }

      const JSZip = (await import('jszip')).default
      const buffer = fs.readFileSync(zipPath)
      const zip = await JSZip.loadAsync(buffer)

      const entries = Object.entries(zip.files).filter(([, file]) => !file.dir)
      if (entries.length > MAX_PLUGIN_ZIP_ENTRIES) {
        return { ok: false, error: `插件包条目数 ${entries.length} 超过 ${MAX_PLUGIN_ZIP_ENTRIES} 上限` }
      }

      tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-plugin-'))
      const targets: Array<{ file: ArchiveEntryLike; dest: string }> = []
      for (const [relativePath, file] of entries) {
        // JSZip 的类型声明停留在遗留 NodeJS.ReadableStream;运行时 nodeStream 返回 stream.Readable
        const entry = file as unknown as ArchiveEntryLike
        const originalName = entry.unsafeOriginalName ?? relativePath
        if (hasSymlinkArchiveEntry(entry)) {
          throw new Error(`插件包不允许符号链接: ${originalName.slice(0, 160)}`)
        }
        const normalized = normalizeArchiveEntryPath(originalName)
        targets.push({ file: entry, dest: resolveArchiveEntryPath(tmpRoot, normalized) })
      }

      let extractedBytes = 0
      for (const target of targets) {
        fs.mkdirSync(path.dirname(target.dest), { recursive: true })
        extractedBytes += await extractArchiveEntry(
          target.file,
          target.dest,
          MAX_PLUGIN_ZIP_TOTAL_BYTES - extractedBytes,
          { maxEntryBytes: MAX_PLUGIN_ZIP_ENTRY_BYTES, maxTotalBytes: MAX_PLUGIN_ZIP_TOTAL_BYTES },
        )
      }

      const manifestHits = findPluginManifestDocs(tmpRoot)
      if (manifestHits.length === 0) {
        return { ok: false, error: '插件包中未找到 plugin.json 清单' }
      }
      if (manifestHits.length > 1) {
        return { ok: false, error: '插件包中存在多个 plugin.json,无法确定插件根目录' }
      }
      const pluginRoot = path.dirname(manifestHits[0])

      let rawManifest: unknown
      try {
        rawManifest = JSON.parse(fs.readFileSync(manifestHits[0], 'utf-8'))
      } catch {
        return { ok: false, error: 'plugin.json 不是合法 JSON' }
      }
      const parsed = parsePluginManifest(rawManifest, 'plugin.json')
      if (!parsed.ok || !parsed.manifest) {
        return { ok: false, error: parsed.error ?? 'plugin.json 校验失败' }
      }
      const pluginId = parsed.manifest.id

      // 入口模块必须真实存在(宿主激活时还会再校验,这里只是提前失败)
      const entryRoot = path.resolve(pluginRoot)
      const entryPath = path.resolve(pluginRoot, parsed.manifest.main.split('/').join(path.sep))
      if (
        !entryPath.startsWith(entryRoot + path.sep)
        || !fs.existsSync(entryPath)
        || !fs.statSync(entryPath).isFile()
      ) {
        return { ok: false, error: `清单声明的入口模块不存在: ${parsed.manifest.main}` }
      }

      const targetDir = path.join(this.pluginsDir, pluginId)
      if (fs.existsSync(targetDir)) {
        return { ok: false, error: `插件已存在: ${pluginId}(v1 不覆盖已有插件,请先删除旧版本)` }
      }

      fs.mkdirSync(this.pluginsDir, { recursive: true })
      fs.mkdirSync(targetDir)
      committedDir = targetDir
      await fs.promises.cp(pluginRoot, targetDir, { recursive: true })
      committed = true

      this.log.info('[PluginInstaller] 插件包安装成功', { pluginId, dir: targetDir })
      return { ok: true, pluginId, dir: targetDir }
    } catch (error) {
      this.log.error('[PluginInstaller] 插件包安装失败', error)
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    } finally {
      if (tmpRoot) {
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* best effort */ }
      }
      if (!committed && committedDir) {
        try { fs.rmSync(committedDir, { recursive: true, force: true }) } catch { /* best effort */ }
      }
    }
  }
}
