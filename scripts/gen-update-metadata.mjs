#!/usr/bin/env node
/**
 * Generate electron-updater metadata when electron-builder exits before its
 * final metadata step. The manifest name follows the target platform:
 * latest.yml (Windows), latest-mac.yml (macOS), latest-linux.yml (Linux).
 *
 * Usage:
 *   node scripts/gen-update-metadata.mjs
 *   node scripts/gen-update-metadata.mjs --dir=<path> --platform=win
 *   node scripts/gen-update-metadata.mjs --dir=<path> --platform=mac --expect-installer
 *   node scripts/gen-update-metadata.mjs --dry
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildLatestYml,
  buildSha256Sums,
  findInstallers,
  manifestFileName,
  normalizePlatform,
  sha256Hex,
  sha512Base64,
} from './lib/release-metadata.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs() {
  const args = process.argv.slice(2)
  const valueOf = (prefix) => args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length)
  return {
    dir: valueOf('--dir=') || process.env.NW_RELEASE_DIR || 'release',
    platform: normalizePlatform(valueOf('--platform=') || process.env.NW_PLATFORM || process.platform),
    dry: args.includes('--dry'),
    expectInstaller: args.includes('--expect-installer'),
  }
}

function readVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf-8'))
    return String(pkg.version ?? '')
  } catch {
    return ''
  }
}

function main() {
  const { dir, platform, dry, expectInstaller } = parseArgs()
  const dirAbs = path.isAbsolute(dir) ? dir : path.join(repoRoot, dir)
  const installers = findInstallers(dirAbs, platform)

  if (installers.length === 0) {
    const message = `[update-meta] ${dirAbs} has no ${platform} installer`
    if (expectInstaller) {
      console.error(`${message}; release is not installable`)
      process.exitCode = 1
      return
    }
    console.log(`${message}; skipping update metadata`)
    return
  }

  const version = readVersion()
  if (!version) {
    console.warn('[update-meta] package.json has no version; skipping')
    return
  }

  const files = installers.map((installer) => ({
    url: installer.name,
    full: installer.full,
    size: installer.size,
    sha512: sha512Base64(installer.full),
    sha256: sha256Hex(installer.full),
  }))

  const manifestName = manifestFileName(platform)
  const manifestPath = path.join(dirAbs, manifestName)
  const sumsPath = path.join(dirAbs, 'SHA256SUMS.txt')
  const missingBlockmaps = files.filter((file) => !fs.existsSync(`${file.full}.blockmap`))

  const sums = buildSha256Sums({ files })
  if (!dry) {
    fs.writeFileSync(sumsPath, sums, 'utf-8')
    console.log('[update-meta] wrote SHA256SUMS.txt')
  }

  if (fs.existsSync(manifestPath) && missingBlockmaps.length === 0) {
    console.log(`[update-meta] ${manifestName} and all blockmaps already exist; keeping builder output`)
    return
  }

  const yml = buildLatestYml({
    version,
    files,
    releaseDate: new Date().toISOString(),
  })

  if (dry) {
    console.log(`[update-meta] (dry) would write ${manifestName}:\n${yml}`)
    return
  }

  fs.writeFileSync(manifestPath, yml, 'utf-8')
  console.log(
    `[update-meta] wrote ${manifestName} with ${files.length} file(s): ` +
    files.map((file) => `${file.url} (${(file.size / 1048576).toFixed(1)}MB)`).join(', '),
  )

  if (missingBlockmaps.length > 0) {
    console.warn(
      `[update-meta] missing blockmap for ${missingBlockmaps.map((file) => file.url).join(', ')}; ` +
      'incremental updates may fall back to full downloads',
    )
  }
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  try {
    main()
  } catch (err) {
    console.error(`[update-meta] failed: ${err?.message ?? err}`)
    process.exitCode = 1
  }
}

export { buildLatestYml }
