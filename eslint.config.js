import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import vue from 'eslint-plugin-vue'
import vueTsEslintConfig from '@vue/eslint-config-typescript'
import globals from 'globals'

export default [
  // 1. 忽略规则
  {
    ignores: [
      'dist/**',
      'dist.bak-*/**',
      'dist-electron/**',
      // 【2026-11-24】打包产物与备份(含 release.bak-*/release-fresh-*, 里面是
      // 整个 Electron 发行包的几万个 JS, 曾经把 lint 顶到 3 万+ errors)
      'release*/**',
      'coverage*/**',
      // 构建备份目录(build.mjs moveAside / 环境备份脚本留下的, 内容是打包产物)
      'dist.bak-*/**',
      'dist-electron.bak-*/**',
      '.nw-env-backup-*/**',
      '.nw-lowercase-backup-*/**',
      '.nw-backup-*/**',
      '.nw-*-backup-*/**',
      // 通用 .nw-* 临时目录(.nw-design-fix-* / .nw-theme-* 等, 覆盖上述未列全的命名)
      '.nw-*/**',
      // ohos HAP 构建产物(third_party 内嵌 electron dist + entry/assets/app/dist)
      'ohos/**',
      // 随包 Git 运行时由 scripts/build-git-runtime.mjs 生成, 源码在 electron/sandbox/
      'resources/git-runtime.cjs',
      // 子进程探针 fixture(以 node 子进程方式运行, 不参与源码 lint)
      'tests/fixtures/**',
      // 临时产物(.tmp-*.png/.log/.mjs/.tmp-audit-shots 等)
      '.tmp-*/**',
      '.tmp-*',
      'e2e-screenshots/**',
      'node_modules/**',
      'sandbox/runtime/**',
      'sandbox/base/.cache/**',
      'tests/e2e-report/**',
      'tests/e2e/**/screenshots/**',
      // 配置文件与 bin/postinstall.mjs 已不再整体豁免 —— 见第 9 层(inc-80)
    ],
  },

  // 2. 基础 JS 推荐
  js.configs.recommended,

  // 3. TS 推荐(覆盖 electron/ + 部分 src/)
  ...tseslint.configs.recommended,
  {
    files: ['electron/**/*.ts', 'electron/**/*.d.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^(e|err|error|ex)$',
        varsIgnorePattern: '^_',
        ignoreRestSiblings: true,
        destructuredArrayIgnorePattern: '^_',
        reportUsedIgnorePattern: false,
      }],
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-var-requires': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/ban-ts-comment': 'off',
      '@typescript-eslint/no-unsafe-function-type': 'off',
      '@typescript-eslint/ban-types': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-undef': 'off',
    },
  },

  // 4. Vue 推荐(覆盖 src/ + *.vue)
  ...vue.configs['flat/recommended'],
  ...vueTsEslintConfig(),
  {
    files: ['src/**/*.{js,ts,vue}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^(e|err|error|ex)$',
        varsIgnorePattern: '^_',
        ignoreRestSiblings: true,
        destructuredArrayIgnorePattern: '^_',
        reportUsedIgnorePattern: false,
      }],
      '@typescript-eslint/ban-ts-comment': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-undef': 'off',
      'no-case-declarations': 'off',
      'vue/multi-word-component-names': 'off',
      'vue/no-v-html': 'off',
      'vue/no-unused-vars': 'warn',
      'vue/html-self-closing': 'off',
      'vue/max-attributes-per-line': 'off',
      'vue/singleline-html-element-content-newline': 'off',
      'vue/html-indent': 'off',
      'vue/html-closing-bracket-newline': 'off',
      'vue/attributes-order': 'off',
      'vue/first-attribute-linebreak': 'off',
      'vue/attribute-hyphenation': 'off',
    },
  },

  // 5. 全局兜底:给 types/ 和其他顶层 .ts 同样的宽松
  {
    files: ['**/*.ts', '**/*.d.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-var-requires': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^(e|err|error|ex)$',
        varsIgnorePattern: '^_',
        ignoreRestSiblings: true,
        destructuredArrayIgnorePattern: '^_',
        reportUsedIgnorePattern: false,
      }],
      '@typescript-eslint/ban-ts-comment': 'off',
      '@typescript-eslint/no-unsafe-function-type': 'off',
      '@typescript-eslint/ban-types': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-undef': 'off',
      'prefer-const': 'warn',
    },
  },

  // 6. 测试文件特殊宽松。必须放在全局兜底之后，否则 no-unused-vars
  // 会被后置配置重新启用；测试夹具常为表达场景保留未消费变量。
  {
    files: ['tests/**/*.{ts,js}'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      'no-empty': 'off',
      'no-empty-pattern': 'off',
      'no-undef': 'off',
    },
  },
  // 7. 插件沙箱 bootstrap:手写 CJS 子进程脚本(非构建产物),按 node 全局 lint。
  // 必须放在全局兜底之后,否则 require 规则会被后置配置重新启用;
  // require 是 CJS 子进程脚本的既定模块形态,不按 import 规则约束。
  {
    files: ['electron/plugin/sandbox/*.cjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-var-requires': 'off',
      'no-undef': 'off',
    },
  },

  // 8. 构建/发布脚本(inc-77):scripts/ 下的一手 ESM 脚本(非构建产物),按 node 全局 lint。
  //    no-unused-vars 与 electron/src 层同口径(_ 前缀豁免);空 catch 放行,
  //    与流式解析/子进程兜底的既有写法一致。
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^(e|err|error|ex)$',
        varsIgnorePattern: '^_',
        ignoreRestSiblings: true,
        destructuredArrayIgnorePattern: '^_',
      }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },

  // 9. 配置文件、安装钩子与 MCP 文件系统 shim(inc-80/inc-100):根构建/测试配置
  //    (*.config.*)、eslint.config.js 自身、bin/postinstall.mjs 与
  //    electron/mcp/bin/filesystem-server.mjs —— 全部是一手 ESM/node 脚本,按
  //    scripts 层(inc-77)同口径 node 全局 lint。bin 目录曾被按「vendored bundle」
  //    整体豁免,实际只含这一个一手 shim,inc-100 起纳入管辖并修复暴露出的真实问题。
  //    必须放在全部推荐层之后,否则 no-unused-vars / no-empty 的宽松口径会被
  //    后置配置重新收紧。
  {
    files: ['*.config.{js,cjs,mjs,ts,mts,cts}', '**/*.config.{js,cjs,mjs,ts,mts,cts}', 'bin/postinstall.mjs', 'electron/mcp/bin/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^(e|err|error|ex)$',
        varsIgnorePattern: '^_',
        ignoreRestSiblings: true,
        destructuredArrayIgnorePattern: '^_',
      }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },

  // 10. 仓库卫生(inc-74):尾随空白全仓禁止。no-trailing-spaces 的修复器
  // 会跳过 TemplateElement 内部空白,不会改动模板字符串内容;与冒烟的
  // git diff --check 门禁(只约束 diff)配合:lint 把整个仓库钉住。
  {
    rules: {
      'no-trailing-spaces': 'error',
    },
  },
]
