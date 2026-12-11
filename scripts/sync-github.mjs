#!/usr/bin/env node
/**
 * New World — GitHub 同步脚本(经 REST Git Data API)
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要它】
 * 本机网络对 github.com:443 的 git 传输层连接被重置,镜像加速不可达,
 * 但 api.github.com 可达。于是推送改走 Git Data API:
 *   GET  remote ref/heads/master      → 远端 tip
 *   GET  remote tree?recursive=1      → 远端树(作 base)
 *   本地 git ls-tree -r HEAD 对比     → 只传差异 blob
 *   POST tree(base_tree) → POST commit(parent=远端 tip) → PATCH ref
 *
 * 【安全红线】
 *   · 令牌只从 .tmp-build-logs/gh-token.txt 读取(该目录已 gitignore),
 *     绝不写入仓库、绝不打印;
 *   · 只更新 master ref,不删分支;冲突(非快进)直接失败不 force。
 *
 * 用法:
 *   node scripts/sync-github.mjs --dry-run          只看差异计划
 *   node scripts/sync-github.mjs                    推送(消息自动生成)
 *   node scripts/sync-github.mjs --message "..."    指定提交消息
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync, execFileSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OWNER = 'chichengzibu'
const REPO = 'newworld'
const BRANCH = 'master'
const API = `https://api.github.com/repos/${OWNER}/${REPO}`

function loadToken() {
  try {
    const t = readFileSync(resolve(ROOT, '.tmp-build-logs/gh-token.txt'), 'utf8').trim()
    if (!t) throw new Error('empty')
    return t
  } catch {
    console.error('[sync] 缺少令牌文件 .tmp-build-logs/gh-token.txt')
    process.exit(2)
  }
}

const TOKEN = loadToken()
const HEADERS = {
  Authorization: `Bearer ${TOKEN}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'newworld-sync',
}

async function api(path, init = {}) {
  const res = await fetch(API + path, { ...init, headers: { ...HEADERS, ...(init.headers ?? {}) } })
  const remaining = res.headers.get('x-ratelimit-remaining')
  if (res.status === 403 && remaining === '0') {
    console.error('[sync] GitHub API 速率限制耗尽,稍后重试')
    process.exit(3)
  }
  const text = await res.text()
  let body = null
  try { body = text ? JSON.parse(text) : null } catch { body = { raw: text } }
  if (!res.ok) {
    const msg = body?.message ?? text.slice(0, 200)
    const err = new Error(`API ${res.status} ${path}: ${msg}`)
    err.status = res.status
    err.body = text.slice(0, 500)
    throw err
  }
  return body
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function apiWithRetry(path, init, maxAttempts = 6) {
  let delay = 30_000
  for (let attempt = 1; ; attempt++) {
    try {
      return await api(path, init)
    } catch (e) {
      const msg = String(e?.message ?? '')
      const retryable = msg.includes('secondary rate limit') || msg.includes('API 429') || msg.includes('API 502') || msg.includes('API 503') || msg.includes('API 504')
      if (!retryable || attempt >= maxAttempts) throw e
      console.log(`[sync] 触发二级速率限制, ${Math.round(delay / 1000)}s 后重试(第 ${attempt} 次失败)`)
      await sleep(delay)
      delay = Math.min(delay * 2, 5 * 60_000)
    }
  }
}

function git(args) {
  return execSync(`git ${args}`, { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 }).toString()
}

/** 解析 git ls-tree -r -z HEAD 为 path → { mode, type, sha } */
function localTree() {
  const out = execSync('git ls-tree -r -z HEAD', { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 })
  const map = new Map()
  for (const rec of out.toString('utf8').split('\0')) {
    if (!rec) continue
    const tab = rec.indexOf('\t')
    if (tab < 0) continue
    const meta = rec.slice(0, tab).split(' ')
    const path = rec.slice(tab + 1)
    if (meta.length < 3) continue
    map.set(path, { mode: meta[0], type: meta[1], sha: meta[2] })
  }
  return map
}

/** 远端树(递归)为 path → { mode, type, sha } */
async function remoteTree(treeSha) {
  const j = await api(`/git/trees/${treeSha}?recursive=1`)
  if (j.truncated) {
    console.error('[sync] 远端树过大被截断,API 路径不适用,请改用其他推送通道')
    process.exit(4)
  }
  const map = new Map()
  for (const e of j.tree ?? []) {
    if (e.type === 'tree') continue
    map.set(e.path, { mode: e.mode, type: e.type, sha: e.sha })
  }
  return map
}


async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const msgIdx = args.indexOf('--message')
  const head = git('rev-parse HEAD').trim()
  const headShort = head.slice(0, 7)
  const subject = git(`log -1 --format=%s ${head}`).trim()
  const message = msgIdx >= 0 && args[msgIdx + 1]
    ? args[msgIdx + 1]
    : `sync: ${headShort} ${subject}`

  console.log(`[sync] 本地 HEAD ${headShort} 「${subject}」`)

  // 1) 远端 ref
  let remoteTip = null
  try {
    const ref = await api(`/git/refs/heads/${BRANCH}`)
    remoteTip = ref.object.sha
  } catch (e) {
    if (!String(e.message).includes('404')) throw e
    console.log('[sync] 远端无 master 分支(空仓路径)')
  }

  // 2) 本地树与远端树对比
  const local = localTree()
  let remote = new Map()
  let baseTreeSha = null
  if (remoteTip) {
    const ref = await api(`/git/refs/heads/${BRANCH}`)
    const commit = await api(`/git/commits/${ref.object.sha}`)
    baseTreeSha = commit.tree.sha
    remote = await remoteTree(baseTreeSha)
  }

  const toUpload = []   // { path, mode, sha } — 需要传 blob
  const treeChanges = [] // POST tree 用
  for (const [path, entry] of local) {
    const r = remote.get(path)
    if (r && r.sha === entry.sha && r.mode === entry.mode) continue // 一致,跳过
    if (entry.type === 'commit') {
      // submodule: 无需 blob,直接引用 commit sha
      treeChanges.push({ path, mode: entry.mode, type: 'submodule', sha: entry.sha })
      continue
    }
    toUpload.push({ path, mode: entry.mode, sha: entry.sha })
  }
  const deletions = []
  if (remoteTip) {
    for (const [path] of remote) {
      if (!local.has(path)) deletions.push(path)
    }
  }

  console.log(`[sync] 差异: 待传 blob ${toUpload.length} 个,删除 ${deletions.length} 个,本地共 ${local.size} 个文件`)
  if (dryRun) {
    for (const u of toUpload.slice(0, 30)) console.log('  + ' + u.path)
    if (toUpload.length > 30) console.log('  ... 其余 ' + (toUpload.length - 30) + ' 个省略')
    for (const d of deletions.slice(0, 10)) console.log('  - ' + d)
    console.log('[sync] dry-run 结束,未做任何修改')
    return
  }

  // 3) 上传差异 blob(并发 2 + 间隔; path→sha 缓存避免重跑重复上传)
  const cachePath = resolve(ROOT, '.tmp-build-logs/sync-blob-cache.json')
  let blobCache = {}
  try { blobCache = JSON.parse(readFileSync(cachePath, 'utf8')) } catch { blobCache = {} }
  const saveCache = () => {
    try { writeFileSync(cachePath, JSON.stringify(blobCache)) } catch { /* 缓存失败不阻塞 */ }
  }
  const shaByPath = new Map()
  const CONCURRENCY = 2
  let cursor = 0
  let done = 0
  async function worker() {
    while (cursor < toUpload.length) {
      const i = cursor++
      const item = toUpload[i]
      const cached = blobCache[item.path]
      if (cached && typeof cached === 'object' && cached.sha === item.sha && typeof cached.blob === 'string') {
        shaByPath.set(item.path, cached.blob)
        done += 1
        continue
      }
      // 上传 git 索引中的字节(经 .gitattributes 归一, 如 CRLF→LF), 不是工作区文件原样 ——
      // 否则 blob sha 与 ls-tree 口径不一致, 且树内容违背 eol=lf 属性
      const content = execFileSync('git', ['cat-file', 'blob', item.sha], { cwd: ROOT, maxBuffer: 128 * 1024 * 1024 })
      const blobRes = await apiWithRetry('/git/blobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: content.toString('base64'), encoding: 'base64' }),
      })
      shaByPath.set(item.path, blobRes.sha)
      blobCache[item.path] = { sha: item.sha, blob: blobRes.sha }
      done += 1
      if (done % 50 === 0) saveCache()
      await sleep(150)
      if (done % 25 === 0 || done === toUpload.length) console.log(`[sync] blob ${done}/${toUpload.length}`)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, toUpload.length) }, worker))

  saveCache()

  // 4) 组装新树
  for (const item of toUpload) {
    treeChanges.push({ path: item.path, mode: item.mode, type: 'blob', sha: shaByPath.get(item.path) })
  }
  for (const path of deletions) {
    treeChanges.push({ path, mode: '100644', type: 'blob', sha: null })
  }
  if (treeChanges.length === 0) {
    console.log('[sync] 远端已与本地一致,无需推送')
    return
  }
  // 增量建树: 单次 tree POST 变更过多会超时(GitHub 官方建议), 每批 200 条逐级 base
  const CHUNK = 200
  let currentTreeSha = baseTreeSha
  for (let i = 0; i < treeChanges.length; i += CHUNK) {
    const chunk = treeChanges.slice(i, i + CHUNK)
    const payload = { tree: chunk }
    if (currentTreeSha) payload.base_tree = currentTreeSha
    const res = await apiWithRetry('/git/trees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    currentTreeSha = res.sha
    console.log(`[sync] 树批次 ${Math.min(i + CHUNK, treeChanges.length)}/${treeChanges.length} → ${res.sha.slice(0, 7)}`)
  }
  const newTreeSha = currentTreeSha
  console.log(`[sync] 新树 ${newTreeSha.slice(0, 7)}`)

  // 5) 提交(parent = 远端 tip;空仓则无 parent)
  const commitPayload = { message, tree: newTreeSha }
  if (remoteTip) commitPayload.parents = [remoteTip]
  const newCommit = await apiWithRetry('/git/commits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(commitPayload),
  })
  console.log(`[sync] 新提交 ${newCommit.sha}`)
  console.log(`[sync] parent=${remoteTip ?? '(无)'} tree=${newTreeSha}`)

  // 6) 更新 ref(非快进直接失败,不 force)
  // 注: 更新 ref 端点必须用复数 /git/refs/。单数 /git/ref/ 在 PATCH 时返回 404(GET 恰好可用)。
  if (remoteTip) {
    await apiWithRetry(`/git/refs/heads/${BRANCH}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha: newCommit.sha }),
    })
  } else {
    await api(`/git/refs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha: newCommit.sha }),
    })
  }
  console.log(`[sync] 完成: master → ${newCommit.sha.slice(0, 7)}(远端 tip 从 ${remoteTip ? remoteTip.slice(0, 7) : '(无)'})`)
}

main().catch((e) => {
  console.error('[sync] 失败: ' + (e?.message ?? e))
  if (e?.body) console.error('[sync] 响应体: ' + e.body)
  process.exit(1)
})
