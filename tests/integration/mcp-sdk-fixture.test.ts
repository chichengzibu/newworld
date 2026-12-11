// @vitest-environment node
/**
 * SDK fixture suite: paginated discovery + elicitation + sampling.
 *
 * The fixture server is a purpose-built third-party MCP server written from
 * the @modelcontextprotocol/sdk low-level Server API (installed on demand
 * under `.tmp-mcp-matrix/`, intentionally NOT a repo dependency). It serves:
 *
 * - tools/list: 15 tools paged 5 per page (3 cursor rounds);
 * - resources/list: 6 resources paged 4 per page (2 cursor rounds);
 * - prompts/list: 2 prompts on a single page;
 * - fx-ask-user: a tool that calls server.elicitInput() against the client;
 * - fx-sample: a tool that calls server.createMessage() against the client.
 *
 * Through the production McpManager stack this proves:
 * - collectPaged walks nextCursor to exhaustion for tools/resources/prompts;
 * - an elicitation request from a real SDK server reaches the broker with a
 *   normalized schema and the accepted content flows back into the tool result;
 * - a sampling request from a real SDK server reaches the LLM client with the
 *   normalized messages and a budget-clamped maxTokens, and the sampled text
 *   flows back into the tool result.
 *
 * The elicitation broker and LlmClient are mocked to simulate an accepting
 * user and a deterministic model (headless runs would otherwise auto-cancel);
 * the no-UI cancel path has its own tests.
 *
 * Skips when the matrix directory or the SDK is absent.
 */
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { McpManager } from '../../electron/mcp/McpManager'

const repoRoot = path.resolve(__dirname, '..', '..')
const matrixDir = path.resolve(
  process.env.NW_MCP_THIRD_PARTY_DIR || path.join(repoRoot, '.tmp-mcp-matrix'),
)
const sdkServerEntry = path.join(
  matrixDir,
  'node_modules',
  '@modelcontextprotocol',
  'sdk',
  'dist',
  'esm',
  'server',
  'index.js',
)
const fixtureReady = existsSync(matrixDir) && existsSync(sdkServerEntry)
const fixturePath = path.join(matrixDir, 'nw-sdk-fixture.mjs')

const SERVER_NAME = 'matrix-sdk-fixture'

const elicitation = vi.hoisted(() => ({
  requests: [] as Array<{
    server: string
    message: string
    requestedSchema: {
      type: string
      properties: Record<string, { type?: string; title?: string }>
      required?: string[]
    }
  }>,
}))

vi.mock('../../electron/mcp/McpElicitationBroker', async importOriginal => {
  const actual = await importOriginal<typeof import('../../electron/mcp/McpElicitationBroker')>()
  return {
    ...actual,
    requestMcpElicitation: async (request: {
      server: string
      message: string
      requestedSchema: {
        type: string
        properties: Record<string, { type?: string; title?: string }>
        required?: string[]
      }
    }) => {
      elicitation.requests.push(request)
      return { action: 'accept' as const, content: { label: 'accepted-label' } }
    },
  }
})

const llm = vi.hoisted(() => ({
  requests: [] as Array<Record<string, unknown>>,
  response: {
    ok: true,
    content: 'sampled-from-mock',
    model: 'mock-model',
    provider: 'ollama',
    durationMs: 1,
    finishReason: 'stop',
  },
}))

vi.mock('../../electron/llm/LlmClient', () => ({
  LlmClient: {
    getInstance: () => ({
      chat: async (request: Record<string, unknown>) => {
        llm.requests.push(request)
        return llm.response
      },
    }),
  },
}))

// Plain-JS fixture source. Deliberately avoids template literals and
// backslashes so it can live inside a TS template string untouched.
const FIXTURE_SOURCE = `import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ListPromptsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

const PAGE_TOOLS = 5
const PAGE_RESOURCES = 4

const ALL_TOOLS = []
for (let i = 0; i < 12; i++) {
  ALL_TOOLS.push({
    name: 'fx-tool-' + i,
    description: 'generated tool ' + i,
    inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
  })
}
ALL_TOOLS.push({
  name: 'fx-echo',
  description: 'echo the input back',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
})
ALL_TOOLS.push({
  name: 'fx-ask-user',
  description: 'ask the user for a label via elicitation',
  inputSchema: { type: 'object', properties: {} },
})
ALL_TOOLS.push({
  name: 'fx-sample',
  description: 'ask the client to sample an LLM via sampling/createMessage',
  inputSchema: {
    type: 'object',
    properties: {
      maxTokens: { type: 'number' },
      text: { type: 'string' },
    },
  },
})

const ALL_RESOURCES = []
for (let i = 0; i < 6; i++) {
  ALL_RESOURCES.push({
    uri: 'fx://res/' + i,
    name: 'resource ' + i,
    mimeType: 'text/plain',
  })
}

const server = new Server(
  { name: 'nw-sdk-fixture', version: '0.0.0' },
  { capabilities: { tools: {}, resources: {}, prompts: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async request => {
  const cursor = Number((request.params && request.params.cursor) || 0)
  const page = ALL_TOOLS.slice(cursor, cursor + PAGE_TOOLS)
  const next = cursor + PAGE_TOOLS < ALL_TOOLS.length ? String(cursor + PAGE_TOOLS) : undefined
  return next === undefined ? { tools: page } : { tools: page, nextCursor: next }
})

server.setRequestHandler(ListResourcesRequestSchema, async request => {
  const cursor = Number((request.params && request.params.cursor) || 0)
  const page = ALL_RESOURCES.slice(cursor, cursor + PAGE_RESOURCES)
  const next = cursor + PAGE_RESOURCES < ALL_RESOURCES.length ? String(cursor + PAGE_RESOURCES) : undefined
  return next === undefined ? { resources: page } : { resources: page, nextCursor: next }
})

server.setRequestHandler(ListPromptsRequestSchema, async () => ({
  prompts: [
    { name: 'fx-prompt-a', description: 'prompt a' },
    { name: 'fx-prompt-b', description: 'prompt b' },
  ],
}))

server.setRequestHandler(CallToolRequestSchema, async request => {
  const name = request.params.name
  const args = request.params.arguments || {}
  if (name === 'fx-echo') {
    return { content: [{ type: 'text', text: 'echo:' + String(args.text || '') }] }
  }
  if (name === 'fx-ask-user') {
    const result = await server.elicitInput({
      message: 'What label should we use?',
      requestedSchema: {
        type: 'object',
        properties: { label: { type: 'string', title: 'Label' } },
        required: ['label'],
      },
    })
    if (result.action !== 'accept') {
      return { content: [{ type: 'text', text: 'elicit:' + result.action }] }
    }
    const label = (result.content && result.content.label) || ''
    return { content: [{ type: 'text', text: 'elicit:accept:' + String(label) }] }
  }
  if (name === 'fx-sample') {
    const requested = typeof args.maxTokens === 'number' ? args.maxTokens : 64
    const result = await server.createMessage({
      messages: [{ role: 'user', content: { type: 'text', text: String(args.text || 'sample please') } }],
      maxTokens: requested,
    })
    const text = (result.content && result.content.type === 'text') ? result.content.text : ''
    return {
      content: [{
        type: 'text',
        text: 'sampled:' + String(text) + ':model=' + String(result.model || ''),
      }],
    }
  }
  if (name && name.indexOf('fx-tool-') === 0) {
    return { content: [{ type: 'text', text: 'tool:' + name.slice('fx-tool-'.length) }] }
  }
  throw new Error('unknown tool ' + name)
})

const transport = new StdioServerTransport()
await server.connect(transport)
`

describe.skipIf(!fixtureReady)('MCP SDK fixture: paginated discovery + elicitation + sampling', () => {
  beforeAll(async () => {
    writeFileSync(fixturePath, FIXTURE_SOURCE, 'utf-8')
    const status = await McpManager.getInstance().startServer({
      name: SERVER_NAME,
      enabled: true,
      transport: 'stdio',
      command: process.execPath,
      args: [fixturePath],
      clientRoots: [matrixDir],
      clientCapabilities: {
        elicitation: { enabled: true },
        sampling: { enabled: true },
      },
      startupTimeoutMs: 30_000,
      callTimeoutMs: 30_000,
    })
    expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready' })
  }, 120_000)

  afterAll(async () => {
    await McpManager.getInstance().stopAll()
  })

  it('collects every paginated tool, resource and prompt', () => {
    const status = McpManager.getInstance().getStatus(SERVER_NAME)
    expect(status?.toolCount).toBe(15)
    expect(status?.resourceCount).toBe(6)
    expect(status?.promptCount).toBe(2)
  })

  it('runs a real elicitation round-trip and returns the accepted content', async () => {
    const result = await McpManager.getInstance().invoke({
      server: SERVER_NAME,
      toolName: 'fx-ask-user',
      args: {},
    })
    expect(result, result.error).toMatchObject({ success: true })
    expect(elicitation.requests).toHaveLength(1)
    const captured = elicitation.requests[0]
    expect(captured.server).toBe(SERVER_NAME)
    expect(captured.message).toContain('label')
    expect(captured.requestedSchema.type).toBe('object')
    expect(captured.requestedSchema.properties.label?.type).toBe('string')
    expect(captured.requestedSchema.required).toEqual(['label'])
    expect(JSON.stringify(result.result?.content ?? '')).toContain('accepted-label')
  }, 60_000)

  it('runs a real sampling round-trip through the LLM client', async () => {
    llm.requests.length = 0
    const result = await McpManager.getInstance().invoke({
      server: SERVER_NAME,
      toolName: 'fx-sample',
      args: { maxTokens: 64, text: 'hello sampler' },
    })
    expect(result, result.error).toMatchObject({ success: true })
    expect(llm.requests).toHaveLength(1)
    const sent = llm.requests[0] as {
      messages: Array<{ role: string; content: string }>
      maxTokens: number
    }
    expect(sent.messages[0]?.role).toBe('user')
    expect(sent.messages[0]?.content).toContain('hello sampler')
    expect(sent.maxTokens).toBe(64)
    const text = JSON.stringify(result.result?.content ?? '')
    expect(text).toContain('sampled-from-mock')
    expect(text).toContain('mock-model')
  }, 60_000)

  it('clamps an over-budget sampling request to the configured cap', async () => {
    llm.requests.length = 0
    const result = await McpManager.getInstance().invoke({
      server: SERVER_NAME,
      toolName: 'fx-sample',
      args: { maxTokens: 99999 },
    })
    expect(result, result.error).toMatchObject({ success: true })
    expect(llm.requests).toHaveLength(1)
    const sent = llm.requests[0] as { maxTokens: number }
    expect(sent.maxTokens).toBe(1024)
  }, 60_000)

  it('keeps serving other tools after the round-trips', async () => {
    const result = await McpManager.getInstance().invoke({
      server: SERVER_NAME,
      toolName: 'fx-echo',
      args: { text: 'paged-ok' },
    })
    expect(result, result.error).toMatchObject({ success: true })
    expect(JSON.stringify(result.result?.content ?? '')).toContain('paged-ok')
  }, 60_000)
})