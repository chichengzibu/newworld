/**
 * New World - Windows AppContainer node 入口 shim
 *
 * AppContainer 内的 node 解析模块入口时会 realpath 到驱动器根目录
 * (`lstat 'C:\'` / `'D:\'` 返回 EPERM)，导致任何 `node <script.js>` 形式的
 * 自定义 stdio MCP server 在隔离下崩溃。产品内 npm/git shim 早已用同一模式
 * 解决：在子进程里预补丁 `fs.realpathSync`，遇到驱动器根 EPERM/EACCES 时
 * 回退 `path.resolve`（跳过 realpath，不放宽任何文件访问授权）。
 *
 * 本模块只负责判定“command 是 node 运行时且 args[0] 是存在的 JS 入口文件”，
 * 并生成 `-e <bootstrap> <entry> ...rest` 的等价 argv 布局：
 * 子进程内 `process.argv` 与 `node <entry> ...rest` 完全一致，
 * 入口经动态 `import(fileURL)` 加载，CJS/ESM 均覆盖。
 *
 * 不满足条件时返回 null，调用方保持原样启动（失败关闭语义不变）。
 */
import fs from 'node:fs'
import path from 'node:path'

const NODE_COMMAND_NAMES = new Set(['node', 'node.exe'])
const ENTRY_EXTENSIONS = new Set(['.js', '.mjs', '.cjs'])

// 与 WindowsCommandResolver 的 LOAD_PACKAGE_MANAGER_CLI 相同的驱动器根识别：
// 仅当 realpathSync 报错的 path 恰是 `X:\` / `X:/` 时才回退，其它错误原样抛出。
export const NODE_ENTRY_BOOTSTRAP = [
  "const fs=require('node:fs');",
  "const path=require('node:path');",
  'const realpathSync=fs.realpathSync;',
  'const resolveRoot=(value)=>{',
  'const text=typeof value===\'string\'?value:String(value);',
  "return text.length===3&&text[1]===':'&&(text[2]==='\\\\'||text[2]==='/')",
  "?text[0].toUpperCase()+':\\\\':undefined};",
  'fs.realpathSync=function(value,...args){',
  'try{return realpathSync.call(this,value,...args)}',
  'catch(error){',
  'const root=resolveRoot(error&&error.path);',
  "if(error&&(error.code==='EPERM'||error.code==='EACCES')&&root){",
  "return path.resolve(typeof value==='string'?value:String(value))",
  '}throw error}};',
  // fs/promises 与异步回调形式同样受回退保护：官方 server-filesystem 等第三方
  // server 在请求路径校验时使用 fs.promises.realpath，AppContainer 下遍历到
  // 驱动器根会 EPERM，且 libuv 可能把 error.path 记为输入路径而非驱动器根。
  // 回退纪律不变：仅当 EPERM/EACCES 且 error.path 恰是驱动器根，或输入路径的
  // 驱动器根本身无法 realpath 时才回退 path.resolve，不放宽任何文件访问授权。
  'const driveRootOf=(value)=>{',
  'if(typeof value!==\'string\'||value.length<2||value[1]!==\':\')return undefined;',
  'const letter=value[0];',
  'if(!((letter>=\'A\'&&letter<=\'Z\')||(letter>=\'a\'&&letter<=\'z\')))return undefined;',
  'return letter.toUpperCase()+\':\\\\\';};',
  'const driveRootRealpathBlocked=(root)=>{',
  'try{realpathSync.call(fs,root);return false}',
  'catch(rootError){return !!(rootError&&(rootError.code===\'EPERM\'||rootError.code===\'EACCES\'))}',
  '};',
  'const realpathEligible=(error,value)=>{',
  'if(!error||(error.code!==\'EPERM\'&&error.code!==\'EACCES\'))return false;',
  'if(resolveRoot(error.path))return true;',
  'const root=driveRootOf(value);',
  'if(!root)return false;',
  'return driveRootRealpathBlocked(root)',
  '};',
  'const promisesRealpath=fs.promises&&fs.promises.realpath;',
  'if(typeof promisesRealpath===\'function\'){',
  'fs.promises.realpath=function(value,...args){',
  'return promisesRealpath.call(fs.promises,value,...args).catch((error)=>{',
  'if(realpathEligible(error,value)&&typeof value===\'string\')return path.resolve(value);',
  'throw error})',
  '}};',
  'const rawRealpath=fs.realpath;',
  'fs.realpath=function(value,...args){',
  'const cb=typeof args[args.length-1]===\'function\'?args[args.length-1]:null;',
  'if(!cb||typeof value!==\'string\')return rawRealpath.call(fs,value,...args);',
  'return rawRealpath.call(fs,value,...args.slice(0,-1),(error,res)=>{',
  'if(realpathEligible(error,value)){',
  'try{cb(null,path.resolve(value))}catch(fallbackError){cb(fallbackError)}',
  'return',
  '}',
  'cb(error,res)',
  '})',
  '};',
  'const entry=process.argv[1];',
  "if(!entry){console.error('[newworld-node-entry] missing entry');process.exit(1)}",
  "import(new (require('node:url').pathToFileURL)(entry)).catch((e)=>{",
  "console.error(e);process.exit(1)});",
].join('')

export function isNodeRuntimeCommand(command: string): boolean {
  if (!command) return false
  const base = path.basename(command).toLowerCase()
  if (NODE_COMMAND_NAMES.has(base)) return true
  // 应用自身 Electron 运行时以 ELECTRON_RUN_AS_NODE 充当 node。
  if (process.versions.electron) {
    try {
      return path.resolve(command).toLowerCase() === path.resolve(process.execPath).toLowerCase()
    } catch {
      return false
    }
  }
  return false
}

/**
 * win32 + node 运行时 + args[0] 是存在的 .js/.mjs/.cjs 文件时，
 * 返回带 realpath 补丁 bootstrap 的等价 args；否则返回 null（保持原启动方式）。
 */
export function buildWindowsNodeEntryArgs(command: string, args: string[]): string[] | null {
  if (process.platform !== 'win32') return null
  if (!isNodeRuntimeCommand(command)) return null
  const entry = args[0]
  if (!entry) return null
  if (!ENTRY_EXTENSIONS.has(path.extname(entry).toLowerCase())) return null
  let resolved: string
  try {
    resolved = path.resolve(entry)
  } catch {
    return null
  }
  try {
    if (!fs.statSync(resolved).isFile()) return null
  } catch {
    return null
  }
  return ['-e', NODE_ENTRY_BOOTSTRAP, resolved, ...args.slice(1)]
}