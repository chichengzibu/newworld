/**
 * CommandConfirmDialog · v4.7 越界警告可见性守卫
 * ═══════════════════════════════════════════════════════════════
 * 【修复的缺陷】主进程会把 workspaceWarning / networkWarning 随确认请求
 * 发给渲染层，但弹窗此前只显示 command 与 cwd —— 等于用户被要求确认，
 * 却看不到"这条命令要动工作区外的文件"这个关键风险。
 *
 * 【为什么用源码级断言】el-dialog 的内容依赖 teleport + 真实挂载点，
 * jsdom 环境下不直接渲染进 wrapper.html()，用 w.text() 断言会假绿。
 * 这里改为验证：模板里确实存在绑定这两个字段的告警块（el-alert），
 * 且类型定义接收它们 —— 配合 command-decide 测试里"警告真的进了
 * 确认请求"的断言，锁住"字段一路走到界面"这条链。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const src = readFileSync(
  resolve(__dirname, '../../../src/components/common/CommandConfirmDialog.vue'),
  'utf8',
)

describe('CommandConfirmDialog · 越界警告上线', () => {
  it('模板里有 workspaceWarning 的告警块', () => {
    expect(src).toMatch(/current\?\.workspaceWarning/)
  })

  it('模板里有 networkWarning 的告警块', () => {
    expect(src).toMatch(/current\?\.networkWarning/)
  })

  it('两个告警都用 el-alert 显著展示（不是 console 或静默）', () => {
    // el-alert 是 v-if 的宿主元素：<el-alert v-if="current?.xxxWarning" ... />
    const hasWsAlert = /<el-alert\s+v-if="current\?\.workspaceWarning"/.test(src)
    const hasNetAlert = /<el-alert\s+v-if="current\?\.networkWarning"/.test(src)
    expect(hasWsAlert).toBe(true)
    expect(hasNetAlert).toBe(true)
  })

  it('任意执行风险也有独立告警块', () => {
    expect(src).toMatch(/current\?\.executionWarning/)
    expect(src).toMatch(/<el-alert\s+v-if="current\?\.executionWarning"/)
  })

  it('ConfirmRequest 类型接收这两个字段（否则 TS 会拦住赋值）', () => {
    expect(src).toMatch(/workspaceWarning\?:\s*string/)
    expect(src).toMatch(/networkWarning\?:\s*string/)
    expect(src).toMatch(/executionWarning\?:\s*string/)
  })

  it('工作区越界用 error 级提示（比普通警告更醒目）', () => {
    expect(src).toMatch(/workspaceWarning[\s\S]{0,400}?type="error"/)
  })
})
