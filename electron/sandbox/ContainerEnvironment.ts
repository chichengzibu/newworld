import fs from 'node:fs'
import path from 'node:path'

const WINDOWS_CHILD_ENV_KEYS = [
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'SystemDrive',
  'ComSpec',
  'USERNAME',
  'USERDOMAIN',
  'COMPUTERNAME',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'CommonProgramFiles',
  'CommonProgramFiles(x86)',
  'PUBLIC',
  'OS',
] as const

/**
 * Build a non-secret Windows environment for an AppContainer child.
 *
 * The real user profile is never exposed. HOME/TEMP/APPDATA point into the
 * writable workspace, while only machine-level, non-credential variables are
 * inherited from the parent.
 */
export function buildWindowsContainerEnvironment(
  workspace: string,
  extraEnv: Record<string, string> = {},
): Record<string, string> {
  fs.mkdirSync(workspace, { recursive: true })
  const tempDir = path.join(workspace, '.nw-tmp')
  const localAppData = path.join(tempDir, 'AppData', 'Local')
  const roamingAppData = path.join(tempDir, 'AppData', 'Roaming')
  fs.mkdirSync(localAppData, { recursive: true })
  fs.mkdirSync(roamingAppData, { recursive: true })

  const env: Record<string, string> = {}
  for (const key of WINDOWS_CHILD_ENV_KEYS) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  env.PATH ??= ''
  env.SYSTEMROOT ??= ''
  env.USERPROFILE = workspace
  env.HOME = workspace
  env.TEMP = tempDir
  env.TMP = tempDir
  env.APPDATA = roamingAppData
  env.LOCALAPPDATA = localAppData

  const grantCache =
    process.env.NW_APPCONTAINER_CACHE ??
    (process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'NewWorld', 'appcontainer-grants-v1.txt')
      : undefined)
  if (grantCache) env.NW_APPCONTAINER_CACHE = grantCache

  return { ...env, ...extraEnv }
}
