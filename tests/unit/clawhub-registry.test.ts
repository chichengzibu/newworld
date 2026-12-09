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
})
