import { app } from 'electron'
import path from 'node:path'

export interface BundledResourceContext {
  isPackaged: boolean
  appPath: string
  resourcesPath: string
}

/**
 * Resolve files copied by electron-builder's extraResources.
 *
 * Development reads from the repository, while packaged builds read from
 * `<install>/resources/resources`. Keeping this in one place prevents splash,
 * tray and window code from silently disagreeing about the packaged root.
 */
export function resolveBundledResourcePath(
  context: BundledResourceContext,
  ...segments: string[]
): string {
  const root = context.isPackaged ? context.resourcesPath : context.appPath
  return path.join(root, 'resources', ...segments)
}

export function getBundledResourcePath(...segments: string[]): string {
  return resolveBundledResourcePath(
    {
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
    },
    ...segments,
  )
}
