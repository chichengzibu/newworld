// @vitest-environment node
/**
 * Third-party MCP server compatibility matrix.
 *
 * Unlike the hand-rolled mock stdio/HTTP servers in the other MCP integration
 * tests, this suite drives the real `@modelcontextprotocol/server-everything`
 * reference server (official MCP SDK repo, installed on demand under
 * `.tmp-mcp-matrix/`) through the production McpManager stack: initialize,
 * tool discovery, real tool calls, resource listing/reading, resource
 * templates, prompts, and clean shutdown.
 *
 * The package is intentionally NOT a repo dependency (dependency-audit
 * surface stays unchanged). Install it with:
 *   mkdir .tmp-mcp-matrix && cd .tmp-mcp-matrix && npm init -y
 *   npm install @modelcontextprotocol/server-everything@2.4.1
 * The suite skips when the package is absent.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { McpManager } from '../../electron/mcp/McpManager'

const repoRoot = path.resolve(__dirname, '..', '..')
// 默认矩阵目录在仓库 .tmp-mcp-matrix/（gitignored）。AppContainer 下 node
// 解析主入口会 lstat 驱动器根目录，D: 这类受限 ACL 的数据盘会 EPERM；
// 此时用 NW_MCP_THIRD_PARTY_DIR 指向系统盘上的同版本副本即可复跑。
const thirdPartyMatrixDir = path.resolve(
  process.env.NW_MCP_THIRD_PARTY_DIR || path.join(repoRoot, '.tmp-mcp-matrix'),
)
const thirdPartyServerEntry = path.join(
  thirdPartyMatrixDir,
  'node_modules',
  '@modelcontextprotocol',
  'server-everything',
  'dist',
  'index.js',
)
const SERVER_NAME = 'third-party-everything'
// AppContainer 默认只授权应用自己的沙箱目录；第三方 server 的代码与依赖都
// 在矩阵目录下，必须通过 clientRoots 显式授权才能被 confine 后的子进程读到。

describe.skipIf(!existsSync(thirdPartyServerEntry))(
  'MCP third-party server compatibility (server-everything 2.4.1)',
  () => {
    beforeAll(async () => {
      const manager = McpManager.getInstance()
      const status = await manager.startServer({
        name: SERVER_NAME,
        enabled: true,
        transport: 'stdio',
        command: process.execPath,
        args: [thirdPartyServerEntry],
        clientRoots: [thirdPartyMatrixDir],
        startupTimeoutMs: 30_000,
        callTimeoutMs: 30_000,
      })
      expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready' })
    }, 120_000)

    afterAll(async () => {
      await McpManager.getInstance().stopAll()
    })

    it('initializes the real server and exposes its full tool surface', async () => {
      const manager = McpManager.getInstance()
      const status = manager.getStatus(SERVER_NAME)
      expect(status).toMatchObject({
        name: SERVER_NAME,
        state: 'ready',
        transport: 'stdio',
      })
      // pid 按设计不暴露（McpServerStatus.pid 恒为 null），不做断言。
      // server-everything 2.4.1 registers 16 tools; assert the floor plus
      // representative names instead of an exact list that drifts per version.
      expect(status?.toolCount).toBeGreaterThanOrEqual(15)

      const tools = (await manager.listAllTools()).filter(t => t.server === SERVER_NAME)
      expect(tools.map(t => t.name)).toEqual(expect.arrayContaining([
        'echo',
        'get-sum',
        'get-structured-content',
        'trigger-list-changed',
        'toggle-simulated-logging',
      ]))
      const echo = tools.find(t => t.name === 'echo')
      expect(echo?.inputSchema.properties.message).toMatchObject({ type: 'string' })
    })

    it('calls a real third-party tool and receives spec-shaped content', async () => {
      const manager = McpManager.getInstance()
      const result = await manager.invoke({
        server: SERVER_NAME,
        toolName: 'echo',
        args: { message: 'hello-third-party' },
      })
      expect(result, result.error).toMatchObject({ success: true })
      expect(result.result?.content).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'text',
            text: expect.stringContaining('Echo: hello-third-party'),
          }),
        ]),
      )
      expect(result.result?.isError).not.toBe(true)
    })

    it('lists and reads real resources, templates and prompts', async () => {
      const manager = McpManager.getInstance()
      const status = manager.getStatus(SERVER_NAME)
      expect(status?.resourceCount).toBeGreaterThanOrEqual(8)
      expect(status?.promptCount).toBeGreaterThanOrEqual(4)

      const resources = (await manager.listAllResources()).filter(r => r.server === SERVER_NAME)
      const uris = resources.map(r => r.uri)
      expect(uris).toContain('demo://resource/static/document/architecture.md')

      const read = await manager.readResource(
        SERVER_NAME,
        'demo://resource/static/document/architecture.md',
      )
      expect(read, read.success ? undefined : read.error).toMatchObject({ success: true })
      const content = read.result?.contents?.[0]
      expect(content).toBeTruthy()
      const textValue = 'text' in (content ?? {})
        ? String((content as { text?: string }).text)
        : ''
      expect(textValue.length).toBeGreaterThan(0)

      const templates = manager.listServerResources()[SERVER_NAME]?.templates ?? []
      expect(templates.map(t => t.uriTemplate)).toEqual(expect.arrayContaining([
        'demo://resource/dynamic/text/{resourceId}',
        'demo://resource/collection/by-category/{category}',
      ]))

      const prompts = (await manager.listAllPrompts()).filter(p => p.server === SERVER_NAME)
      expect(prompts.map(p => p.name)).toEqual(expect.arrayContaining([
        'simple-prompt',
        'args-prompt',
        'completable-prompt',
        'resource-prompt',
      ]))

      const prompt = await manager.getPrompt(SERVER_NAME, 'simple-prompt')
      expect(prompt, prompt.success ? undefined : prompt.error).toMatchObject({ success: true })
      expect(prompt.result?.messages.length).toBeGreaterThanOrEqual(1)
      expect(prompt.result?.messages[0]?.role).toBeTruthy()
    })

    it('stops the third-party server and clears its state', async () => {
      const manager = McpManager.getInstance()
      await manager.stopServer(SERVER_NAME)
      expect(manager.getStatus(SERVER_NAME)).toBeNull()
      const after = await manager.invoke({
        server: SERVER_NAME,
        toolName: 'echo',
        args: { message: 'after-stop' },
      })
      expect(after.success).toBe(false)
      expect(after.error).toContain('not running')
    })
  },
)