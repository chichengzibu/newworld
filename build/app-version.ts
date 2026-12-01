/**
 * 构建期版本号读取（三份 vite/vitest 配置共用）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么不用 process.env.npm_package_version】
 * 那个变量只有经 `npm run <script>` 启动时才由 npm 注入。
 *
 * 本项目的实际链路是：
 *   npm run build → node scripts/build.mjs → spawn('vite', ['build'])
 * 环境变量虽然会继承，但**直接从 shell 跑 `node scripts/build.mjs`
 * （CI、ohos 打包、手工构建都这么干）时它根本不存在**。
 *
 * 实测后果：__APP_VERSION__ 被替换成 "dev"，而 PermissionConfig 在
 * dev 模式下恰恰要靠它拿应用版本做 config 迁移判断 —— 版本号错会让
 * "老配置升级时是否自动切 safe" 判断走偏。这不是理论问题，是构建出来的
 * dist-electron/main.js 里肉眼可见的 "dev"。
 *
 * 所以直接读 package.json。构建期读文件是正常操作，不依赖任何环境。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function readAppVersion(projectRoot: string = process.cwd()): string {
  try {
    const pkg = JSON.parse(readFileSync(resolve(projectRoot, 'package.json'), 'utf-8'));
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : 'dev';
  } catch {
    return 'dev';
  }
}
