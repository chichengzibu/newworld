#!/usr/bin/env node
/**
 * 作者端工具: 把本地技能文件夹打包成 .zip + Ed25519 签名, 写进 registry 的 index.json。
 *
 * 用法:
 *   node scripts/build-registry.mjs \
 *     --skill ./skills/my-skill \
 *     --id my-skill \
 *     --name "My Skill" \
 *     --desc "一句话说明" \
 *     --author "New World Team" \
 *     --category ai \
 *     --tags "web,summary" \
 *     --version 1.0.0 \
 *     --registry ./registry-out \
 *     --key ./scripts/clawhub-dev-ed25519.key
 *
 * 撤销(不打新包、不签名, 只改 index.json):
 *   node scripts/build-registry.mjs --revoke my-skill --revoke-reason "原因" --registry ./registry-out
 * 客户端对已撤销条目拒绝安装/更新(fail-closed); 把更新后的 index.json 托管到远端即生效。
 * 注意: index.json 本身不带签名, 撤销是信任元数据信号而非密码学保证。
 *
 * 上架审核门(inc-86, 内置于发布流程、不可跳过):
 *   结构检查(hard fail): SKILL.md 存在、id/version 可安全拼进 zip 文件名(防路径穿越)、
 *   索引条目数不超过客户端上限(超限客户端会拒整份 index.json)。
 *   安全扫描(hard fail on danger): 复用客户端同一规则集
 *   electron/skill/SkillSecurityScan.ts(esbuild 即时转译导入, 单一事实源),
 *   语料为包内全部文本文件 —— 比客户端安装期扫描(只扫 SKILL.md)更宽, 属发布期加严。
 *   danger 级信号默认拒绝上架; 确需发布加 --allow-danger 显式覆盖,
 *   覆盖事实记录进 index 条目 review 块(客户端忽略未知字段, 审计可见)。
 *   结构健康报告(validateInstalledSkill)仅提示不阻断, 与客户端徽标语义一致。
 *
 * 产物:
 *   <registry>/<id>-<version>.zip   (技能包)
 *   <registry>/index.json           (技能清单, 含签名与 zipUrl)
 *
 * zipUrl 默认相对路径 "<id>-<version>.zip"; 发布到远端后把整个 registry 目录
 * 托管到 GitHub Release / raw / 任意 CDN, 用户端填基址即可拉取。
 *
 * 生产: 用自己的 Ed25519 私钥替换 --key, 并确保 App 端 NW_CLAWHUB_PUBKEY
 * (或 userData/clawhub-pubkey.txt) 持有对应公钥。内置开发密钥仅用于联调。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import crypto from 'node:crypto'
import JSZip from 'jszip'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const val = argv[i + 1]?.startsWith('--') ? true : argv[++i]
      out[key] = val
    }
  }
  return out
}

function fail(msg) {
  console.error('❌ ' + msg)
  process.exit(1)
}

const args = parseArgs(process.argv.slice(2))
const skillDir = args.skill
const id = args.id
const name = args.name
const desc = args.desc || ''
const author = args.author || 'New World Team'
const category = args.category || 'ai'
const tags = (args.tags || '').split(',').map((t) => t.trim()).filter(Boolean)
const version = args.version || '1.0.0'
const registryRoot = path.resolve(args.registry || './registry-out')

// 【inc-85】--revoke 模式: 把 index.json 里既有条目标记为撤销(不打新包、不签名)。
// 客户端 ClawHubRegistry.install 对 revoked 条目 fail-closed 拒绝。
if (args.revoke !== undefined) {
  const revokeId = typeof args.revoke === 'string' ? args.revoke.trim() : ''
  if (!revokeId) fail('--revoke 需要技能 id: --revoke <id>')
  const revokeIndexPath = path.join(registryRoot, 'index.json')
  if (!fs.existsSync(revokeIndexPath)) fail(`index.json 不存在: ${revokeIndexPath}`)
  let revokeIndex
  try {
    revokeIndex = JSON.parse(fs.readFileSync(revokeIndexPath, 'utf-8'))
  } catch {
    fail(`index.json 损坏, 无法解析: ${revokeIndexPath}`)
  }
  if (!Array.isArray(revokeIndex.skills)) fail('index.json 缺少 skills 数组')
  const target = revokeIndex.skills.find((s) => s && s.id === revokeId)
  if (!target) fail(`index 中找不到技能: ${revokeId}`)
  target.revoked = true
  const revokeReason = typeof args['revoke-reason'] === 'string' ? args['revoke-reason'].trim() : ''
  if (revokeReason) target.revokedReason = revokeReason
  target.revokedAt = Date.now()
  revokeIndex.updatedAt = Date.now()
  fs.writeFileSync(revokeIndexPath, JSON.stringify(revokeIndex, null, 2))
  console.log(`✅ 已标记撤销: ${revokeId}${revokeReason ? ` (${revokeReason})` : ''}`)
  console.log('   客户端将拒绝对该条目的安装/更新; 把更新后的 index.json 托管到远端即生效')
  process.exit(0)
}

// 私钥顺序: --key 参数 > NW_CLAWHUB_KEY 环境变量 > 旧位置(scripts/)。
// 私钥已移出工作区到 C:\Users\Administrator\.newworld-secrets\,
// 由用户级环境变量 NW_CLAWHUB_KEY 指向(见 setx,新 shell 生效)。
const keyPath = path.resolve(
  args.key || process.env.NW_CLAWHUB_KEY || path.join(__dirname, 'clawhub-dev-ed25519.key'),
)

if (!skillDir || !id || !name) {
  fail('缺少必填参数: --skill <目录> --id <id> --name <名称>')
}
if (!fs.existsSync(skillDir) || !fs.statSync(skillDir).isDirectory()) {
  fail(`技能目录不存在: ${skillDir}`)
}
if (!fs.existsSync(keyPath)) {
  fail(
    `私钥不存在: ${keyPath}\n` +
      `  优先传 --key <路径>,或设置环境变量 NW_CLAWHUB_KEY 指向私钥文件 ` +
      `(本机已移出工作区: C:\\Users\\Administrator\\.newworld-secrets\\clawhub-dev-ed25519.key)`,
  )
}

// ---------------------------------------------------------------------------
// 【inc-86】上架审核门 —— 把「上架流程」从作者自觉变成工具强制(fail-closed)。
//  1. 结构检查(hard fail): SKILL.md 存在; id/version 可安全拼进 zip 文件名
//     (防路径穿越); 新条目不会把索引推过客户端上限(超限客户端拒整份 index)。
//  2. 安全扫描(hard fail on danger): 规则单一事实源 = 客户端同一模块
//     (esbuild 即时转译 + data URL 导入, 不复制规则不漂移); 语料 = 包内全部
//     文本文件, 比客户端安装期扫描(只扫 SKILL.md)更宽 —— 发布期加严是审核门的本职。
//  3. 结构健康(validateInstalledSkill): 仅报告不阻断, 与客户端 inc-79 徽标语义一致。
// 预算超限按 hard fail 处理: 技能包不是数据 Dump, 部分扫描得到的「干净」是假干净。
// ---------------------------------------------------------------------------
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/
/** 与客户端 ClawHubRegistry.MAX_REGISTRY_ENTRIES 一致。 */
const MAX_INDEX_ENTRIES = 5000
const SCAN_FILE_MAX_BYTES = 256 * 1024
const SCAN_TOTAL_MAX_BYTES = 16 * 1024 * 1024
const SCAN_MAX_FILES = 2000
const SKIP_SCAN_DIRS = new Set(['node_modules', '.git'])
const BINARY_EXT = new Set([
  '.zip', '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.ico', '.pdf',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.mp3', '.mp4', '.wav', '.ogg',
  '.exe', '.dll', '.so', '.dylib', '.pyc', '.class', '.wasm', '.db', '.sqlite',
  '.7z', '.gz', '.bz2', '.xz',
])

if (!ID_PATTERN.test(id)) {
  fail(`--id 非法或不安全: ${JSON.stringify(id)} —— id 会拼进 zip 文件名, 只允许字母/数字开头 + 字母/数字/._-, 长度 ≤64`)
}
if (!VERSION_PATTERN.test(version)) {
  fail(`--version 非法或不安全: ${JSON.stringify(version)} —— version 会拼进 zip 文件名, 只允许字母/数字开头 + 字母/数字/._+-, 长度 ≤32`)
}

// SKILL.md 必须存在(候选名单与客户端 SkillLoader 一致); 没有它的目录不是技能包。
const skillMdPath = ['SKILL.md', 'skill.md']
  .map((f) => path.join(skillDir, f))
  .find((f) => fs.existsSync(f) && fs.statSync(f).isFile())
if (!skillMdPath) {
  fail(`技能目录缺少 SKILL.md: ${skillDir} —— 客户端按 SKILL.md/skill.md 识别技能, 拒绝上架`)
}

/** esbuild 即时转译纯 TS 规则模块并经 data URL 导入 —— 规则单一事实源在 electron/skill/。 */
async function importTsRules(relPath) {
  const abs = path.resolve(__dirname, '..', relPath)
  if (!fs.existsSync(abs)) fail(`审核规则模块缺失: ${abs}`)
  const { transformSync } = await import('esbuild')
  const { code } = transformSync(fs.readFileSync(abs, 'utf-8'), {
    loader: 'ts',
    format: 'esm',
    sourcefile: relPath,
  })
  return import('data:text/javascript;base64,' + Buffer.from(code, 'utf-8').toString('base64'))
}

const { scanSkillSecurity } = await importTsRules('electron/skill/SkillSecurityScan.ts')
const { validateInstalledSkill } = await importTsRules('electron/skill/SkillDraftValidator.ts')

// 结构健康: 仅报告(与客户端一致——呈现信号, 不替用户决定)。
const structure = validateInstalledSkill(fs.readFileSync(skillMdPath, 'utf-8'))
for (const issue of [...structure.errors, ...structure.warnings]) {
  console.warn(`⚠ 结构健康提示(${issue.code}): ${issue.message}`)
}

// 扫描语料: 包内全部文本文件(跳过二进制扩展名与 NUL 内容; 预算超限 hard fail)。
const corpus = []
let corpusBytes = 0
const collectCorpus = (dir, rel) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_SCAN_DIRS.has(e.name)) collectCorpus(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name)
      continue
    }
    const r = rel ? `${rel}/${e.name}` : e.name
    if (corpus.length >= SCAN_MAX_FILES) fail(`文本文件数超过审核上限 ${SCAN_MAX_FILES}, 请精简技能包后重发`)
    if (BINARY_EXT.has(path.extname(e.name).toLowerCase())) continue
    const full = path.join(dir, e.name)
    const size = fs.statSync(full).size
    if (size > SCAN_FILE_MAX_BYTES) fail(`单文件超过审核上限 256KB: ${r} —— 请精简或移出技能包`)
    if (corpusBytes + size > SCAN_TOTAL_MAX_BYTES) fail(`文本总量超过审核上限 16MB(${r} 起) —— 技能包不是数据 Dump, 请精简`)
    const buf = fs.readFileSync(full)
    if (buf.includes(0)) continue // 含 NUL 按二进制处理, 不做文本扫描
    corpus.push({ rel: r, text: buf.toString('utf-8') })
    corpusBytes += size
  }
}
collectCorpus(skillDir, '')

const findings = []
for (const { rel, text } of corpus) {
  for (const f of scanSkillSecurity(text).findings) findings.push({ file: rel, ...f })
}
const dangerCount = findings.filter((f) => f.severity === 'danger').length
const warnCount = findings.length - dangerCount
console.log(`🔍 上架审核: 扫描 ${corpus.length} 个文本文件, ${findings.length} 条安全信号, 结构${structure.valid ? '健康' : '有提示'}`)
for (const f of findings) {
  console.log(`   ${f.severity === 'danger' ? '❌' : '⚠'} [${f.severity}] ${f.code} @ ${f.file}: ${f.message}`)
}

// --allow-danger 解析: parseArgs 对末位布尔旗标会给出 undefined, 故同时查原始 argv。
const allowDanger = args['allow-danger'] !== undefined || process.argv.includes('--allow-danger')
if (dangerCount > 0 && !allowDanger) {
  fail(`审核发现 ${dangerCount} 条 danger 级信号, 拒绝上架。确需发布请加 --allow-danger 显式覆盖(覆盖事实会记录进 index 条目 review 块)`)
}
if (dangerCount > 0 && allowDanger) {
  console.warn('⚠ --allow-danger 已显式覆盖 danger 级信号; 覆盖事实将记录进 index 条目 review 块, 审计可见')
}

// 索引容量: 新条目把 skills 推过客户端上限时, 客户端会拒整份索引 —— 发布前拦下。
const gateIndexPath = path.join(registryRoot, 'index.json')
if (fs.existsSync(gateIndexPath)) {
  try {
    const prev = JSON.parse(fs.readFileSync(gateIndexPath, 'utf-8'))
    const prevSkills = Array.isArray(prev.skills) ? prev.skills : null
    if (prevSkills && prevSkills.length >= MAX_INDEX_ENTRIES && !prevSkills.some((s) => s && s.id === id)) {
      fail(`索引条目已达客户端上限 ${MAX_INDEX_ENTRIES}, 无法上架新技能 ${id}(更新既有条目不受限)`)
    }
  } catch {
    /* 损坏索引由写入阶段重建, 容量检查跳过 */
  }
}

// 1) 打 zip: 把 skillDir 内所有文件压进去 (保留相对结构)
const zip = new JSZip()
const walk = (dir, rel) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    const r = rel ? path.join(rel, e.name) : e.name
    if (e.isDirectory()) walk(full, r)
    else zip.file(r, fs.readFileSync(full))
  }
}
walk(skillDir, '')
const zipBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })

// 2) 签名: 对 zip 原始字节用 Ed25519 私钥签名 -> hex
const privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf-8'))
const signature = crypto.sign(null, zipBuf, privateKey).toString('hex')

// 3) 落盘 zip + 更新 index.json
fs.mkdirSync(registryRoot, { recursive: true })
const zipName = `${id}-${version}.zip`
fs.writeFileSync(path.join(registryRoot, zipName), zipBuf)

const indexPath = path.join(registryRoot, 'index.json')
let index = { registry: 'nw-clawhub', version: 1, updatedAt: Date.now(), skills: [] }
if (fs.existsSync(indexPath)) {
  try {
    index = JSON.parse(fs.readFileSync(indexPath, 'utf-8'))
    index.skills = index.skills || []
  } catch {
    /* 损坏则重建 */
  }
}
const entry = {
  id,
  name,
  description: desc,
  version,
  author,
  category,
  tags,
  zipUrl: zipName, // 相对路径; 远端托管时换成绝对 URL 亦可
  signature,
  changelog: args.changelog || '',
  // 【inc-86】上架审核记录(审计可见; 客户端 normalizeRegistryIndex 忽略未知字段)。
  review: {
    at: Date.now(),
    scannedFiles: corpus.length,
    danger: dangerCount,
    warn: warnCount,
    override: dangerCount > 0 && allowDanger,
  },
}
const existingIdx = index.skills.findIndex((s) => s.id === id)
if (existingIdx >= 0) index.skills[existingIdx] = entry
else index.skills.push(entry)
index.updatedAt = Date.now()
fs.writeFileSync(indexPath, JSON.stringify(index, null, 2))

console.log(`✅ 已打包并签名: ${zipName}`)
console.log(`   技能: ${name}@${version}  (${zipBuf.length} bytes)`)
console.log(`   签名: ${signature.slice(0, 32)}...`)
console.log(`   审核: ${corpus.length} 个文本文件 / danger ${dangerCount} / warn ${warnCount}${dangerCount > 0 && allowDanger ? ' / --allow-danger 覆盖已记录' : ''}`)
console.log(`   index.json 已更新, 共 ${index.skills.length} 个技能`)
console.log(`   发布: 把 ${registryRoot} 整个目录托管到 CDN, 用户端填基址即可拉取`)
