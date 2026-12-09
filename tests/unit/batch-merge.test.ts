/**
 * 批量套版(mail-merge)纯函数内核测试:batchMerge。
 * 盯的是替换语义口径:占位符提取(顺序/去重/空白容忍/中文 key)、
 * 缺 key 与 null 判失败并报缺失清单、空字符串视为「有值」、
 * 数字/布尔按 String 转换、无占位符内容原样通过。
 */
import { describe, expect, it } from 'vitest'
import {
  extractPlaceholders,
  renderFilename,
  resolveItemContent,
} from '../../electron/agent/artifacts/batchMerge'

describe('extractPlaceholders', () => {
  it('按出现顺序提取并去重', () => {
    expect(extractPlaceholders('{{姓名}}的{{部门}},再次:{{姓名}}')).toEqual(['姓名', '部门'])
  })

  it('容忍占位符内空白,支持中文 key / 点 / 短横线', () => {
    expect(extractPlaceholders('{{ 姓名 }}{{部门.小组}}{{a-b}}')).toEqual(['姓名', '部门.小组', 'a-b'])
  })

  it('无占位符返回空数组', () => {
    expect(extractPlaceholders('普通内容,没有占位符')).toEqual([])
  })
})

describe('resolveItemContent', () => {
  it('全部字段齐 → 替换成功', () => {
    const r = resolveItemContent('姓名:{{姓名}},金额:{{金额}}', { 姓名: '张三', 金额: 100 })
    expect(r).toEqual({ ok: true, value: '姓名:张三,金额:100' })
  })

  it('缺 key → 失败并报缺失清单', () => {
    const r = resolveItemContent('{{姓名}}-{{部门}}', { 姓名: '张三' })
    expect(r).toEqual({ ok: false, missing: ['部门'] })
  })

  it('值为 null / undefined → 视为缺失', () => {
    const r = resolveItemContent('{{a}}/{{b}}/{{c}}', { a: null, b: undefined, c: 'ok' })
    expect(r).toEqual({ ok: false, missing: ['a', 'b'] })
  })

  it('空字符串是「有值」,替换为空', () => {
    const r = resolveItemContent('[{{备注}}]', { 备注: '' })
    expect(r).toEqual({ ok: true, value: '[]' })
  })

  it('数字 / 布尔按 String 转换', () => {
    const r = resolveItemContent('{{n}}-{{b}}', { n: 42, b: true })
    expect(r).toEqual({ ok: true, value: '42-true' })
  })

  it('无占位符内容原样通过', () => {
    const r = resolveItemContent('固定文本', { 任意: 'x' })
    expect(r).toEqual({ ok: true, value: '固定文本' })
  })
})

describe('renderFilename', () => {
  it('文件名模板替换 + 字面量保留', () => {
    const r = renderFilename('工资条-{{姓名}}-{{月份}}', { 姓名: '张三', 月份: 12 })
    expect(r).toEqual({ ok: true, value: '工资条-张三-12' })
  })

  it('缺 key → 失败并报缺失', () => {
    const r = renderFilename('{{姓名}}的工资条', {})
    expect(r).toEqual({ ok: false, missing: ['姓名'] })
  })
})
