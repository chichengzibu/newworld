/**
 * SkillSigner 密钥生命周期与签名文件保护对抗矩阵 (inc-154)
 * ============ 目标 ============
 * 钉住表面 6(技能面)本地签名信任链的对抗不变量, 补既有覆盖缺口:
 * skill-persistence.test.ts 钉跨重启 verify 与 safeStorage 不可用降级(3 例),
 * e2e p0-security-signer 钉 key 文件姿态(非硬编码), clawhub-registry.test.ts 钉
 * 第三方导入 Ed25519 验签与撤销(9 例)。本矩阵钉 SkillSigner 加密核心剩余未钉
 * 不变量(C4 审计史: 硬编码 stub key 时代任何人可伪造签名, W6 换 safeStorage
 * HMAC 后这些性质全靠结构强制, 从未被单元层钉住):
 * A 密钥生命周期 —— 首次生成 safeStorage 加密 256-bit key; 垃圾/坏形状 key 文件
 *   一律重新生成; 无 keyring 降级时代的明文 base64 旧格式仍可读取且不重写;
 *   key 路径无法持久化(目录占位)时 persistent=false, sign 拒绝产生重启后
 *   无法验证的签名(fail-closed 闸);
 * B 签名文件保护 —— 未来 schema 拒写(writesBlocked)且原位保留+诊断副本;
 *   损坏文件移开保留+空记录启动+可重新签名; 坏形状记录逐条跳过(isSkillSignature),
 *   形状合法但签名伪造的记录能被密码学校验拒绝(hash 对而 HMAC 错仍 false);
 * C 密码学语义 —— key 轮换后旧签名立即失效(verify 是真校验不是信文件);
 *   未知技能 false;
 * D 签名纪律 —— 持久化失败时内存回滚(旧签名完好, 新签名不留存);
 *   同名重签 latest-wins(旧内容立即不再通过); 加载上限 10000 条封顶。
 *
 * 实测边界(2026-12-10): 生产调用方当前仅 D5RecordingToSkill 的 sign(verify
 * 强制校验属 W7+ 计划的导入侧强化), 本矩阵钉的是加密核心与文件保护的结构性质,
 * 不是接线语义。
 *
 * 测试基建注意: resetInstance() 会立即构造新实例(构造即生成/读取 key 文件与
 * 签名文件), 因此每个用例必须先布置磁盘状态再调用 freshSigner(), 否则布置
 * 会被提前实例化的副作用覆盖(A2/A4/A5/B1/B2 首跑即因此全红, 已修正)。
 *
 * 变异自检锚点: verify 双检查移除(B3/C1 红)、sign 持久化失败回滚移除(D1 红)、
 * 加载上限 slice 移除(D3 红)。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { safeStorage } from 'electron'
import { TEST_USER_DATA } from './test-host'
import { SkillSigner } from '../../electron/skill/SkillSigner'

const KEY_FILE = join(TEST_USER_DATA, 'skill-signer-key.json')
const SIG_FILE = join(TEST_USER_DATA, 'skill-signatures.json')

function readKeyRecord(): { key: string; algorithm: string } {
  const raw = readFileSync(KEY_FILE, 'utf-8')
  const decrypted = safeStorage.decryptString(Buffer.from(raw, 'base64'))
  return JSON.parse(decrypted) as { key: string; algorithm: string }
}

/** 先布置磁盘状态, 再重建单例并返回(构造副作用: 生成/读取 key 与签名文件)。 */
function freshSigner(): SkillSigner {
  SkillSigner.resetInstance()
  return SkillSigner.getInstance()
}

describe('SkillSigner key lifecycle and signature protection adversarial matrix', () => {
  // ---------- A 密钥生命周期 ----------

  it('A1 generates a safeStorage-encrypted 256-bit key on first run and verifies across restart', () => {
    const signer = freshSigner()
    const record = readKeyRecord()
    expect(record.key).toMatch(/^[a-f0-9]{64}$/)
    expect(record.algorithm).toBe('HMAC-SHA256')
    // 密钥文件是 safeStorage 密文的 base64, 不含明文 JSON 结构
    expect(readFileSync(KEY_FILE, 'utf-8')).not.toContain('"algorithm"')

    const content = '# skill a\n'
    const sig = signer.sign('skill-a', content)
    expect(sig.signature).toMatch(/^[a-f0-9]{64}$/)
    expect(sig.hash).toBe(createHash('sha256').update(content).digest('hex'))
    expect(sig.signer).toBe('local-hmac')

    SkillSigner.resetInstance()
    expect(SkillSigner.getInstance().verify('skill-a', content)).toBe(true)
  })

  it('A2 regenerates the key when the key file is garbage', () => {
    writeFileSync(KEY_FILE, 'not-a-valid-key-file!!!')
    const signer = freshSigner()
    expect(readKeyRecord().key).toMatch(/^[a-f0-9]{64}$/)
    const content = '# skill b\n'
    expect(signer.sign('skill-b', content).signature).toMatch(/^[a-f0-9]{64}$/)
    SkillSigner.resetInstance()
    expect(SkillSigner.getInstance().verify('skill-b', content)).toBe(true)
  })

  it('A3 rejects malformed key records (short key, wrong algorithm) and regenerates', () => {
    const badShapes = [
      { key: 'deadbeef', generatedAt: Date.now(), algorithm: 'HMAC-SHA256' },
      { key: randomBytes(32).toString('hex'), generatedAt: Date.now(), algorithm: 'HMAC-SHA512' },
    ]
    for (const bad of badShapes) {
      writeFileSync(KEY_FILE, Buffer.from(JSON.stringify(bad)).toString('base64'))
      const signer = freshSigner()
      const record = readKeyRecord()
      expect(record.key).toMatch(/^[a-f0-9]{64}$/)
      expect(record.key).not.toBe(bad.key)
      expect(record.algorithm).toBe('HMAC-SHA256')
    }
  })

  it('A4 accepts a legacy plaintext base64 key file without rewriting it', () => {
    const legacyKey = randomBytes(32).toString('hex')
    const legacy = Buffer.from(JSON.stringify({
      key: legacyKey,
      generatedAt: Date.now(),
      algorithm: 'HMAC-SHA256',
    })).toString('base64')
    writeFileSync(KEY_FILE, legacy)
    const signer = freshSigner()
    const content = '# legacy\n'
    signer.sign('legacy-skill', content)
    expect(readFileSync(KEY_FILE, 'utf-8')).toBe(legacy)
    SkillSigner.resetInstance()
    expect(SkillSigner.getInstance().verify('legacy-skill', content)).toBe(true)
  })

  it('A5 refuses to sign when the key path cannot be persisted (directory occupied)', () => {
    mkdirSync(KEY_FILE)
    const signer = freshSigner()
    expect(() => signer.sign('skill-x', 'content')).toThrow(/拒绝生成重启后无法验证的签名/)
    expect(existsSync(SIG_FILE)).toBe(false)
  })

  // ---------- B 签名文件保护 ----------

  it('B1 blocks writes against a future-schema signature file and preserves a copy', () => {
    const future = JSON.stringify({ schemaVersion: 999, signatures: [] })
    writeFileSync(SIG_FILE, future)
    const signer = freshSigner()
    expect(() => signer.sign('skill-future', 'content')).toThrow(/更高版本/)
    expect(readFileSync(SIG_FILE, 'utf-8')).toBe(future)
    const preserved = readdirSync(TEST_USER_DATA)
      .filter((name) => name.startsWith('skill-signatures.json.future-v999.'))
    expect(preserved).toHaveLength(1)
  })

  it('B2 moves a corrupt signature file aside, starts clean and keeps the diagnostic copy', () => {
    writeFileSync(SIG_FILE, '{corrupt!!')
    const signer = freshSigner()
    const content = '# recovered\n'
    signer.sign('skill-recovered', content)
    expect(readFileSync(SIG_FILE, 'utf-8')).toContain('skill-recovered')
    const preserved = readdirSync(TEST_USER_DATA)
      .filter((name) => name.startsWith('skill-signatures.json.corrupt.'))
    expect(preserved).toHaveLength(1)
    expect(readFileSync(join(TEST_USER_DATA, preserved[0]), 'utf-8')).toBe('{corrupt!!')
    SkillSigner.resetInstance()
    expect(SkillSigner.getInstance().verify('skill-recovered', content)).toBe(true)
  })

  it('B3 skips malformed records and rejects well-shaped forgeries cryptographically', () => {
    const signer = freshSigner()
    const content = '# real\n'
    signer.sign('real-skill', content)

    const forgedContent = '# forged\n'
    const file = JSON.parse(readFileSync(SIG_FILE, 'utf-8'))
    file.signatures.push(
      { skillName: 'bad-hash', hash: 'zz', signature: 'a'.repeat(64), signedAt: 1, signer: 'x' },
      { skillName: 'bad-signer', hash: 'a'.repeat(64), signature: 'a'.repeat(64), signedAt: 1, signer: '' },
      { skillName: 'bad-time', hash: 'a'.repeat(64), signature: 'a'.repeat(64), signedAt: -5, signer: 'x' },
      'string-entry',
      {
        skillName: 'forged',
        hash: createHash('sha256').update(forgedContent).digest('hex'),
        signature: 'f'.repeat(64),
        signedAt: Date.now(),
        signer: 'attacker',
      },
    )
    writeFileSync(SIG_FILE, JSON.stringify(file))

    SkillSigner.resetInstance()
    const reloaded = SkillSigner.getInstance()
    expect(reloaded.verify('real-skill', content)).toBe(true)
    expect(reloaded.getSignature('bad-hash')).toBeUndefined()
    expect(reloaded.getSignature('bad-signer')).toBeUndefined()
    expect(reloaded.getSignature('bad-time')).toBeUndefined()
    // 形状合法但伪造的记录会被加载, 却通不过密码学双检查
    expect(reloaded.getSignature('forged')).toBeDefined()
    expect(reloaded.verify('forged', forgedContent)).toBe(false)
    expect(reloaded.verify('forged', `${forgedContent}x`)).toBe(false)
  })

  // ---------- C 密码学语义 ----------

  it('C1 invalidates old signatures when the key is rotated, and unknown skills fail', () => {
    const signer = freshSigner()
    const content = '# rotating\n'
    signer.sign('rotating-skill', content)

    const rotated = {
      key: randomBytes(32).toString('hex'),
      generatedAt: Date.now(),
      algorithm: 'HMAC-SHA256' as const,
    }
    writeFileSync(KEY_FILE, safeStorage.encryptString(JSON.stringify(rotated)).toString('base64'))

    SkillSigner.resetInstance()
    const reloaded = SkillSigner.getInstance()
    expect(reloaded.getSignature('rotating-skill')).toBeDefined()
    expect(reloaded.verify('rotating-skill', content)).toBe(false)
    expect(reloaded.verify('never-signed-skill', 'anything')).toBe(false)
  })

  // ---------- D 签名纪律 ----------

  it('D1 rolls back the in-memory signature when persistence fails', () => {
    const signer = freshSigner()
    signer.sign('first-skill', '# first\n')
    rmSync(SIG_FILE, { force: true })
    mkdirSync(SIG_FILE)
    expect(() => signer.sign('second-skill', '# second\n')).toThrow(/无法持久化/)
    expect(signer.getSignature('first-skill')).toBeDefined()
    expect(signer.verify('first-skill', '# first\n')).toBe(true)
    expect(signer.getSignature('second-skill')).toBeUndefined()
  })

  it('D2 keeps only the latest signature per skill and re-signing rotates verification', () => {
    const signer = freshSigner()
    signer.sign('dup-skill', '# v1\n')
    signer.sign('dup-skill', '# v2\n')
    expect(signer.verify('dup-skill', '# v2\n')).toBe(true)
    expect(signer.verify('dup-skill', '# v1\n')).toBe(false)
    expect(signer.getSignature('dup-skill')?.hash).toBe(
      createHash('sha256').update('# v2\n').digest('hex'),
    )
  })

  it('D3 caps loaded signatures at the 10000-record bound', () => {
    const signer = freshSigner()
    signer.sign('in-cap-skill', '# in cap\n')
    const file = JSON.parse(readFileSync(SIG_FILE, 'utf-8'))
    const filler = Array.from({ length: 9_999 }, (_, index) => ({
      skillName: `filler-${index}`,
      hash: 'a'.repeat(64),
      signature: 'a'.repeat(64),
      signedAt: 1,
      signer: 'filler',
    }))
    const beyond = {
      skillName: 'beyond-cap-skill',
      hash: createHash('sha256').update('# beyond\n').digest('hex'),
      signature: 'f'.repeat(64),
      signedAt: Date.now(),
      signer: 'beyond',
    }
    file.signatures.push(...filler, beyond)
    writeFileSync(SIG_FILE, JSON.stringify(file))

    SkillSigner.resetInstance()
    const reloaded = SkillSigner.getInstance()
    expect(reloaded.verify('in-cap-skill', '# in cap\n')).toBe(true)
    expect(reloaded.getSignature('filler-0')).toBeDefined()
    expect(reloaded.getSignature('filler-9998')).toBeDefined()
    expect(reloaded.getSignature('beyond-cap-skill')).toBeUndefined()
  })
})
