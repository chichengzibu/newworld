/**
 * Vitest 入口对齐垫片
 * ═══════════════════════════════════════════════════════════════
 * 问题：本机环境下 `import { describe } from 'vitest'` 与 runner 注入的
 * globalThis.describe 来自两个不同的 @vitest/runner 实例 —— import 的那份
 * getCurrentSuite() 返回 undefined，注册测试时报 "No test suite found" /
 * "Cannot read properties of undefined (reading 'on')"。裸 smoke 用例同样复现，
 * 与业务代码无关；升级 vitest 1.6→3.2、vite 5/6、清 NODE_OPTIONS 均无效。
 *
 * 修法：vitest.config.ts 的 resolve.alias 把裸模块 'vitest' 指向本文件；
 * 本文件直接 re-export runner 注入到 globalThis 的 API（需 globals:true）。
 * 测试源码仍保持标准 `import { describe, it, expect, vi } from 'vitest'` 写法，
 * 180 个测试文件零改动；vi.mock / vi.hoisted 的 hoisting 由 vitest 插件在
 * 源码转换阶段识别，已验证不受影响。
 */
const g = globalThis as unknown as Record<string, unknown>

export const describe = g.describe
export const it = g.it
export const test = g.test
export const suite = g.suite
export const expect = g.expect
export const vi = g.vi
export const beforeEach = g.beforeEach
export const afterEach = g.afterEach
export const beforeAll = g.beforeAll
export const afterAll = g.afterAll
