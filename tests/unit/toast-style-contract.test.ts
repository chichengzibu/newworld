/**
 * inc-423: Toast 样式契约静态钉扎
 *
 * 中性浮面(elevated + border + shadow-lg)与分类型图标语义色是 inc-422 定下的
 * 契约资产; 这里用单测钉规则存在性与语义变量引用, 防止后续样式重构
 * (含特异性博弈回潮)把 toast 改回饱和整面染色。契约断言而非截图断言:
 * 截图随主题/动效易碎, CSS 规则才是契约本体。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const scss = readFileSync(resolve(process.cwd(), 'src/styles/global.scss'), 'utf-8')

describe('toast 样式契约 (inc-422 定钉 / inc-423 断言)', () => {
  it('浮面: elevated 底色 + border + shadow-lg', () => {
    expect(scss).toMatch(/\.el-message\.el-message \{[^}]*--el-message-bg-color: var\(--bg-elevated\)/)
    expect(scss).toMatch(/\.el-message\.el-message \{[^}]*--el-message-border-color: var\(--border-base\)/)
    expect(scss).toMatch(/\.el-message\.el-message \{[^}]*box-shadow: var\(--shadow-lg\)/)
  })

  it('正文色走 fg-secondary 而非类型色', () => {
    expect(scss).toMatch(/\.el-message\.el-message \.el-message__content \{\s*color: var\(--fg-secondary\);/)
  })

  it('四类型图标色各钉语义变量', () => {
    expect(scss).toMatch(/\.el-message\.el-message--success \.el-message__icon \{\s*color: var\(--el-color-success\);/)
    expect(scss).toMatch(/\.el-message\.el-message--error \.el-message__icon \{\s*color: var\(--el-color-danger\);/)
    expect(scss).toMatch(/\.el-message\.el-message--warning \.el-message__icon \{\s*color: var\(--el-color-warning\);/)
    expect(scss).toMatch(/\.el-message\.el-message--info \.el-message__icon \{\s*color: var\(--el-color-info\);/)
  })
})
