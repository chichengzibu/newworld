// @vitest-environment node
/**
 * Third-party MCP server compatibility matrix — 第 5 个真实 server 样本:time-mcp 1.0.6。
 *
 * 与 server-everything(SDK 2.x)不同,time-mcp 走 @modelcontextprotocol/sdk ^1.25
 * + zod/v4 旧一代协议栈,并且启动时向 stdout 写入一行违规 banner
 * ("Starting Time MCP server...")——本套件同时验证:
 * - SDK 1.x server 经生产 McpManager/StdioTransport 完整 initialize + tools/list;
 * - stdout 噪声行被畸形消息容错吸收(计数告警,不触发协议失败);
 * - 确定性工具调用真实往返(闰年天数 / Asia/Shanghai→UTC 换算 / UTC 时间戳 /
 *   ISO 周 / 当日时间形状);
 * - tools-only 能力面(resources/prompts 为空)如实反映;
 * - stopServer 后状态清理与失败关闭。
 *
 * The package is intentionally NOT a repo dependency (dependency-audit
 * surface stays unchanged). Install it with:
 *   cd .tmp-mcp-matrix && npm install time-mcp@1.0.6
 * The suite skips when the package is absent.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { McpManager } from '../../electron/mcp/McpManager'

const repoRoot = path.resolve(__dirname, '..', '..')
// 默认矩阵目录在仓库 .tmp-mcp-matrix/（gitignored）。AppContainer 下 node
// 解析主入口会 lstat 驱动器根目录，受限 ACL 数据盘会 EPERM；
// 此时用 NW_MCP_THIRD_PARTY_DIR 指向系统盘上的同版本副本即可复跑。
const thirdPartyMatrixDir = path.resolve(
  process.env.NW_MCP_THIRD_PARTY_DIR || path.join(repoRoot, '.tmp-mcp-matrix'),
)
// time-mcp 不在 @modelcontextprotocol scope 下,入口路径与其余矩阵 server 不同。
const timeServerEntry = path.join(
  thirdPartyMatrixDir,
  'node_modules',
  'time-mcp',
  'dist',
  'index.js',
)
const SERVER_NAME = 'third-party-time'

// 1.0.6 固定 6 工具(钉版安装,名称集合稳定)
const TOOL_NAMES = [
  'current_time',
  'relative_time',
  'days_in_month',
  'get_timestamp',
  'convert_time',
  'get_week_year',
]

function textOf(result: any): string {
  const content = result?.result?.content
  expect(Array.isArray(content), JSON.stringify(result)).toBe(true)
  const first = content[0]
  expect(first?.type).toBe('text')
  return String(first?.text ?? '')
}

describe.skipIf(!existsSync(timeServerEntry))(
  'MCP third-party server compatibility (time-mcp 1.0.6, SDK 1.x + zod v4)',
  () => {
    beforeAll(async () => {
      const manager = McpManager.getInstance()
      const status = await manager.startServer({
        name: SERVER_NAME,
        enabled: true,
        transport: 'stdio',
        command: process.execPath,
        args: [timeServerEntry],
        clientRoots: [thirdPartyMatrixDir],
        startupTimeoutMs: 30_000,
        callTimeoutMs: 30_000,
      })
      // server 启动横幅写在 stdout(违反 spec)——ready 即证明噪声行被容错吸收
      expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready' })
    }, 120_000)

    afterAll(async () => {
      await McpManager.getInstance().stopAll()
    })

    it('initializes the SDK 1.x server and exposes exactly its 6-tool surface', async () => {
      const manager = McpManager.getInstance()
      const status = manager.getStatus(SERVER_NAME)
      expect(status).toMatchObject({
        name: SERVER_NAME,
        state: 'ready',
        transport: 'stdio',
      })
      expect(status?.toolCount).toBe(6)

      const tools = (await manager.listAllTools()).filter(t => t.server === SERVER_NAME)
      expect(tools.map(t => t.name).sort()).toEqual([...TOOL_NAMES].sort())
      const convert = tools.find(t => t.name === 'convert_time')
      expect(convert?.inputSchema.properties.sourceTimezone).toMatchObject({ type: 'string' })
      expect(convert?.inputSchema.properties.targetTimezone).toMatchObject({ type: 'string' })
      expect(convert?.inputSchema.properties.time).toMatchObject({ type: 'string' })
    })

    it('leap-year days_in_month round-trips deterministically', async () => {
      const result = await McpManager.getInstance().invoke({
        server: SERVER_NAME,
        toolName: 'days_in_month',
        args: { date: '2024-02-15' },
      })
      expect(result, result.error).toMatchObject({ success: true })
      expect(result.result?.isError).not.toBe(true)
      expect(textOf(result)).toBe('The number of days in month is 29.')
    })

    it('Asia/Shanghai → UTC convert_time round-trips deterministically', async () => {
      const result = await McpManager.getInstance().invoke({
        server: SERVER_NAME,
        toolName: 'convert_time',
        args: {
          sourceTimezone: 'Asia/Shanghai',
          targetTimezone: 'UTC',
          time: '2025-03-23 12:30:00',
        },
      })
      expect(result, result.error).toMatchObject({ success: true })
      expect(textOf(result)).toBe(
        'Current time in Asia/Shanghai is 2025-03-23 12:30:00, and the time in UTC is 2025-03-23 04:30:00. The time difference is -8 hours.',
      )
    })

    it('get_timestamp parses the given instant as UTC', async () => {
      const expected = Date.UTC(2025, 2, 23, 4, 30, 0)
      const result = await McpManager.getInstance().invoke({
        server: SERVER_NAME,
        toolName: 'get_timestamp',
        args: { time: '2025-03-23 04:30:00.000' },
      })
      expect(result, result.error).toMatchObject({ success: true })
      expect(textOf(result)).toContain(`${expected} ms`)
    })

    it('get_week_year reports the ISO week for a fixed date', async () => {
      const result = await McpManager.getInstance().invoke({
        server: SERVER_NAME,
        toolName: 'get_week_year',
        args: { date: '2025-03-23' },
      })
      expect(result, result.error).toMatchObject({ success: true })
      // 2025-03-23 是 ISO 周 12 的周日;week 值随 locale 周起始日变化,只钉 isoWeek
      expect(textOf(result)).toContain('isoWeek of the year is 12')
    })

    it('current_time honors format and IANA timezone arguments (shape)', async () => {
      const result = await McpManager.getInstance().invoke({
        server: SERVER_NAME,
        toolName: 'current_time',
        args: { format: 'YYYY-MM-DD', timezone: 'Asia/Shanghai' },
      })
      expect(result, result.error).toMatchObject({ success: true })
      expect(textOf(result)).toMatch(
        /^Current UTC time is \d{4}-\d{2}-\d{2}, and the time in Asia\/Shanghai is \d{4}-\d{2}-\d{2}\.$/,
      )
    })

    it('tools-only capability surface is reflected honestly (no resources/prompts)', async () => {
      const manager = McpManager.getInstance()
      const resources = (await manager.listAllResources()).filter(r => r.server === SERVER_NAME)
      expect(resources).toHaveLength(0)
      const prompts = (await manager.listAllPrompts()).filter(p => p.server === SERVER_NAME)
      expect(prompts).toHaveLength(0)
    })

    it('stops the third-party server and clears its state', async () => {
      const manager = McpManager.getInstance()
      await manager.stopServer(SERVER_NAME)
      expect(manager.getStatus(SERVER_NAME)).toBeNull()
      const after = await manager.invoke({
        server: SERVER_NAME,
        toolName: 'current_time',
        args: {},
      })
      expect(after.success).toBe(false)
      expect(after.error).toContain('not running')
    })
  },
)
