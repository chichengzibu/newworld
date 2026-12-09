import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  ClawHubRegistry,
  normalizeRegistryBaseUrl,
  normalizeRegistryIndex,
} from '../../electron/skill/ClawHubRegistry'
import { getHost } from '../../electron/platform/runtime'

const SIGNATURE = 'a'.repeat(128)

function rawIndex(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    registry: 'team-registry',
    version: 1,
    updatedAt: 1_800_000_000_000,
    skills: [{
      id: 'pdf-tools',
      name: 'PDF Tools',
      description: 'Process PDF files',
      version: '1.2.0',
      author: 'team',
      category: 'document',
      tags: ['pdf'],
      zipUrl: 'pdf-tools-1.2.0.zip',
      signature: SIGNATURE,
      ...overrides,
    }],
  }
}

describe('私有技能仓库 registry 边界', () => {
  beforeEach(() => {
    delete process.env.NW_CLAWHUB_REGISTRY
    delete process.env.NW_CLAWHUB_PUBKEY
  })

  it('未配置仓库时返回结构化失败，而不是成功空列表', async () => {
    const result = await ClawHubRegistry.getInstance().listResult()
    expect(result.success).toBe(false)
    expect(result.code).toBe('registry_not_configured')
    expect(result.items).toEqual([])
    expect(result.error).toContain('未配置')
  })

  it('registry 基址只接受无凭据 HTTPS URL', () => {
    expect(normalizeRegistryBaseUrl('https://skills.example.com/team///'))
      .toBe('https://skills.example.com/team')
    expect(normalizeRegistryBaseUrl('http://skills.example.com/team')).toBeNull()
    expect(normalizeRegistryBaseUrl('https://user:pass@skills.example.com/team')).toBeNull()
    expect(normalizeRegistryBaseUrl('file:///tmp/registry')).toBeNull()
  })

  it('打包态没有显式公钥时不会回退到开发密钥', () => {
    const host = getHost()
    const spy = vi.spyOn(host, 'isPackaged').mockReturnValue(true)
    const registry = ClawHubRegistry.getInstance() as any
    expect(registry.resolvePublicKey()).toBeNull()
    spy.mockRestore()
  })

  it('相对 zipUrl 按 index.json 解析为 HTTPS 绝对地址', () => {
    const result = normalizeRegistryIndex(rawIndex(), 'https://skills.example.com/team')
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.index.skills[0].zipUrl)
      .toBe('https://skills.example.com/team/pdf-tools-1.2.0.zip')
  })

  it('拒绝重复 id、坏签名和非 HTTPS 下载地址', () => {
    const duplicate = rawIndex()
    ;(duplicate.skills as unknown[]).push({
      ...(duplicate.skills as any[])[0],
      zipUrl: 'other.zip',
    })
    expect(normalizeRegistryIndex(duplicate, 'https://skills.example.com')).toMatchObject({
      success: false,
      code: 'invalid_index',
    })

    expect(normalizeRegistryIndex(
      rawIndex({ signature: 'not-a-signature' }),
      'https://skills.example.com',
    )).toMatchObject({ success: false, code: 'invalid_index' })

    expect(normalizeRegistryIndex(
      rawIndex({ zipUrl: 'http://skills.example.com/insecure.zip' }),
      'https://skills.example.com',
    )).toMatchObject({ success: false, code: 'invalid_index' })
  })

  it('拒绝协议降级 URL 和缺少 skills 数组的索引', () => {
    expect(normalizeRegistryIndex(
      rawIndex(),
      'http://skills.example.com',
    )).toMatchObject({ success: false, code: 'invalid_index' })
    expect(normalizeRegistryIndex(
      { registry: 'bad', version: 1 },
      'https://skills.example.com',
    )).toMatchObject({ success: false, code: 'invalid_index' })
  })

  /**
   * 【inc-85】私有 registry 撤销 —— P0 生态质量门槛「任一上架技能具备
   * 来源、签名、权限预览、卸载和撤销」的最后一块。
   * 撤销是与索引同信任级的元数据信号(index.json 本身不签名), 客户端 fail-closed。
   */
  it('撤销条目透传 revoked 标志与原因; 畸形值按未撤销处理 (inc-85)', () => {
    const revoked = normalizeRegistryIndex(
      rawIndex({ revoked: true, revokedReason: '含高危内容', revokedAt: 1800000000000 }),
      'https://skills.example.com',
    )
    expect(revoked.success).toBe(true)
    if (!revoked.success) return
    expect(revoked.index.skills[0].revoked).toBe(true)
    expect(revoked.index.skills[0].revokedReason).toBe('含高危内容')
    expect(revoked.index.skills[0].revokedAt).toBe(1800000000000)

    // 畸形撤销值不拒整份索引, 按未撤销处理
    const weird = normalizeRegistryIndex(rawIndex({ revoked: 'yes' }), 'https://skills.example.com')
    expect(weird.success).toBe(true)
    if (!weird.success) return
    expect(weird.index.skills[0].revoked).toBeUndefined()

    // 未撤销条目不带 revoked 键, 索引形态保持干净
    const plain = normalizeRegistryIndex(rawIndex(), 'https://skills.example.com')
    expect(plain.success).toBe(true)
    if (!plain.success) return
    expect('revoked' in plain.index.skills[0]).toBe(false)
  })

  it('安装已撤销条目 → fail-closed 拒绝并说清原因, 且发生在下载之前 (inc-85)', async () => {
    process.env.NW_CLAWHUB_REGISTRY = 'https://skills.example.com/team'
    const registry = ClawHubRegistry.getInstance() as any
    const raw = JSON.stringify(rawIndex({ revoked: true, revokedReason: '作者误发布' }))
    let zipRequested = false
    const spy = vi.spyOn(registry, 'httpGet').mockImplementation(async (url: string) => {
      if (String(url).endsWith('index.json')) return raw
      zipRequested = true
      return Buffer.from('should-not-get-here')
    })
    const r = await registry.install('pdf-tools')
    expect(r.success).toBe(false)
    expect(r.error).toContain('撤销')
    expect(r.error).toContain('作者误发布')
    // fail-closed 的关键: 拒绝发生在下载 zip 之前
    expect(zipRequested).toBe(false)
    spy.mockRestore()
  })

  it('安装未撤销条目仍走验签路径 —— 撤销检查不误伤正常流程 (inc-85)', async () => {
    process.env.NW_CLAWHUB_REGISTRY = 'https://skills.example.com/team'
    const registry = ClawHubRegistry.getInstance() as any
    const spy = vi.spyOn(registry, 'httpGet').mockImplementation(async (url: string) => {
      return String(url).endsWith('index.json')
        ? JSON.stringify(rawIndex())
        : Buffer.from('fake-zip-bytes')
    })
    const r = await registry.install('pdf-tools')
    // 假签名必然验签失败 —— 说明流程走到了验签而不是被撤销检查提前拦下
    expect(r.success).toBe(false)
    expect(r.error).toContain('签名校验失败')
    spy.mockRestore()
  })
})
