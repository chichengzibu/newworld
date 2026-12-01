import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import Components from 'unplugin-vue-components/vite';
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers';
import { precompileI18nPlugin, vueI18nRuntimeAlias } from './build/precompile-i18n';
import { readAppVersion } from './build/app-version';
import { resolve } from 'path';

/**
 * 纯前端 e2e 专用 vite 配置(不带 vite-plugin-electron)
 *
 * vitest.e2e.config.ts 的 webServer.command 引用本文件。
 * 复用 vite.config.mts 的前端关键项(alias @ / Element Plus 按需),
 * 但去掉 electron([...]) 与 renderer() 插件 —— 只把 src/ Vue3 应用
 * 跑在纯浏览器端,供 routes-render 这类 web 渲染 e2e 使用。
 *
 * 启动: `npx vite --config vite.config.e2e.mts`(自动选空闲端口,非 5173;
 *       5173 被 vite-plugin-electron 的 dev 默认占用)。
 */
export default defineConfig({
  base: './',
  // 与 vite.config.mts 一致:应用代码引用了这两个全局注入符号,缺失会崩挂载
  define: {
    // 与 vite.config.mts 同一份读取逻辑：不走 npm_package_version
    // （e2e 跑真实 bundle，版本号取错会让 PermissionConfig 的 config 迁移判断走偏）
    __APP_VERSION__: JSON.stringify(readAppVersion()),
    __BUILD_TIME__: JSON.stringify(new Date().toLocaleString('zh-CN')),
    // 【CSP 加固】与 vite.config.mts 一致: 启用 vue-i18n JIT(AST 消息解释)
    __INTLIFY_JIT_COMPILATION__: JSON.stringify(true),
  },
  server: {
    proxy: {
      '/ollama': {
        target: 'http://localhost:11434',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/ollama/, ''),
      },
    },
  },
  plugins: [
    vue(),
    precompileI18nPlugin(),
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
  ],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
      // 【CSP 加固】与 vite.config.mts 一致: AST 消息 + runtime bundle 走 JIT,
      // 避免 full bundle 收到 AST 抛错被吞、文案全坏
      ...vueI18nRuntimeAlias,
    },
  },
  css: {
    preprocessorOptions: {
      scss: {
        api: 'modern-compiler',
      },
    },
  },
});
