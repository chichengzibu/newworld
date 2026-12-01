/**
 * 主进程构建期常量声明（vite define 注入）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个文件】
 * 渲染端在 src/types/vite-defines.d.ts 里声明了 __APP_VERSION__，
 * 但那份声明只落在 src/ 的 tsconfig scope 里，主进程（tsconfig.node.json）
 * 看不到，直接用会报 TS2304。
 *
 * 【值从哪来】
 * vite.config.mts 里 electron([{ entry: 'electron/main.ts', vite: { define } }])
 * 把 process.env.npm_package_version 写进来。构建时替换成字符串字面量，
 * 运行时零 IO —— 也不会像 require('../../package.json') 那样在打包后失效。
 *
 * 【为什么不用静态 import json】
 * import pkg from '../../package.json' 会把 JSON 内容打进 bundle，
 * 那是"构建那一刻"的版本号。而 define 是同一时刻注入的字符串，
 * 两者本质一样；但 define 不依赖 resolveJsonModule，也不会让打包器
 * 把 package.json 当成模块依赖图的一部分。这里选 define 是因为
 * 渲染端已经用它了，保持两边一致。
 */
declare const __APP_VERSION__: string
declare const __BUILD_TIME__: string
