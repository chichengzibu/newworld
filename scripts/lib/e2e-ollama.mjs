const DEFAULT_MODEL = 'qwen3.5:9b'
const DEFAULT_BASE_URL = 'http://127.0.0.1:11434'

function trimTrailingSlash(value) {
  return value.replace(/\/+$/, '')
}

function modelNames(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.models)) {
    throw new Error('Ollama /api/tags returned an invalid model list')
  }
  return payload.models
    .map((entry) => entry && typeof entry === 'object' ? entry.name : undefined)
    .filter((name) => typeof name === 'string' && name.length > 0)
}

export async function prewarmE2eOllama(options = {}) {
  const {
    fetchImpl = fetch,
    baseUrl = process.env.NW_E2E_OLLAMA_BASE_URL || DEFAULT_BASE_URL,
    model = process.env.NW_E2E_OLLAMA_MODEL || DEFAULT_MODEL,
    keepAlive = '1h',
    timeoutMs = 180_000,
  } = options
  const root = trimTrailingSlash(baseUrl)
  if (!/^https?:\/\//i.test(root)) {
    throw new Error(`Ollama E2E base URL must be HTTP(S): ${baseUrl}`)
  }

  const startedAt = Date.now()
  const tagsResponse = await fetchImpl(`${root}/api/tags`, {
    signal: AbortSignal.timeout(Math.min(timeoutMs, 15_000)),
  })
  if (!tagsResponse.ok) {
    throw new Error(`Ollama preflight failed: /api/tags returned HTTP ${tagsResponse.status}`)
  }
  const names = modelNames(await tagsResponse.json())
  if (!names.includes(model)) {
    throw new Error(`Ollama model ${model} is unavailable; installed: ${names.join(', ') || 'none'}`)
  }

  const warmResponse = await fetchImpl(`${root}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      prompt: 'Reply with the single character 2.',
      stream: false,
      think: false,
      keep_alive: keepAlive,
      options: { num_ctx: 8192, num_predict: 1, temperature: 0 },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!warmResponse.ok) {
    const detail = await warmResponse.text().catch(() => '')
    throw new Error(
      `Ollama prewarm failed: HTTP ${warmResponse.status}${detail ? ` ${detail.slice(0, 200)}` : ''}`,
    )
  }

  return {
    model,
    keepAlive,
    durationMs: Date.now() - startedAt,
  }
}
