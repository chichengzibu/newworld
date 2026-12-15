import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CRITICAL_ICONS,
  parseCspMeta,
  parseDirectives,
  verifyBundledIcons,
  verifyCspPolicy,
} from '../../scripts/verify-csp-bundle.mjs'

// inc-404: CSP 门禁从 bash grep 全文匹配改为指令级语义断言。
// run 49443797561 根因回放: ① index.html 说明注释含 unsafe-eval 字面文本被 grep 误报;
// ② meta 有意保留 style-src 'unsafe-inline'(EP 动态样式)被 grep 恒误报。
// 本文件把两类误报与真实回退都钉住。

const CLEAN_META = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'\" />"

describe('parseCspMeta', () => {
  it('从仓库真实 index.html 解析出 CSP 策略', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8')
    const policy = parseCspMeta(html)
    expect(policy).toBeTruthy()
    expect(policy).toContain("script-src 'self'")
  })

  it('注释含 unsafe-eval 字面文本时只认 meta 指令(注释陷阱不误报)', () => {
    const html = `<!-- 移除 unsafe-eval 与 unsafe-inline 的说明注释 -->\n${CLEAN_META}`
    const policy = parseCspMeta(html)
    expect(policy).toBeTruthy()
    expect(verifyCspPolicy(policy)).toEqual([])
  })

  it('缺 CSP meta 返回 null', () => {
    expect(parseCspMeta('<html><head><title>x</title></head></html>')).toBeNull()
  })

  it('http-equiv 大小写与单引号风格不敏感', () => {
    const html = "<meta HTTP-EQUIV='content-security-policy' content=\"script-src 'self'\" />"
    expect(parseCspMeta(html)).toBe("script-src 'self'")
  })
})

describe('parseDirectives', () => {
  it('指令名小写归一并保留源列表', () => {
    const map = parseDirectives("Default-src 'self'; SCRIPT-SRC 'self' 'unsafe-eval'")
    expect(map.get('default-src')).toEqual(["'self'"])
    expect(map.get('script-src')).toEqual(["'self'", "'unsafe-eval'"])
  })
})

describe('verifyCspPolicy', () => {
  it('现行生产策略零错误(style-src unsafe-inline 为文档化例外)', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8')
    expect(verifyCspPolicy(parseCspMeta(html))).toEqual([])
  })

  it('script-src 混入 unsafe-eval 判回退', () => {
    const errors = verifyCspPolicy("script-src 'self' 'unsafe-eval'")
    expect(errors.some((e) => e.includes('unsafe-eval'))).toBe(true)
    expect(errors.some((e) => e.includes('基线漂移'))).toBe(true)
  })

  it('script-src 混入 unsafe-inline 判回退', () => {
    const errors = verifyCspPolicy("script-src 'self' 'unsafe-inline'")
    expect(errors.some((e) => e.includes('基线漂移'))).toBe(true)
  })

  it('script-src 放宽到额外源判基线漂移', () => {
    expect(verifyCspPolicy("script-src 'self' https:").some((e) => e.includes('基线漂移'))).toBe(true)
  })

  it('缺 script-src 指令判回退', () => {
    const errors = verifyCspPolicy("default-src 'self'; style-src 'self'")
    expect(errors.some((e) => e.includes('script-src'))).toBe(true)
  })

  it('非 script 指令(如 worker-src)含 unsafe-eval 同样拦截', () => {
    const errors = verifyCspPolicy("script-src 'self'; worker-src 'self' 'unsafe-eval'")
    expect(errors.some((e) => e.includes('worker-src'))).toBe(true)
  })

  it('策略缺失/为空判回退', () => {
    expect(verifyCspPolicy(null).length).toBe(1)
    expect(verifyCspPolicy('   ').length).toBe(1)
  })
})

describe('verifyBundledIcons', () => {
  let tempDir = ''

  const makeDist = (iconSource: string) => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-csp-icons-'))
    fs.mkdirSync(path.join(tempDir, 'assets'))
    fs.writeFileSync(path.join(tempDir, 'assets', 'index-abc123.js'), iconSource)
    return tempDir
  }

  it('5 个关键图标组件名齐全时通过', () => {
    const dir = makeDist(CRITICAL_ICONS.join(';') + ' export default 1')
    expect(verifyBundledIcons(dir)).toEqual([])
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('缺任意图标时报出具体图标名', () => {
    const dir = makeDist(CRITICAL_ICONS.filter((i) => i !== 'Cpu').join(';'))
    const errors = verifyBundledIcons(dir)
    expect(errors).toEqual([expect.stringContaining('Cpu')])
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('assets 目录缺失时报错', () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-csp-noassets-'))
    expect(verifyBundledIcons(tempDir).some((e) => e.includes('assets'))).toBe(true)
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it('无 index-*.js 入口 chunk 时报错', () => {
    const dir = makeDist('x')
    fs.rmSync(path.join(dir, 'assets', 'index-abc123.js'))
    fs.writeFileSync(path.join(dir, 'assets', 'chunk-def456.js'), CRITICAL_ICONS.join(';'))
    expect(verifyBundledIcons(dir).some((e) => e.includes('index-*.js'))).toBe(true)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('CRITICAL_ICONS 防残留守卫', () => {
  it('清单内每个图标都真实存在于源码图标注册中心(防 CI 门禁清单腐化)', () => {
    const registry = fs.readFileSync(path.resolve(process.cwd(), 'src/icons/runtimeIcons.ts'), 'utf8')
    for (const icon of CRITICAL_ICONS) {
      expect(registry, 'runtimeIcons.ts 缺少图标: ' + icon).toContain(icon)
    }
  })
})

describe('ci.yml 门禁接线', () => {
  it('workflow 引用 verify-csp-bundle.mjs 且不再含 grep 全文误报方案', () => {
    const yml = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/ci.yml'), 'utf8')
    expect(yml).toContain('node scripts/verify-csp-bundle.mjs')
    expect(yml).not.toContain('grep -q "unsafe-eval" dist/index.html')
    expect(yml).not.toContain('grep -q "unsafe-inline" dist/index.html')
  })
})
