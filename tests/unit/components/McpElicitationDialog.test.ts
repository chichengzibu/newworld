import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const source = readFileSync(
  resolve(__dirname, '../../../src/components/common/McpElicitationDialog.vue'),
  'utf8',
)

describe('McpElicitationDialog', () => {
  it('只使用文本插值渲染 server 提供的消息和字段说明', () => {
    expect(source).not.toContain('v-html')
    expect(source).toContain('{{ current?.message }}')
    expect(source).toContain('{{ field.description }}')
  })

  it('提供接受、拒绝和取消三个明确动作', () => {
    expect(source).toContain("respond('accept')")
    expect(source).toContain("respond('decline')")
    expect(source).toContain("respond('cancel')")
  })

  it('支持原始类型、枚举和密码输入，不接受嵌套对象 UI', () => {
    expect(source).toContain("field.type === 'boolean'")
    expect(source).toContain("field.type === 'number' || field.type === 'integer'")
    expect(source).toContain('field.enum?.length')
    expect(source).toContain("field.format === 'password'")
    expect(source).not.toContain("field.type === 'object'")
  })

  it('回执后立即清空渲染端字段值', () => {
    expect(source).toContain("for (const key of Object.keys(values)) delete values[key]")
  })
})
