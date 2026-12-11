import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'

export const MANIFEST_NAMES = Object.freeze({
  win32: 'latest.yml',
  darwin: 'latest-mac.yml',
  linux: 'latest-linux.yml',
})

const PLATFORM_ALIASES = Object.freeze({
  win: 'win32',
  win32: 'win32',
  windows: 'win32',
  mac: 'darwin',
  macos: 'darwin',
  darwin: 'darwin',
  linux: 'linux',
})

const INSTALLER_EXTENSIONS = Object.freeze({
  win32: ['.exe'],
  darwin: ['.dmg'],
  linux: ['.AppImage', '.deb', '.rpm'],
})

export function normalizePlatform(value = process.platform) {
  const key = String(value ?? '').trim().toLowerCase().replace(/^--/, '')
  const platform = PLATFORM_ALIASES[key]
  if (!platform) throw new Error(`unsupported release platform: ${value}`)
  return platform
}

export function manifestFileName(platform = process.platform) {
  return MANIFEST_NAMES[normalizePlatform(platform)]
}

export function installerExtensions(platform = process.platform) {
  return INSTALLER_EXTENSIONS[normalizePlatform(platform)]
}

function extensionRank(name, platform) {
  const lower = name.toLowerCase()
  return installerExtensions(platform).findIndex((ext) => lower.endsWith(ext.toLowerCase()))
}

export function findInstallers(dirAbs, platform = process.platform) {
  let names = []
  try {
    names = fs.readdirSync(dirAbs)
  } catch {
    return []
  }

  return names
    .filter((name) => {
      const lower = name.toLowerCase()
      if (extensionRank(name, platform) < 0) return false
      if (lower.includes('uninstaller')) return false
      if (lower.includes('.blockmap')) return false
      return true
    })
    .map((name) => {
      const full = path.join(dirAbs, name)
      let size = 0
      try {
        size = fs.statSync(full).size
      } catch {
        return null
      }
      return { name, full, size, rank: extensionRank(name, platform) }
    })
    .filter(Boolean)
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
}

export function hashFile(filePath, algorithm, encoding) {
  const hash = crypto.createHash(algorithm)
  const fd = fs.openSync(filePath, 'r')
  const chunk = Buffer.allocUnsafe(1024 * 1024)
  try {
    let bytesRead = 0
    do {
      bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)
      if (bytesRead > 0) hash.update(chunk.subarray(0, bytesRead))
    } while (bytesRead > 0)
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest(encoding)
}

export function sha512Base64(filePath) {
  return hashFile(filePath, 'sha512', 'base64')
}

export function sha256Hex(filePath) {
  return hashFile(filePath, 'sha256', 'hex')
}

export function buildLatestYml({ version, files, releaseDate }) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('latest manifest requires at least one file')
  }
  const primary = files[0]
  const lines = [
    `version: ${version}`,
    'files:',
  ]
  for (const file of files) {
    lines.push(
      `  - url: ${file.url}`,
      `    sha512: ${file.sha512}`,
      `    size: ${file.size}`,
    )
  }
  lines.push(
    `path: ${primary.url}`,
    `sha512: ${primary.sha512}`,
    `releaseDate: '${releaseDate}'`,
    '',
  )
  return lines.join('\n')
}

export function buildSha256Sums({ files }) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('checksum file requires at least one file')
  }
  return [
    '# SHA256 checksums',
    '',
    'This version is not code-signed. Windows may show an unknown-publisher warning.',
    'Verify downloads with the hashes below before running them.',
    '',
    'Windows:     Get-FileHash <file> -Algorithm SHA256',
    'macOS/Linux: shasum -a 256 <file>',
    '',
    ...files.map((file) => `${file.sha256}  ${file.url}`),
    '',
  ].join('\n')
}

export function parseLatestYml(text) {
  const manifest = { files: [] }
  let current = null
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (!line.trim()) continue
    const top = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/)
    if (top) {
      const [, key, value] = top
      if (key === 'files') {
        current = null
        continue
      }
      manifest[key] = value.replace(/^'(.*)'$/, '$1')
      continue
    }
    const firstFile = line.match(/^\s*-\s+url:\s*(.+)$/)
    if (firstFile) {
      current = { url: firstFile[1].trim() }
      manifest.files.push(current)
      continue
    }
    const field = line.match(/^\s+(sha512|size):\s*(.+)$/)
    if (field && current) {
      current[field[1]] = field[1] === 'size' ? Number(field[2].trim()) : field[2].trim()
    }
  }
  return manifest
}

export function verifyLatestManifest(manifest, dirAbs) {
  const errors = []
  if (!manifest || !Array.isArray(manifest.files) || manifest.files.length === 0) {
    return ['manifest has no files entries']
  }
  if (!manifest.version) errors.push('manifest is missing version')
  if (!manifest.path) errors.push('manifest is missing top-level path')

  for (const entry of manifest.files) {
    if (!entry.url) {
      errors.push('manifest contains a file entry without url')
      continue
    }
    const full = path.join(dirAbs, entry.url)
    if (!fs.existsSync(full)) {
      errors.push(`artifact is missing: ${entry.url}`)
      continue
    }
    let stat
    try {
      stat = fs.statSync(full)
    } catch (err) {
      errors.push(`cannot stat ${entry.url}: ${err?.message ?? err}`)
      continue
    }
    if (!Number.isFinite(entry.size) || entry.size !== stat.size) {
      errors.push(`size mismatch for ${entry.url}: manifest=${entry.size} actual=${stat.size}`)
    }
    if (!entry.sha512) {
      errors.push(`sha512 is missing for ${entry.url}`)
      continue
    }
    const actualSha512 = sha512Base64(full)
    if (entry.sha512 !== actualSha512) {
      errors.push(`sha512 mismatch for ${entry.url}`)
    }
  }

  const primary = manifest.files.find((file) => file.url === manifest.path)
  if (manifest.path && !primary) {
    errors.push(`top-level path is not listed in files: ${manifest.path}`)
  } else if (primary && manifest.sha512 && primary.sha512 !== manifest.sha512) {
    errors.push(`top-level sha512 differs from files entry: ${manifest.path}`)
  }

  return errors
}
