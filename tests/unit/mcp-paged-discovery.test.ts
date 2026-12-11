// @vitest-environment node

import { describe, expect, it, vi } from 'vitest'
import { McpManager } from '../../electron/mcp/McpManager'
import type { McpTransport } from '../../electron/mcp/transport/McpTransport'

type CollectPaged = (
  transport: McpTransport,
  method: string,
  key: string,
  maxPages?: number,
  optional?: boolean,
) => Promise<unknown[] | null>

function collectPaged(): CollectPaged {
  const manager = McpManager.getInstance()
  return (manager as unknown as { collectPaged: CollectPaged }).collectPaged.bind(manager)
}

function success(result: Record<string, unknown>) {
  return { jsonrpc: '2.0' as const, id: 1, result }
}

function errorResponse(message: string) {
  return { jsonrpc: '2.0' as const, id: 1, error: { code: -32603, message } }
}

function fakeTransport(responses: Array<Record<string, unknown> | Error>) {
  const queue = [...responses]
  const request = vi.fn(async () => {
    const next = queue.shift()
    if (!next) throw new Error('unexpected extra request')
    if (next instanceof Error) throw next
    return next
  })
  return { request } as unknown as McpTransport
}

describe('McpManager.collectPaged', () => {
  it('follows nextCursor across pages and concatenates results', async () => {
    const transport = fakeTransport([
      success({ tools: [{ name: 'a' }], nextCursor: 'c1' }),
      success({ tools: [{ name: 'b' }, { name: 'c' }], nextCursor: 'c2' }),
      success({ tools: [{ name: 'd' }] }),
    ])
    const items = await collectPaged()(transport, 'tools/list', 'tools')
    expect(items).toEqual([{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }])
  })

  it('sends the cursor param only after the first page', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(success({ items: [{ id: 1 }], nextCursor: 'x' }))
      .mockResolvedValueOnce(success({ items: [{ id: 2 }] }))
    const transport = { request } as unknown as McpTransport
    const items = await collectPaged()(transport, 'resources/list', 'items')
    expect(items).toEqual([{ id: 1 }, { id: 2 }])
    expect(request).toHaveBeenNthCalledWith(1, 'resources/list', {})
    expect(request).toHaveBeenNthCalledWith(2, 'resources/list', { cursor: 'x' })
  })

  it('optional mode resolves null on JSON-RPC error', async () => {
    const transport = fakeTransport([errorResponse('nope')])
    const items = await collectPaged()(transport, 'prompts/list', 'prompts', 100, true)
    expect(items).toBeNull()
  })

  it('optional mode resolves null on transport throw', async () => {
    const transport = fakeTransport([new Error('boom')])
    const items = await collectPaged()(transport, 'prompts/list', 'prompts', 100, true)
    expect(items).toBeNull()
  })

  it('strict mode throws on JSON-RPC error and on transport throw', async () => {
    const paged = collectPaged()
    const rpcTransport = fakeTransport([errorResponse('bad')])
    await expect(paged(rpcTransport, 'tools/list', 'tools')).rejects.toThrow('tools/list error: bad')
    const throwTransport = fakeTransport([new Error('boom')])
    await expect(paged(throwTransport, 'tools/list', 'tools')).rejects.toThrow('boom')
  })

  it('returns an empty array when the key is missing or the page is empty', async () => {
    const paged = collectPaged()
    expect(await paged(fakeTransport([success({})]), 'tools/list', 'tools')).toEqual([])
    expect(await paged(fakeTransport([success({ tools: [] })]), 'tools/list', 'tools')).toEqual([])
  })

  it('stops at maxPages and returns the partial list', async () => {
    const transport = fakeTransport([
      success({ items: [{ id: 1 }], nextCursor: 'a' }),
      success({ items: [{ id: 2 }], nextCursor: 'b' }),
      success({ items: [{ id: 3 }], nextCursor: 'c' }),
    ])
    const items = await collectPaged()(transport, 'resources/list', 'items', 2)
    expect(items).toEqual([{ id: 1 }, { id: 2 }])
  })

  it('treats a non-string or empty nextCursor as end of pagination', async () => {
    const paged = collectPaged()
    expect(await paged(fakeTransport([success({ items: [{ id: 1 }], nextCursor: '' })]), 'resources/list', 'items')).toEqual([{ id: 1 }])
    expect(await paged(fakeTransport([success({ items: [{ id: 1 }], nextCursor: 42 })]), 'resources/list', 'items')).toEqual([{ id: 1 }])
  })
})