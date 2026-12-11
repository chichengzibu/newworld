import fs from 'node:fs'
import path from 'node:path'

export interface ResolvedWindowsCommand {
  command: string
  args: string[]
  shim?: 'npm' | 'npx' | 'corepack' | 'git'
  env?: Record<string, string>
  readOnlyGrantPaths?: string[]
  unavailableReason?: string
}

type PackageManagerShim = Exclude<NonNullable<ResolvedWindowsCommand['shim']>, 'git'>

export const PACKAGE_MANAGER_CLI_ENV = 'NEW_WORLD_PACKAGE_MANAGER_CLI'
export const WINDOWS_GIT_RUNTIME_ENV = 'NW_GIT_RUNTIME_PATH'
const LOAD_PACKAGE_MANAGER_CLI =
  `const fs=require('node:fs');` +
  `const path=require('node:path');` +
  'const realpathSync=fs.realpathSync;' +
  'const resolveRoot=(value)=>{' +
  `const text=typeof value==='string'?value:String(value);` +
  `return text.length===3&&text[1]===':'&&(text[2]==='\\\\'||text[2]==='/')` +
  `?text[0].toUpperCase()+':\\\\':undefined};` +
  'const realpathOrRoot=function(value,...args){' +
  'try{return realpathSync.call(this,value,...args)}' +
  'catch(error){const root=resolveRoot(error&&error.path);' +
  `if(error&&(error.code==='EPERM'||error.code==='EACCES')&&root){` +
  `return path.resolve(typeof value==='string'?value:String(value))}throw error}};` +
  'fs.realpathSync=realpathOrRoot;' +
  `const cli=process.env.${PACKAGE_MANAGER_CLI_ENV};` +
  'process.argv.splice(1,0,cli);require(cli)'

const LOAD_GIT_RUNTIME =
  `const fs=require('node:fs');` +
  `const path=require('node:path');` +
  `const vm=require('node:vm');` +
  'const realpathSync=fs.realpathSync;' +
  'const resolveRoot=(value)=>{' +
  `const text=typeof value==='string'?value:String(value);` +
  `return text.length===3&&text[1]===':'&&(text[2]==='\\\\'||text[2]==='/')` +
  `?text[0].toUpperCase()+':\\\\':undefined};` +
  'const realpathOrRoot=function(value,...args){' +
  'try{return realpathSync.call(this,value,...args)}' +
  'catch(error){const root=resolveRoot(error&&error.path);' +
  `if(error&&(error.code==='EPERM'||error.code==='EACCES')&&root){` +
  `return path.resolve(typeof value==='string'?value:String(value))}throw error}};` +
  'fs.realpathSync=realpathOrRoot;' +
  `const runtime=process.env.${WINDOWS_GIT_RUNTIME_ENV};` +
  'process.argv.splice(1,0,runtime);' +
  `const compiled=vm.compileFunction(fs.readFileSync(runtime,'utf8'),` +
  `['require','module','exports','__filename','__dirname'],{filename:runtime});` +
  'compiled(require,module,exports,runtime,path.dirname(runtime))'

const SHIMS: Record<PackageManagerShim, {
  wrappers: string[]
  cli: string[]
}> = {
  npm: {
    wrappers: ['npm.cmd', 'npm'],
    cli: ['node_modules', 'npm', 'bin', 'npm-cli.js'],
  },
  npx: {
    wrappers: ['npx.cmd', 'npx'],
    cli: ['node_modules', 'npm', 'bin', 'npx-cli.js'],
  },
  corepack: {
    wrappers: ['corepack.cmd', 'corepack'],
    cli: ['node_modules', 'corepack', 'dist', 'corepack.js'],
  },
}

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

function firstFile(candidates: string[]): string | undefined {
  return candidates.find(isFile)
}

function pathDirectories(envPath: string): string[] {
  return envPath
    .split(path.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
}

function commandName(command: string): string {
  const unquoted = command.replace(/^"(.*)"$/, '$1')
  return path.basename(unquoted).toLowerCase().replace(/\.(cmd|bat|exe)$/i, '')
}

function gitRuntimeCandidates(explicitPath?: string): string[] {
  if (explicitPath) return [explicitPath]
  if (process.env[WINDOWS_GIT_RUNTIME_ENV]) return [process.env[WINDOWS_GIT_RUNTIME_ENV]!]
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  return [
    resourcesPath ? path.join(resourcesPath, 'resources', 'git-runtime.cjs') : undefined,
    path.join(process.cwd(), 'resources', 'git-runtime.cjs'),
  ].filter((candidate): candidate is string => Boolean(candidate))
}

function findWrapper(command: string, envPath: string): string | undefined {
  const unquoted = command.replace(/^"(.*)"$/, '$1')
  if (path.isAbsolute(unquoted) || unquoted.includes('\\') || unquoted.includes('/')) {
    return isFile(unquoted) ? unquoted : undefined
  }

  const shimName = commandName(command) as PackageManagerShim
  const wrappers = SHIMS[shimName]?.wrappers
  if (!wrappers) return undefined

  for (const directory of pathDirectories(envPath)) {
    for (const wrapper of wrappers) {
      const candidate = path.join(directory, wrapper)
      if (isFile(candidate)) return candidate
    }
  }
  return undefined
}

function findNodeForShim(shimPath: string, envPath: string): string | undefined {
  const localNode = path.join(path.dirname(shimPath), 'node.exe')
  if (isFile(localNode)) return localNode

  for (const directory of pathDirectories(envPath)) {
    const candidate = path.join(directory, 'node.exe')
    if (isFile(candidate)) return candidate
  }
  return undefined
}

/**
 * Resolve Windows package-manager batch shims without invoking cmd.exe.
 *
 * npm.cmd, npx.cmd and corepack.cmd ultimately launch a JavaScript entrypoint
 * with Node. Resolving that entrypoint keeps argument boundaries intact inside
 * the AppContainer and avoids the command-string escaping risks of a shell.
 */
export function resolveWindowsPackageManagerCommand(
  command: string,
  args: string[],
  envPath = process.env.PATH ?? '',
): ResolvedWindowsCommand {
  const shim = commandName(command) as PackageManagerShim
  const definition = SHIMS[shim]
  if (!definition) return { command, args }

  const wrapper = findWrapper(command, envPath)
  if (!wrapper) return { command, args }

  const node = findNodeForShim(wrapper, envPath)
  const cli = firstFile([
    path.join(path.dirname(wrapper), ...definition.cli),
    path.join(path.dirname(node ?? wrapper), ...definition.cli),
  ])
  if (!node || !cli) return { command, args }

  return {
    command: node,
    args: ['-e', LOAD_PACKAGE_MANAGER_CLI, '--', ...args],
    env: { [PACKAGE_MANAGER_CLI_ENV]: cli },
    shim,
  }
}

/**
 * Resolve `git` to the bundled JavaScript runtime before AppContainer launch.
 *
 * Git for Windows currently fails on MSYS `/dev/null` inside AppContainer.
 * Falling back to the host command would silently remove the workspace
 * boundary, so a missing runtime is returned as a fail-closed diagnostic.
 */
export function resolveWindowsAppContainerCommand(
  command: string,
  args: string[],
  options: {
    envPath?: string
    gitRuntimePath?: string
    appContainer?: boolean
    electronRuntime?: boolean
  } = {},
): ResolvedWindowsCommand {
  if (options.appContainer === false || commandName(command) !== 'git') {
    return resolveWindowsPackageManagerCommand(command, args, options.envPath)
  }

  const runtime = firstFile(gitRuntimeCandidates(options.gitRuntimePath))
  if (!runtime) {
    return {
      command,
      args,
      shim: 'git',
      unavailableReason:
        'bundled Git runtime is missing; run `npm run build:git-runtime` and do not fall back to host Git in AppContainer',
    }
  }
  const isElectron = options.electronRuntime
    ?? Boolean((process.versions as NodeJS.ProcessVersions & { electron?: string }).electron)

  return {
    command: process.execPath,
    args: [
      ...(isElectron ? ['--no-stdio-init'] : []),
      '-e',
      LOAD_GIT_RUNTIME,
      '--',
      ...args,
    ],
    shim: 'git',
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      [WINDOWS_GIT_RUNTIME_ENV]: runtime,
    },
    readOnlyGrantPaths: [path.dirname(runtime)],
  }
}
