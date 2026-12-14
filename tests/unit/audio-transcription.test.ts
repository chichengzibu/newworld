import { describe, it, expect } from 'vitest'
import {
  buildTranscriptionForm,
  sanitizeTranscriptionFileName,
  transcribeAudioWithConfig,
  AUDIO_TRANSCRIPTION_TIMEOUT_MS,
  classifyTranscriptionFailure,
  transcriptionFailureHint,
  buildSilenceAlignedCutPoints,
  CHUNKED_CONTEXT_MAX_CHARS,
  buildChunkedContextPrompt,
} from '../../electron/llm/AudioTranscription'
import type { LlmConfig } from '../../electron/llm/types'
import * as os from 'node:os'
import * as path from 'node:path'
import { mkdtemp, writeFile, rm, readdir } from 'node:fs/promises'

/**
 * inc-343: 转写内核单元测试 —— multipart 纯函数(字节级确定性) + provider 门控 +
 * URL 拼接/超时/响应解析纪律。fetchImpl 缝注入替身(无真实网络)。
 */

const CRLF = String.fromCharCode(13, 10)
const DQ = String.fromCharCode(34)

const baseConfig: LlmConfig = {
  provider: 'openai-compatible',
  apiKey: 'test-key',
  apiBaseUrl: 'http://asr.local/v1',
  enabled: true,
  updatedAt: 0,
}

const audioParams = { bytes: new Uint8Array([65, 66]), fileName: 'a.opus', mime: 'audio/ogg' }

describe('inc-343: sanitizeTranscriptionFileName 文件名消毒', () => {
  it('控制字符/引号/反斜杠/路径分隔符剔除; 常规名保留', () => {
    expect(sanitizeTranscriptionFileName('voice message.opus')).toBe('voice message.opus')
    expect(sanitizeTranscriptionFileName('a' + DQ + '; x.opus')).toBe('a; x.opus')
    expect(sanitizeTranscriptionFileName('a' + String.fromCharCode(92) + 'b.opus')).toBe('ab.opus')
    expect(sanitizeTranscriptionFileName('a' + String.fromCharCode(0) + 'b.opus')).toBe('ab.opus')
    const pathy = sanitizeTranscriptionFileName('../../etc/passwd.opus')
    expect(pathy.includes('/')).toBe(false)
    expect(pathy.includes(String.fromCharCode(92))).toBe(false)
  })

  it('空/非字符串回落 audio.bin; 超长截断 128', () => {
    expect(sanitizeTranscriptionFileName('')).toBe('audio.bin')
    expect(sanitizeTranscriptionFileName('   ')).toBe('audio.bin')
    expect(sanitizeTranscriptionFileName(null)).toBe('audio.bin')
    expect(sanitizeTranscriptionFileName(undefined)).toBe('audio.bin')
    expect(sanitizeTranscriptionFileName('x'.repeat(200) + '.opus').length).toBe(128)
  })
})

describe('inc-343: buildTranscriptionForm multipart 纯函数', () => {
  const bytes = new Uint8Array([1, 2, 3, 4])

  it('结构: 边界起始 + model 字段 + file 字段(文件名+Content-Type) + 原始字节 + 边界收尾', () => {
    const form = buildTranscriptionForm({ bytes, fileName: 'a.opus', mime: 'audio/ogg', model: 'whisper-1' })
    expect(form.contentType).toContain('multipart/form-data; boundary=')
    const boundary = form.contentType.split('boundary=')[1]
    const text = new TextDecoder().decode(form.body)
    expect(text.startsWith('--' + boundary + CRLF)).toBe(true)
    expect(text).toContain('Content-Disposition: form-data; name=' + DQ + 'model' + DQ + CRLF + CRLF + 'whisper-1' + CRLF)
    expect(text).toContain('Content-Disposition: form-data; name=' + DQ + 'file' + DQ + '; filename=' + DQ + 'a.opus' + DQ + CRLF)
    expect(text).toContain('Content-Type: audio/ogg' + CRLF + CRLF + String.fromCharCode(1, 2, 3, 4))
    expect(text.trimEnd().endsWith('--' + boundary + '--')).toBe(true)
  })

  it('language 可选: 缺省无 language 字段; 显式传入则含字段与值(openclaw language 提示等价)', () => {
    const without = new TextDecoder().decode(buildTranscriptionForm({ bytes, fileName: 'a.opus', mime: 'audio/ogg', model: 'whisper-1' }).body)
    expect(without.includes('name=' + DQ + 'language' + DQ)).toBe(false)
    const withLang = new TextDecoder().decode(buildTranscriptionForm({ bytes, fileName: 'a.opus', mime: 'audio/ogg', model: 'whisper-1', language: 'zh' }).body)
    expect(withLang.includes('name=' + DQ + 'language' + DQ + CRLF + CRLF + 'zh' + CRLF)).toBe(true)
  })
})

describe('inc-343: transcribeAudioWithConfig 转写内核', () => {
  it('默认超时 60s(openclaw audio timeoutSeconds 60 等价)', () => {
    expect(AUDIO_TRANSCRIPTION_TIMEOUT_MS).toBe(60_000)
  })

  it('provider 门控: anthropic → 不支持, 不发请求', async () => {
    let called = false
    const fakeFetch = async () => {
      called = true
      throw new Error('should not fetch')
    }
    const r = await transcribeAudioWithConfig({ ...baseConfig, provider: 'anthropic' }, { ...audioParams, model: 'whisper-1' }, { fetchImpl: fakeFetch as unknown as typeof fetch })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('provider unsupported')
    expect(called).toBe(false)
  })

  it('成功路径: URL 拼接(尾斜杠剥离) + Authorization + multipart 体 + { text } 解析', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: Uint8Array }> = []
    const fakeFetch = async (url: unknown, init: unknown) => {
      const i = init as { headers: Record<string, string>; body: Uint8Array }
      calls.push({ url: String(url), headers: i.headers, body: i.body })
      return { ok: true, json: async () => ({ text: '今天下午三点开会' }), text: async () => '' } as unknown as Response
    }
    const r = await transcribeAudioWithConfig(baseConfig, { ...audioParams, model: 'whisper-1' }, { fetchImpl: fakeFetch as unknown as typeof fetch })
    expect(r.ok).toBe(true)
    if (!r.ok) throw new Error('expected ok')
    expect(r.content).toBe('今天下午三点开会')
    expect(r.provider).toBe('openai-compatible')
    expect(r.model).toBe('whisper-1')
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('http://asr.local/v1/audio/transcriptions')
    expect(calls[0].headers['Content-Type']).toContain('multipart/form-data')
    expect(calls[0].headers['Authorization']).toBe('Bearer test-key')
    const text = new TextDecoder().decode(calls[0].body)
    expect(text.includes('whisper-1')).toBe(true)
    const r2 = await transcribeAudioWithConfig({ ...baseConfig, apiBaseUrl: 'http://asr.local/v1//' }, { ...audioParams, model: 'whisper-1' }, { fetchImpl: fakeFetch as unknown as typeof fetch })
    expect(r2.ok).toBe(true)
    expect(calls[1].url).toBe('http://asr.local/v1/audio/transcriptions')
  })

  it('模型回落 defaultModel; 皆空 → 诚实报错(不发请求)', async () => {
    let calls = 0
    const fakeFetch = async (_url: unknown, init: unknown) => {
      calls += 1
      const i = init as { body: Uint8Array }
      const text = new TextDecoder().decode(i.body)
      expect(text.includes('whisper-large')).toBe(true)
      return { ok: true, json: async () => ({ text: 'x' }), text: async () => '' } as unknown as Response
    }
    const r = await transcribeAudioWithConfig({ ...baseConfig, defaultModel: 'whisper-large' }, audioParams, { fetchImpl: fakeFetch as unknown as typeof fetch })
    expect(r.ok).toBe(true)
    expect(calls).toBe(1)
    const r2 = await transcribeAudioWithConfig(baseConfig, audioParams, { fetchImpl: fakeFetch as unknown as typeof fetch })
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error).toContain('model required')
    expect(calls).toBe(1)
  })

  it('HTTP !ok → 状态码 + 截断 body; body 不可读 → 仅状态码', async () => {
    const rateFetch = async () => {
      return { ok: false, status: 429, text: async () => 'rate limited by upstream' } as unknown as Response
    }
    const r = await transcribeAudioWithConfig(baseConfig, { ...audioParams, model: 'm' }, { fetchImpl: rateFetch as unknown as typeof fetch })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toContain('HTTP 429')
      expect(r.error).toContain('rate limited by upstream')
    }
    const noBodyFetch = async () => {
      return { ok: false, status: 500, text: async () => { throw new Error('body gone') } } as unknown as Response
    }
    const r2 = await transcribeAudioWithConfig(baseConfig, { ...audioParams, model: 'm' }, { fetchImpl: noBodyFetch as unknown as typeof fetch })
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error).toContain('HTTP 500')
  })

  it('非 JSON 响应 / 缺 text 字段 → 诚实报错', async () => {
    const badJsonFetch = async () => {
      return { ok: true, json: async () => { throw new Error('bad json') }, text: async () => '' } as unknown as Response
    }
    const r = await transcribeAudioWithConfig(baseConfig, { ...audioParams, model: 'm' }, { fetchImpl: badJsonFetch as unknown as typeof fetch })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('not JSON')
    const noTextFetch = async () => {
      return { ok: true, json: async () => ({}), text: async () => '' } as unknown as Response
    }
    const r2 = await transcribeAudioWithConfig(baseConfig, { ...audioParams, model: 'm' }, { fetchImpl: noTextFetch as unknown as typeof fetch })
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error).toContain('has no text')
  })

  it('超时 → abort 转明确报错; 空 bytes 防御守卫', async () => {
    const slowFetch = (_url: unknown, init: unknown) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = (init as { signal: AbortSignal }).signal
        signal.addEventListener('abort', () => reject(new Error('aborted')))
      })
    }
    const r = await transcribeAudioWithConfig(baseConfig, { ...audioParams, model: 'm' }, { fetchImpl: slowFetch as unknown as typeof fetch, timeoutMs: 30 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('timed out after 30ms')
    const r2 = await transcribeAudioWithConfig(baseConfig, { bytes: new Uint8Array(0), fileName: 'a.opus', mime: 'audio/ogg', model: 'm' }, { fetchImpl: slowFetch as unknown as typeof fetch })
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error).toContain('bytes missing')
  })

  it('无 apiKey → 不发 Authorization 头(诚实缺位)', async () => {
    let sawAuth = false
    const fakeFetch = async (_url: unknown, init: unknown) => {
      sawAuth = 'Authorization' in (init as { headers: Record<string, string> }).headers
      return { ok: true, json: async () => ({ text: 'x' }), text: async () => '' } as unknown as Response
    }
    const r = await transcribeAudioWithConfig({ ...baseConfig, apiKey: '' }, { ...audioParams, model: 'm' }, { fetchImpl: fakeFetch as unknown as typeof fetch })
    expect(r.ok).toBe(true)
    expect(sawAuth).toBe(false)
  })
})

describe('inc-380: provider 转写面时长上限探测', () => {
  const okFetch = async () => {
    return { ok: true, json: async () => ({ text: 'x' }), text: async () => '' } as unknown as Response
  }

  it('超限 → 诚实拒绝, 错误消息与 CLI 面同构, 且不发请求(零浪费上传)', async () => {
    let called = false
    const fakeFetch = async () => {
      called = true
      return okFetch()
    }
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: fakeFetch as unknown as typeof fetch,
        maxDurationSeconds: 1200,
        // inc-386: 本例钉旧拒绝契约 → 显式关闭分块(零回归)
        chunkedUpload: false,
        probeImpl: async () => 2000_000,
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toBe('audio duration 2000s exceeds transcription cap 1200s')
    }
    expect(called).toBe(false)
  })

  it('限内 → 继续并发请求', async () => {
    let calls = 0
    const fakeFetch = async () => {
      calls += 1
      return okFetch()
    }
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: fakeFetch as unknown as typeof fetch,
        maxDurationSeconds: 1200,
        probeImpl: async () => 60_000,
      },
    )
    expect(r.ok).toBe(true)
    expect(calls).toBe(1)
  })

  it('探测返回 undefined → 继续并发请求(诚实缺位)', async () => {
    let calls = 0
    const fakeFetch = async () => {
      calls += 1
      return okFetch()
    }
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: fakeFetch as unknown as typeof fetch,
        maxDurationSeconds: 1200,
        probeImpl: async () => undefined,
      },
    )
    expect(r.ok).toBe(true)
    expect(calls).toBe(1)
  })

  it('探测 throw → 继续并发请求(缺位不阻塞主流程)', async () => {
    let calls = 0
    const fakeFetch = async () => {
      calls += 1
      return okFetch()
    }
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: fakeFetch as unknown as typeof fetch,
        maxDurationSeconds: 1200,
        probeImpl: async () => {
          throw new Error('probe down')
        },
      },
    )
    expect(r.ok).toBe(true)
    expect(calls).toBe(1)
  })

  it('maxDurationSeconds 未设 → 不探测(probeImpl 不调用), 请求正常发出', async () => {
    let calls = 0
    let probed = false
    const fakeFetch = async () => {
      calls += 1
      return okFetch()
    }
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: fakeFetch as unknown as typeof fetch,
        probeImpl: async () => {
          probed = true
          return 999_999_999
        },
      },
    )
    expect(r.ok).toBe(true)
    expect(calls).toBe(1)
    expect(probed).toBe(false)
  })

  it('空 bytes → bytes 守卫优先(不暂存不探测)', async () => {
    let probed = false
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(0), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxDurationSeconds: 1200,
        probeImpl: async () => {
          probed = true
          return 10
        },
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('bytes missing')
    expect(probed).toBe(false)
  })

  it('暂存清理: 超限拒绝与正常完成后暂存根目录无残留', async () => {
    const os = await import('node:os')
    const fsp = await import('node:fs/promises')
    const path = await import('node:path')
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'nw-inc380-staging-'))
    const r1 = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxDurationSeconds: 1200,
        // inc-386: 本例钉超限拒绝暂存契约 → 显式关闭分块(零回归)
        chunkedUpload: false,
        probeImpl: async () => 2000_000,
        stagingRoot: root,
      },
    )
    expect(r1.ok).toBe(false)
    const r2 = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        stagingRoot: root,
      },
    )
    expect(r2.ok).toBe(true)
    const entries = await fsp.readdir(root)
    expect(entries).toHaveLength(0)
    await fsp.rm(root, { recursive: true, force: true })
  })
})

describe('inc-381: provider 转写面字节大小守卫', () => {
  const okFetch = async () => {
    return { ok: true, json: async () => ({ text: 'x' }), text: async () => '' } as unknown as Response
  }

  it('超限 → 诚实拒绝, 错误消息精确字节, 且不发请求(零浪费上传)', async () => {
    let called = false
    const fakeFetch = async () => {
      called = true
      return okFetch()
    }
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: fakeFetch as unknown as typeof fetch,
        maxBytes: 1200,
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toBe('audio size 2000 bytes exceeds transcription cap 1200 bytes')
    }
    expect(called).toBe(false)
  })

  it('恰好等于上限 → 继续发送请求(边界不超限, 守卫不触发)', async () => {
    let calls = 0
    const fakeFetch = async () => {
      calls += 1
      return okFetch()
    }
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(1200), model: 'whisper-1' },
      {
        fetchImpl: fakeFetch as unknown as typeof fetch,
        maxBytes: 1200,
      },
    )
    expect(r.ok).toBe(true)
    expect(calls).toBe(1)
  })

  it('maxBytes 未设 → 无大小守卫, 请求正常发出', async () => {
    let calls = 0
    const fakeFetch = async () => {
      calls += 1
      return okFetch()
    }
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      { fetchImpl: fakeFetch as unknown as typeof fetch },
    )
    expect(r.ok).toBe(true)
    expect(calls).toBe(1)
  })

  it('maxBytes 为 0 或负数 → 视同未设(无大小守卫)', async () => {
    const r0 = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 0,
      },
    )
    expect(r0.ok).toBe(true)
    const r1 = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: -1,
      },
    )
    expect(r1.ok).toBe(true)
  })

  it('空 bytes → bytes 守卫优先(不触发大小拒绝)', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(0), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 10,
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('bytes missing')
  })

  it('大小守卫先于时长探测(超限零探测成本)', async () => {
    let probed = false
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1200,
        maxDurationSeconds: 1200,
        // inc-386: 本例钉大小守卫优先契约 → 显式关闭分块(零回归)
        chunkedUpload: false,
        probeImpl: async () => {
          probed = true
          return 10_000
        },
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('audio size 2000 bytes')
    expect(probed).toBe(false)
  })

  it('常量契约: AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES = 25 * 1024 * 1024', async () => {
    const mod = await import('../../electron/llm/AudioTranscription')
    expect(mod.AUDIO_TRANSCRIPTION_PROVIDER_MAX_BYTES).toBe(25 * 1024 * 1024)
  })
})

describe('inc-384: classifyTranscriptionFailure 端点错误分类', () => {
  it('format 类: Ollama/415/mime/decode 口径 → format', () => {
    expect(classifyTranscriptionFailure(400, '{"error":{"message":"Failed to load image or audio file"}}')).toBe('format')
    expect(classifyTranscriptionFailure(415, 'Unsupported media type')).toBe('format')
    expect(classifyTranscriptionFailure(400, 'invalid mime type for audio')).toBe('format')
    expect(classifyTranscriptionFailure(400, 'failed to decode audio stream')).toBe('format')
    expect(classifyTranscriptionFailure(422, 'unsupported audio container')).toBe('format')
  })

  it('窄短语纪律: Hermes#142624 response_format 协议错误 → other(不归 format)', () => {
    const hermesBody = 'Unsupported response_format "text". Only "json" and "verbose_json" are supported.'
    expect(classifyTranscriptionFailure(400, hermesBody)).toBe('other')
  })

  it('auth/rate/server/other 状态码优先', () => {
    expect(classifyTranscriptionFailure(401, 'invalid_api_key')).toBe('auth')
    expect(classifyTranscriptionFailure(403, 'forbidden')).toBe('auth')
    expect(classifyTranscriptionFailure(429, 'rate_limit_exceeded')).toBe('rate')
    expect(classifyTranscriptionFailure(500, 'server_error')).toBe('server')
    expect(classifyTranscriptionFailure(503, 'unavailable')).toBe('server')
    expect(classifyTranscriptionFailure(400, 'Invalid request')).toBe('other')
    expect(classifyTranscriptionFailure(404, 'not found')).toBe('other')
    expect(classifyTranscriptionFailure(400, '')).toBe('other')
  })
})

describe('inc-384: transcriptionFailureHint 可操作指导', () => {
  it('format: 归一未开 → 旋钮指导; 已开 → 查文档/服务端转换', () => {
    const off = transcriptionFailureHint('format', false)
    expect(off.includes('providerNormalizeFormat')).toBe(true)
    expect(off.includes('wav')).toBe(true)
    const on = transcriptionFailureHint('format', true)
    expect(on.includes('--convert')).toBe(true)
    expect(on.includes('providerNormalizeFormat')).toBe(false)
  })

  it('auth/rate 文案; server/other 空串(诚实缺位)', () => {
    expect(transcriptionFailureHint('auth', false).includes('API key')).toBe(true)
    expect(transcriptionFailureHint('rate', false).includes('rate limited')).toBe(true)
    expect(transcriptionFailureHint('server', false)).toBe('')
    expect(transcriptionFailureHint('other', false)).toBe('')
  })
})

describe('inc-384: transcribeAudioWithConfig 分类接线', () => {
  it('400 Ollama body → error 含格式指导(旋钮方向)', async () => {
    const fakeFetch = (async () => ({
      ok: false, status: 400, text: async () => 'Failed to load image or audio file', json: async () => ({}),
    })) as unknown as typeof fetch
    const res = await transcribeAudioWithConfig(baseConfig, { ...audioParams, model: 'whisper-1' }, { fetchImpl: fakeFetch })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('transcription HTTP 400')
    expect(res.error).toContain('Failed to load image or audio file')
    expect(res.error).toContain('providerNormalizeFormat')
  })

  it('400 + 归一已开 → 指导换形态(查文档/服务端转换)', async () => {
    const fakeFetch = (async () => ({
      ok: false, status: 400, text: async () => 'Failed to load image or audio file', json: async () => ({}),
    })) as unknown as typeof fetch
    const res = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: fakeFetch,
        normalizeFormat: 'wav',
        normalizeImpl: async (_in: string, out: string) => {
          const fsp = await import('node:fs/promises')
          await fsp.writeFile(out, new Uint8Array([1, 2, 3]))
        },
      },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('pre-normalization is enabled')
    expect(res.error).toContain('--convert')
  })

  it('401/429 → auth/rate 指导; 500 → 无指导后缀(诚实缺位)', async () => {
    const mk = (status: number, body: string) =>
      ((async () => ({ ok: false, status, text: async () => body, json: async () => ({}) })) as unknown as typeof fetch)
    const r401 = await transcribeAudioWithConfig(baseConfig, { ...audioParams, model: 'm' }, { fetchImpl: mk(401, 'invalid_api_key') })
    expect(r401.ok).toBe(false)
    expect(r401.error).toContain('API key')
    const r429 = await transcribeAudioWithConfig(baseConfig, { ...audioParams, model: 'm' }, { fetchImpl: mk(429, 'rate_limit_exceeded') })
    expect(r429.ok).toBe(false)
    expect(r429.error).toContain('rate limited')
    const r500 = await transcribeAudioWithConfig(baseConfig, { ...audioParams, model: 'm' }, { fetchImpl: mk(500, 'server_error') })
    expect(r500.ok).toBe(false)
    expect(r500.error).toBe('transcription HTTP 500: server_error')
  })
})

describe('inc-386: provider 转写面长语音分块上传', () => {
  const okFetch = async () => {
    return { ok: true, json: async () => ({ text: 'x' }), text: async () => '' } as unknown as Response
  }

  /** 假分段实现: 在 outputDir 内写入 count 个 segment-NNN.mp3 假段文件并返回路径 */
  const makeSegments = async (outputDir: string, count: number, byteLength = 8) => {
    const paths: string[] = []
    for (let i = 0; i < count; i += 1) {
      const p = path.join(outputDir, 'segment-' + String(i).padStart(3, '0') + '.mp3')
      await writeFile(p, new Uint8Array(byteLength).fill(65))
      paths.push(p)
    }
    return paths
  }

  it('大小超限 + 分块缺省启用 → 分段逐段转写空格拼接(zeroclaw 丢弃痛点正面解决)', async () => {
    const calls: string[] = []
    const fetchImpl = (async () => {
      calls.push('x')
      return { ok: true, json: async () => ({ text: 'seg' + String(calls.length) }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const seen: Array<{ segmentSeconds: number; format: string }> = []
    const segmentImpl = async (params: { inputPath: string; outputDir: string; segmentSeconds: number; format: string }) => {
      seen.push({ segmentSeconds: params.segmentSeconds, format: params.format })
      return makeSegments(params.outputDir, 2)
    }
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        segmentImpl,
      },
    )
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.content).toBe('seg1 seg2')
    expect(calls.length).toBe(2)
    expect(seen.length).toBe(1)
    expect(seen[0].format).toBe('mp3')
    // 0.8 安全系数公式: floor(1000 * 0.8 / (2000 bytes / 10s)) = floor(800/200) = 4
    expect(seen[0].segmentSeconds).toBe(4)
  })

  it('时长超限 + 分块缺省启用 → 分块成功(时长帽入 segmentSeconds 帽收敛)', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 1),
      },
    )
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.content).toBe('x')
  })

  it('chunkedUpload false → 时长超限旧拒绝文本逐字节不变(零回归)', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        chunkedUpload: false,
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe('audio duration 2s exceeds transcription cap 1s')
  })

  it('chunkedUpload false → 大小超限旧拒绝文本逐字节不变(零回归)', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1000,
        chunkedUpload: false,
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe('audio size 2000 bytes exceeds transcription cap 1000 bytes')
  })

  it('探测失败 + 大小超限 → 诚实拒绝(旧 size 拒绝文本, 分段需已知时长)', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => undefined,
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe('audio size 2000 bytes exceeds transcription cap 1000 bytes')
  })

  it('期望段数超帽 → ffmpeg 前拒绝(段数帽 30)', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxDurationSeconds: 60,
        probeImpl: async () => 3000_000,
        segmentImpl: async () => {
          throw new Error('must not segment')
        },
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe('audio requires ~50 chunks, exceeds chunk cap 30')
  })

  it('分段 throw → 诚实拒绝点名 segmentation', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        segmentImpl: async () => {
          throw new Error('boom')
        },
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('provider audio segmentation failed')
    if (!r.ok) expect(r.error).toContain('boom')
  })

  it('分段零段 → 拒绝 produced no segments', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        segmentImpl: async () => [],
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe('segmentation produced no segments')
  })

  it('逐段失败 → 整体诚实失败点名段号(segment i/n)', async () => {
    let n = 0
    const fetchImpl = (async () => {
      n += 1
      if (n === 2) {
        return { ok: false, status: 400, json: async () => ({}), text: async () => 'bad' } as unknown as Response
      }
      return { ok: true, json: async () => ({ text: 'seg' + String(n) }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 3),
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toBe('chunked transcription failed at segment 2/3: transcription HTTP 400: bad')
    }
  })

  it('空文本段贡献空串非失败(中段静音正常)', async () => {
    let n = 0
    const fetchImpl = (async () => {
      n += 1
      return { ok: true, json: async () => ({ text: n === 1 ? '' : '后' }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 2),
      },
    )
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.content).toBe(' 后')
  })

  it('全空文本 → 整体拒绝 produced no text', async () => {
    const fetchImpl = (async () => {
      return { ok: true, json: async () => ({ text: '' }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 2),
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe('chunked transcription produced no text')
  })

  it('逐段大小复检: 段越帽 → 拒绝点名 chunk i/n size', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 1, 1500),
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe('chunk 1/1 size 1500 bytes exceeds transcription cap 1000 bytes')
  })

  it('音频过密(大小帽推得 segmentSeconds <= 0) → 诚实拒绝', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 1000,
        segmentImpl: async () => {
          throw new Error('must not segment')
        },
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe('audio too dense for chunked upload under size cap')
  })

  it('归一旋钮 wav → 分块格式跟随(wav 段上传)', async () => {
    const seen: Array<{ format: string }> = []
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        normalizeFormat: 'wav',
        segmentImpl: async (params: { outputDir: string; format: string }) => {
          seen.push({ format: params.format })
          const p = path.join(params.outputDir, 'segment-000.wav')
          await writeFile(p, new Uint8Array(8).fill(66))
          return [p]
        },
      },
    )
    expect(r.ok).toBe(true)
    expect(seen.length).toBe(1)
    expect(seen[0].format).toBe('wav')
  })

  it('暂存确定性清理: 分块完成后 chunkStagingRoot 无残留', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc386-staging-'))
    try {
      const r = await transcribeAudioWithConfig(
        baseConfig,
        { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
        {
          fetchImpl: okFetch as unknown as typeof fetch,
          maxBytes: 1000,
          maxDurationSeconds: 1200,
          probeImpl: async () => 10_000,
          chunkStagingRoot: root,
          segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 2),
        },
      )
      expect(r.ok).toBe(true)
      const entries = await readdir(root)
      expect(entries).toHaveLength(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('inc-387: buildSilenceAlignedCutPoints VAD 切点构建纯函数', () => {
  it('无静音 → 精确目标 k * segmentSeconds', () => {
    expect(buildSilenceAlignedCutPoints([], 100, 30)).toEqual([30, 60, 90])
  })

  it('时长 <= segment 或非正 → 空数组(无需切点)', () => {
    expect(buildSilenceAlignedCutPoints([{ start: 5, end: 6 }], 20, 30)).toEqual([])
    expect(buildSilenceAlignedCutPoints([], 0, 30)).toEqual([])
    expect(buildSilenceAlignedCutPoints([], 100, 0)).toEqual([])
  })

  it('容差窗内取最近静音中点', () => {
    expect(buildSilenceAlignedCutPoints([{ start: 30, end: 32 }], 100, 30)).toEqual([31, 60, 90])
  })

  it('容差窗外 → 退精确目标', () => {
    expect(buildSilenceAlignedCutPoints([{ start: 0, end: 1 }], 100, 30)).toEqual([30, 60, 90])
  })

  it('单调性防御: 候选违 minGap 退精确目标, 仍违则跳过(segmentSeconds=1, minGap=1)', () => {
    const cuts = buildSilenceAlignedCutPoints([{ start: 0.6, end: 1.0 }], 10, 1)
    expect(cuts).toEqual([2, 4, 6, 8])
  })

  it('切点帽 PROVIDER_SEGMENT_MAX_CHUNKS - 1 = 29', () => {
    const cuts = buildSilenceAlignedCutPoints([], 59, 1)
    expect(cuts).toHaveLength(29)
    expect(cuts[0]).toBe(2)
    expect(cuts[28]).toBe(58)
  })
})

describe('inc-387: transcribeAudioWithConfig VAD 分段接线', () => {
  const okFetch = async () => {
    return { ok: true, json: async () => ({ text: 'x' }), text: async () => '' } as unknown as Response
  }

  const makeSegments = async (outputDir: string, count: number, byteLength = 8) => {
    const paths: string[] = []
    for (let i = 0; i < count; i += 1) {
      const p = path.join(outputDir, 'segment-' + String(i).padStart(3, '0') + '.mp3')
      await writeFile(p, new Uint8Array(byteLength).fill(65))
      paths.push(p)
    }
    return paths
  }

  it('vad + 静音中点对齐目标 → 切点分段(sliceImpl 收 cutPoints/totalSeconds/format)', async () => {
    let n = 0
    const fetchImpl = (async () => {
      n += 1
      return { ok: true, json: async () => ({ text: 'seg' + String(n) }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const seen: Array<{ cutPoints: number[]; totalSeconds: number; format: string }> = []
    const sliceImpl = async (params: { outputDir: string; cutPoints: number[]; totalSeconds: number; format: string }) => {
      seen.push({ cutPoints: params.cutPoints, totalSeconds: params.totalSeconds, format: params.format })
      return makeSegments(params.outputDir, 3)
    }
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        segmentMode: 'vad',
        silenceDetectImpl: async () => [{ start: 3.8, end: 4.2 }, { start: 7.9, end: 8.1 }],
        sliceImpl,
        segmentImpl: async () => {
          throw new Error('must not use time segmentation')
        },
      },
    )
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.content).toBe('seg1 seg2 seg3')
    expect(seen).toHaveLength(1)
    expect(seen[0].cutPoints).toEqual([4, 8])
    expect(seen[0].totalSeconds).toBe(10)
    expect(seen[0].format).toBe('mp3')
  })

  it('vad + 无静音 → 精确切点降级(sliceImpl 仍接管; 分块路径必有切点)', async () => {
    const seen: Array<{ cutPoints: number[]; totalSeconds: number }> = []
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        segmentMode: 'vad',
        silenceDetectImpl: async () => [],
        sliceImpl: async (params: { outputDir: string; cutPoints: number[]; totalSeconds: number }) => {
          seen.push({ cutPoints: params.cutPoints, totalSeconds: params.totalSeconds })
          return makeSegments(params.outputDir, 3)
        },
        segmentImpl: async () => {
          throw new Error('must not use time segmentation')
        },
      },
    )
    expect(r.ok).toBe(true)
    expect(seen).toEqual([{ cutPoints: [4, 8], totalSeconds: 10 }])
  })

  it('vad + 探测 throw → 诚实降级精确切点(sliceImpl 接管)', async () => {
    const seen: number[][] = []
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        segmentMode: 'vad',
        silenceDetectImpl: async () => {
          throw new Error('detect boom')
        },
        sliceImpl: async (params: { outputDir: string; cutPoints: number[] }) => {
          seen.push(params.cutPoints)
          return makeSegments(params.outputDir, 3)
        },
      },
    )
    expect(r.ok).toBe(true)
    expect(seen).toEqual([[4, 8]])
  })

  it('vad + 切点分段 throw → 诚实拒绝不回退(段文件已写)', async () => {
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        segmentMode: 'vad',
        silenceDetectImpl: async () => [{ start: 3.8, end: 4.2 }, { start: 7.9, end: 8.1 }],
        sliceImpl: async () => {
          throw new Error('slice boom')
        },
        segmentImpl: async () => {
          throw new Error('must not fallback')
        },
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('provider audio segmentation failed')
    if (!r.ok) expect(r.error).toContain('slice boom')
  })

  it('segmentMode time → 固定时长路径(VAD 缝不调用)', async () => {
    const seen: number[] = []
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl: okFetch as unknown as typeof fetch,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        segmentMode: 'time',
        silenceDetectImpl: async () => {
          throw new Error('must not detect')
        },
        sliceImpl: async () => {
          throw new Error('must not slice')
        },
        segmentImpl: async (params: { outputDir: string; segmentSeconds: number }) => {
          seen.push(params.segmentSeconds)
          return makeSegments(params.outputDir, 2)
        },
      },
    )
    expect(r.ok).toBe(true)
    expect(seen).toEqual([4])
  })
})

describe('inc-388: 分块转写部分结果披露面', () => {
  const makeSegments = async (outputDir: string, count: number, byteLength = 8) => {
    const paths: string[] = []
    for (let i = 0; i < count; i += 1) {
      const p = path.join(outputDir, 'segment-' + String(i).padStart(3, '0') + '.mp3')
      await writeFile(p, new Uint8Array(byteLength).fill(65))
      paths.push(p)
    }
    return paths
  }

  it('中段失败 → 已得文本随失败披露(partialContent)', async () => {
    let n = 0
    const fetchImpl = (async () => {
      n += 1
      if (n === 2) {
        return { ok: false, status: 400, json: async () => ({}), text: async () => 'bad' } as unknown as Response
      }
      return { ok: true, json: async () => ({ text: 'seg' + String(n) }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 3),
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toBe('chunked transcription failed at segment 2/3: transcription HTTP 400: bad')
      expect(r.partialContent).toBe('seg1')
    }
  })

  it('首段失败 → 无 partialContent(无所获, 诚实缺位)', async () => {
    const fetchImpl = (async () => {
      return { ok: false, status: 400, json: async () => ({}), text: async () => 'bad' } as unknown as Response
    }) as unknown as typeof fetch
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 2),
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.partialContent).toBeUndefined()
  })

  it('逐段大小复检失败 → 已得文本随失败披露', async () => {
    const fetchImpl = (async () => {
      return { ok: true, json: async () => ({ text: 'seg1' }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, bytes: new Uint8Array(2000), model: 'whisper-1' },
      {
        fetchImpl,
        maxBytes: 1000,
        maxDurationSeconds: 1200,
        probeImpl: async () => 10_000,
        segmentImpl: async (params: { outputDir: string }) => {
          const p0 = path.join(params.outputDir, 'segment-000.mp3')
          const p1 = path.join(params.outputDir, 'segment-001.mp3')
          await writeFile(p0, new Uint8Array(8).fill(65))
          await writeFile(p1, new Uint8Array(1500).fill(66))
          return [p0, p1]
        },
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toBe('chunk 2/2 size 1500 bytes exceeds transcription cap 1000 bytes')
      expect(r.partialContent).toBe('seg1')
    }
  })

  it('成功 → 无 partialContent(零回归钉死)', async () => {
    const fetchImpl = (async () => {
      return { ok: true, json: async () => ({ text: 'x' }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 2),
      },
    )
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.partialContent).toBeUndefined()
  })
})

describe('inc-392: buildChunkedContextPrompt 段间上下文纯函数', () => {
  it('空数组/非数组 → undefined(诚实缺位)', () => {
    expect(buildChunkedContextPrompt([])).toBeUndefined()
    expect(buildChunkedContextPrompt(null as unknown as string[])).toBeUndefined()
  })

  it('全空白 → undefined(无条件化上下文)', () => {
    expect(buildChunkedContextPrompt(['   ', ''])).toBeUndefined()
  })

  it('正常 → 空格 join 并 trim', () => {
    expect(buildChunkedContextPrompt(['hello', 'world'])).toBe('hello world')
  })

  it('超 200 字符 → 尾 200 截断(CHUNKED_CONTEXT_MAX_CHARS)', () => {
    const r = buildChunkedContextPrompt(['x'.repeat(300)])
    expect(r).toBeDefined()
    expect(r?.length).toBe(CHUNKED_CONTEXT_MAX_CHARS)
    expect(r).toBe('x'.repeat(CHUNKED_CONTEXT_MAX_CHARS))
  })

  it('末段空文本 → 自动回退更早非空段尾部', () => {
    expect(buildChunkedContextPrompt(['alpha', '', '  '])).toBe('alpha')
  })
})
describe('inc-392: buildTranscriptionForm prompt 可选字段', () => {
  const bytes = new Uint8Array([1, 2, 3, 4])
  const base = { bytes, fileName: 'a.opus', mime: 'audio/ogg', model: 'whisper-1' }

  it('仅 prompt → 含字段与值; 无 language 字段', () => {
    const form = buildTranscriptionForm({ ...base, prompt: 'prev tail' })
    const text = new TextDecoder().decode(form.body)
    expect(text).toContain('Content-Disposition: form-data; name=' + DQ + 'prompt' + DQ + CRLF + CRLF + 'prev tail' + CRLF)
    expect(text.includes('name=' + DQ + 'language' + DQ)).toBe(false)
  })

  it('language+prompt → 双字段, language 先 prompt 后', () => {
    const form = buildTranscriptionForm({ ...base, language: 'zh', prompt: 'prev tail' })
    const text = new TextDecoder().decode(form.body)
    const iLang = text.indexOf('name=' + DQ + 'language' + DQ)
    const iPrompt = text.indexOf('name=' + DQ + 'prompt' + DQ)
    expect(iLang).toBeGreaterThanOrEqual(0)
    expect(iPrompt).toBeGreaterThan(iLang)
  })

  it('缺省 → 无 prompt 字段(零回归)', () => {
    const text = new TextDecoder().decode(buildTranscriptionForm(base).body)
    expect(text.includes('name=' + DQ + 'prompt' + DQ)).toBe(false)
  })

  it('缺省 → 字节与既有形态逐位一致(inc-343 字节级确定性)', () => {
    const a = buildTranscriptionForm(base).body
    const b = buildTranscriptionForm({ ...base, language: '', prompt: '   ' }).body
    expect(a.length).toBe(b.length)
    for (let i = 0; i < a.length; i += 1) expect(a[i]).toBe(b[i])
  })
})

describe('inc-392: 分块转写循环段间上下文条件化', () => {
  const makeSegments = async (outputDir: string, count: number, byteLength = 8) => {
    const paths: string[] = []
    for (let i = 0; i < count; i += 1) {
      const p = path.join(outputDir, 'segment-' + String(i).padStart(3, '0') + '.mp3')
      await writeFile(p, new Uint8Array(byteLength).fill(65))
      paths.push(p)
    }
    return paths
  }
  const decoder = new TextDecoder()
  const promptOf = (bodyText: string): string | undefined => {
    const k = bodyText.indexOf('name=' + DQ + 'prompt' + DQ)
    if (k < 0) return undefined
    const v = bodyText.indexOf(CRLF + CRLF, k)
    if (v < 0) return undefined
    const rest = bodyText.slice(v + 4)
    const e = rest.indexOf(CRLF)
    return e >= 0 ? rest.slice(0, e) : rest
  }

  it('首段请求无 prompt(i = 0 恒无前文)', async () => {
    const bodies: string[] = []
    let n = 0
    const fetchImpl = (async (_url: unknown, init?: { body?: unknown }) => {
      const b = init && init.body
      bodies.push(typeof b === 'string' ? b : decoder.decode(b as Uint8Array))
      n += 1
      return { ok: true, json: async () => ({ text: 'seg' + String(n) }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 2),
      },
    )
    expect(r.ok).toBe(true)
    expect(bodies.length).toBe(2)
    expect(bodies[0].includes('name=' + DQ + 'prompt' + DQ)).toBe(false)
  })

  it('次段请求 prompt = 首段已得文本(前段尾部条件化)', async () => {
    const bodies: string[] = []
    let n = 0
    const fetchImpl = (async (_url: unknown, init?: { body?: unknown }) => {
      const b = init && init.body
      bodies.push(typeof b === 'string' ? b : decoder.decode(b as Uint8Array))
      n += 1
      return { ok: true, json: async () => ({ text: 'alpha' }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 2),
      },
    )
    expect(r.ok).toBe(true)
    expect(promptOf(bodies[1])).toBe('alpha')
  })

  it('三段 → 逐段累积尾部(第三段 prompt = 前两段 join)', async () => {
    const bodies: string[] = []
    let n = 0
    const texts = ['a', 'b', 'c']
    const fetchImpl = (async (_url: unknown, init?: { body?: unknown }) => {
      const b = init && init.body
      bodies.push(typeof b === 'string' ? b : decoder.decode(b as Uint8Array))
      n += 1
      return { ok: true, json: async () => ({ text: texts[n - 1] }), text: async () => '' } as unknown as Response
    }) as unknown as typeof fetch
    const r = await transcribeAudioWithConfig(
      baseConfig,
      { ...audioParams, model: 'whisper-1' },
      {
        fetchImpl,
        maxDurationSeconds: 1,
        probeImpl: async () => 2000,
        segmentImpl: async (params: { outputDir: string }) => makeSegments(params.outputDir, 3),
      },
    )
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.content).toBe('a b c')
    expect(promptOf(bodies[1])).toBe('a')
    expect(promptOf(bodies[2])).toBe('a b')
  })
})
