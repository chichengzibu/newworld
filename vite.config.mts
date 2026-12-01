import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import electron from 'vite-plugin-electron';
import renderer from 'vite-plugin-electron-renderer';
import Components from 'unplugin-vue-components/vite';
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers';
import { precompileI18nPlugin, vueI18nRuntimeAlias } from './build/precompile-i18n';
import { readAppVersion } from './build/app-version';
import { resolve } from 'path';
import { copyFileSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';

/**
 * 应用版本号（构建期读取，注入到 __APP_VERSION__）
 *
 * 不用 process.env.npm_package_version —— 它只在 `npm run` 下存在，
 * 而本项目实际入口是 `node scripts/build.mjs`（CI/ohos/手工都这么跑），
 * 那里拿不到，会导致 __APP_VERSION__ 变成 "dev"。详见 build/app-version.ts。
 */
const APP_VERSION = readAppVersion();

/**
 * M1: MCP filesystem server 复制插件
 * 作用: 把 electron/mcp/bin/*.mjs 复制到 dist-electron/mcp/bin/
 * 触发: build 完 electron main 之后 (closeBundle hook)
 * 不复制: 已经被 vite 处理过的 .ts (本插件只复制 .mjs/.js, 不动 .ts)
 */
function copyMcpBinPlugin() {
  return {
    name: 'newworld-copy-mcp-bin',
    apply: 'build' as const,
    closeBundle() {
      const srcDir = resolve(__dirname, 'electron/mcp/bin');
      const outDir = resolve(__dirname, 'dist-electron/mcp/bin');
      if (!existsSync(srcDir)) return;
      try {
        mkdirSync(outDir, { recursive: true });
      } catch {
        // ignore
        return;
      }
      for (const f of readdirSync(srcDir)) {
        const src = resolve(srcDir, f);
        const st = statSync(src);
        if (!st.isFile()) continue;
        const dst = resolve(outDir, f);
        try {
          copyFileSync(src, dst);
           
          console.log(`[copyMcpBin] ${src} → ${dst}`);
        } catch (e) {
           
          console.warn(`[copyMcpBin] failed: ${(e as Error).message}`);
        }
      }
    },
  };
}

export default defineConfig({
  // 鸿蒙 PC 适配:相对 base 避免 HAP 包内资源根路径错乱导致白屏。
  // 对 win/mac/linux 同样安全(资源按相对路径加载)。
  base: './',
  // 注入构建信息,供 DevPanel / 关于页展示 (大厂可观测性: 构建产物可追溯)
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __BUILD_TIME__: JSON.stringify(new Date().toLocaleString('zh-CN')),
    // 【CSP 加固】vue-i18n JIT 特性标志: runtime bundle 由此门控
    // registerMessageCompiler(compile) —— 不注入则 messageCompiler 为 null,
    // AST 消息不被解释, t() 返回原始 AST 对象 → UNEXPECTED_RETURN_TYPE
    __INTLIFY_JIT_COMPILATION__: JSON.stringify(true),
  },
  // E2E-Bugfix: 让浏览器 fetch /ollama/* 代理到 localhost:11434, 绕过 CORS
  server: {
    proxy: {
      '/ollama': {
        target: 'http://localhost:11434',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ollama/, ''),
      },
    },
  },
  plugins: [
    vue(),
    precompileI18nPlugin(),
    copyMcpBinPlugin(),
    // P1-6: Element Plus 组件按需自动导入 — 替代全量 app.use(ElementPlus)
    // 期望效果: vendor-element-plus chunk 915KB → < 300KB
    // P1-6: Element Plus 组件按需自动导入 — 替代全量 app.use(ElementPlus)
    // 期望效果: vendor-element-plus chunk 按需,首屏不拉全库
    // 注意: 不能把 .vue 放进 exclude(无论是 /\.vue$/ 还是 /\.vue\?vue/),
    // 否则 unplugin 的 transform 跳过 .vue 文件, ElementPlusResolver 不注入 import。
    // 只排除样式/非模板资源即可。
    // 回归防护: scripts/build-report.mjs 会扫描产物残留的裸 el-* 组件名字符串,
    // 一旦 ElementPlusResolver 失效(误改 exclude / 误删 resolvers)即中断构建。
    Components({
      resolvers: [
        ElementPlusResolver({
          importStyle: 'css',
        }),
      ],
      dirs: ['src/components', 'src/views'],
      extensions: ['vue'],
      exclude: [/\.(scss|sass|less|css)$/],
      dts: false,
    }),
    electron([
      {
        entry: 'electron/main.ts',
        vite: {
          // 主进程也需要版本号常量：PermissionConfig 在 dev 下 app.getVersion()
          // 返回的是 Electron 版本（30.5.1）而非应用版本，要回退到 package.json。
          // 原先用 require('../../package.json')，打包后那个相对路径不存在了。
          // 用 define 在构建时把版本号写死进 bundle，比运行时读文件可靠。
          define: {
            __APP_VERSION__: JSON.stringify(APP_VERSION),
          },
          build: {
            outDir: 'dist-electron',
            rollupOptions: {
              external: ['electron', 'electron-log'],
              output: {
                preserveModules: false
              }
            },
            ssr: true
          },
          css: {
            preprocessorOptions: {
              scss: {
                api: 'modern-compiler',
                silenceDeprecations: ['legacy-js-api']
              }
            }
          }
        },
      },
      {
        entry: 'electron/preload.ts',
        onstart(options) {
          options.reload();
        },
        vite: {
          build: {
            outDir: 'dist-electron'
          },
          css: {
            preprocessorOptions: {
              scss: {
                api: 'modern-compiler',
                silenceDeprecations: ['legacy-js-api']
              }
            }
          }
        }
      }
    ]),
    renderer()
  ],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
      // 【CSP 加固】runtime-only bundle: 不注册 compileToFunction(new Function),
      // 配合预编译 AST 消息走 JIT 解释路径 —— full bundle 对 AST 消息会抛
      // NOT_SUPPORT_NON_STRING_MESSAGE 且被 onError 吞掉, 界面文案全坏
      ...vueI18nRuntimeAlias,
    }
  },
  optimizeDeps: {
    include: ['vue', 'vue-router', '@element-plus/icons-vue', 'pinia'],
    // element-plus 移除: 用 unplugin-vue-components 自动按需导入
    exclude: []
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // 提速: 跳过 gzip/brotli 压缩体积计算(仅影响日志,不影响产物)
    reportCompressedSize: false,
    // 现代语法目标,esbuild 产出更小更快
    target: 'es2020',
    chunkSizeWarningLimit: 1500,
    cssCodeSplit: true,
    rollupOptions: {
      output: {
        // 性能优化 (v4.5): 显式分块,让首屏只加载必要代码
        // - vendor-framework: vue/pinia/vue-router (小,优先加载)
        // - vendor-element-plus: element-plus 按需后的组件 (独立 chunk,可并行)
        // - 其余 node_modules (marked/highlight.js 等) 自然合并
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('element-plus') || id.includes('@element-plus')) {
              return 'vendor-element-plus';
            }
            if (id.includes('vue') || id.includes('pinia') || id.includes('@vue') || id.includes('vue-router')) {
              return 'vendor-framework';
            }
            return 'vendor';
          }
          return undefined;
        },
        assetFileNames: (info) => {
          const ext = info.name?.split('.').pop();
          if (ext && ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(ext)) {
            return 'assets/images/[name]-[hash][extname]';
          }
          return 'assets/[name]-[hash][extname]';
        }
      }
    }
  },
  css: {
    preprocessorOptions: {
      scss: {
        api: 'modern-compiler',
        silenceDeprecations: ['legacy-js-api']
      }
    }
  }
});