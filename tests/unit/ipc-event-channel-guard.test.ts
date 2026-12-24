/**
 * IPC 事件面桥接守卫(inc-141,P1-10 家族第三腿)。
 *
 * 分工:contract-guard 管请求/响应面(ipcRenderer.invoke ↔ ipcMain.handle,288 通道),
 * channel-registry 管通道元数据一致性,本守卫管事件面——
 *   · 渲染端订阅:ipcRenderer.on/once ↔ 主进程 *.webContents.send 广播
 *   · 渲染端单向发送:ipcRenderer.send ↔ 主进程 ipcMain.on/once 监听
 * 两个方向都断言:订阅必须有发射端、发射端必须有订阅者、发送必须有监听、监听必须有发送者。
 * 当前审计发现的死通道以显式清单冻结(待决策,与 handle 面死通道审计同批入账),
 * 清单条目若被修复(缺口消失)守卫同样报错——清单双向如实,不允许静默过期。
 * 动态发射(emitToRenderer 包装参数)限定白名单文件,且包装调用点的常量实参
 * 必须解析到既有发射 wire,防止动态面成为审计盲区。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { extname, join, relative, resolve } from 'node:path'
import * as ts from 'typescript'

const root = resolve(__dirname, '../..')
const electronRoot = join(root, 'electron')

/** 渲染端订阅但主进程无发射端(待决策:删除订阅或补发射端,处置与死通道审计同批)
 * (task:on-preview 曾在此列:inc-159 收口决策队列 #3——随损坏死通道簇整簇移除,
 *  缺口消失,按双向如实纪律从清单移除) */
const KNOWN_DEAD_SUBSCRIPTIONS = ['gateway:onLog']

/**
 * 主进程广播但渲染端无消费者(待决策)。
 * backup:restored 是 registry 如实记录的多窗口广播预留; navigate 是托盘「设置」菜单。
 * (shortcut:newConversation 曾在此列: inc-142 修复零效果缺陷——preload shortcut 命名空间
 * 订阅 + chat store 接线 createConversation,缺口消失,按双向如实纪律从清单移除)
 */
const KNOWN_DEAD_EMITTERS = ['backup:restored', 'navigate']

/**
 * 主进程监听但渲染端无发送者(待决策,如实入账)。
 * (open-devtools 曾在此列: inc-143 修复——命令palette「打开开发者工具」经 preload window.openDevTools
 *  发送 IpcChannels.OPEN_DEVTOOLS,缺口消失,按双向如实纪律从清单移除;机制保留供后续死监听入账)
 */
const KNOWN_DEAD_LISTENERS: string[] = []

/** 动态 send 白名单:包装方法参数 channel 由调用点以常量传入,调用点在下方案例逐一点检 */
const DYNAMIC_SEND_ALLOWLIST: Record<string, string> = {
  'electron/browser/BrowserSession.ts': 'emitToRenderer 包装,调用点传 BROWSER_PANEL_* 常量',
  'electron/browser/CdpBrowserSession.ts': 'emitToRenderer 包装,调用点传 BROWSER_PANEL_* 常量',
}

interface SourceFile {
  path: string
  rel: string
  ast: ts.SourceFile
}

function sourceFiles(dir: string): SourceFile[] {
  const files: SourceFile[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) {
      files.push(...sourceFiles(path))
      continue
    }
    if (extname(name) !== '.ts' || name.endsWith('.d.ts')) continue
    files.push({
      path,
      rel: relative(root, path).replaceAll('\\', '/'),
      ast: ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS),
    })
  }
  return files
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression
  }
  return current
}

const files = sourceFiles(electronRoot)

// ---------- 常量解析(字符串常量 + 对象常量表,与 contract guard 同机制) ----------

const stringConstants = new Map<string, string>()
const objectConstants = new Map<string, Map<string, string>>()

for (const file of files) {
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const initializer = unwrapExpression(node.initializer)
      if (ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer)) {
        stringConstants.set(node.name.text, initializer.text)
      } else if (ts.isObjectLiteralExpression(initializer)) {
        const entries = new Map<string, string>()
        for (const property of initializer.properties) {
          if (!ts.isPropertyAssignment(property)) continue
          if (!ts.isIdentifier(property.name) && !ts.isStringLiteral(property.name)) continue
          const value = unwrapExpression(property.initializer)
          if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) {
            entries.set(property.name.text, value.text)
          }
        }
        objectConstants.set(node.name.text, entries)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file.ast)
}

function resolveChannel(expression: ts.Expression): string | undefined {
  const current = unwrapExpression(expression)
  if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) return current.text
  if (ts.isIdentifier(current)) return stringConstants.get(current.text)
  if (ts.isPropertyAccessExpression(current) && ts.isIdentifier(current.expression)) {
    return objectConstants.get(current.expression.text)?.get(current.name.text)
  }
  if (
    ts.isElementAccessExpression(current) &&
    ts.isIdentifier(current.expression) &&
    current.argumentExpression &&
    ts.isStringLiteral(current.argumentExpression)
  ) {
    return objectConstants.get(current.expression.text)?.get(current.argumentExpression.text)
  }
  return undefined
}

// ---------- 事件面采集 ----------

const subscribes = new Map<string, string[]>() // 渲染端 ipcRenderer.on/once
const rendererSends = new Map<string, string[]>() // 渲染端 ipcRenderer.send/sendSync
const emitters = new Map<string, string[]>() // 主进程 *.webContents/sender.send/sendSync
const mainListeners = new Map<string, string[]>() // 主进程 ipcMain.on/once(含 as any 断言)
const dynamicSites: Array<{ where: string; method: string; arg: string }> = []

function record(map: Map<string, string[]>, wire: string, where: string): void {
  const list = map.get(wire) ?? []
  list.push(where)
  map.set(wire, list)
}

for (const file of files) {
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const firstArg = node.arguments[0]
      if (ts.isPropertyAccessExpression(callee) && firstArg) {
        const rawObj = callee.expression.getText()
        const method = callee.name.text
        const obj = unwrapExpression(callee.expression)
        const isRenderer = ts.isIdentifier(obj) && obj.text === 'ipcRenderer'
        const isIpcMain = ts.isIdentifier(obj) && obj.text === 'ipcMain'
        const isWebContentsSend = !isRenderer && /webContents|sender/.test(rawObj) && (method === 'send' || method === 'sendSync')
        if (isRenderer && (method === 'on' || method === 'once')) {
          const wire = resolveChannel(firstArg)
          if (wire) record(subscribes, wire, file.rel)
          else dynamicSites.push({ where: file.rel, method: `ipcRenderer.${method}`, arg: firstArg.getText() })
        } else if (isRenderer && (method === 'send' || method === 'sendSync')) {
          const wire = resolveChannel(firstArg)
          if (wire) record(rendererSends, wire, file.rel)
          else dynamicSites.push({ where: file.rel, method: `ipcRenderer.${method}`, arg: firstArg.getText() })
        } else if (isWebContentsSend) {
          const wire = resolveChannel(firstArg)
          if (wire) record(emitters, wire, `${file.rel} (${rawObj}.${method})`)
          else dynamicSites.push({ where: file.rel, method: `${rawObj}.${method}`, arg: firstArg.getText() })
        } else if (isIpcMain && (method === 'on' || method === 'once')) {
          const wire = resolveChannel(firstArg)
          if (wire) record(mainListeners, wire, file.rel)
          else dynamicSites.push({ where: file.rel, method: `ipcMain.${method}`, arg: firstArg.getText() })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file.ast)
}

// ---------- 动态发射白名单点检:包装调用点的常量实参必须解析到既有发射 wire ----------

const wrapperWires = new Map<string, string[]>() // wire -> 调用点
for (const rel of Object.keys(DYNAMIC_SEND_ALLOWLIST)) {
  const file = files.find((f) => f.rel === rel)
  if (!file) continue
  const visitWrapper = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'emitToRenderer' &&
      node.arguments.length > 0
    ) {
      const wire = resolveChannel(node.arguments[0])
      if (wire) record(wrapperWires, wire, rel)
    }
    ts.forEachChild(node, visitWrapper)
  }
  visitWrapper(file.ast)
}

// ---------- registry handler 通道(交集断言用) ----------

const registryFile = files.find((f) => f.rel === 'electron/ipc/channelRegistry.ts')
const registryWires = new Set<string>()
if (registryFile) {
  const visitRegistry = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text.endsWith('Channels') &&
      node.initializer
    ) {
      const init = unwrapExpression(node.initializer)
      if (ts.isObjectLiteralExpression(init)) {
        for (const property of init.properties) {
          if (ts.isPropertyAssignment(property)) {
            const value = unwrapExpression(property.initializer)
            if (ts.isStringLiteral(value)) registryWires.add(value.text)
          }
        }
      }
    }
    ts.forEachChild(node, visitRegistry)
  }
  visitRegistry(registryFile.ast)
}

describe('IPC 事件面桥接守卫', () => {
  it('动态 send 站点限定在白名单文件内(动态面不得成为审计盲区)', () => {
    const outside = dynamicSites.filter((site) => !(site.where in DYNAMIC_SEND_ALLOWLIST))
    expect(outside, `白名单外的动态事件站点:${JSON.stringify(outside)}`).toEqual([])
  })

  it('动态包装(emitToRenderer)的调用点实参全部解析到既有发射 wire', () => {
    const unknown = [...wrapperWires.keys()].filter((wire) => !emitters.has(wire))
    expect(unknown, `emitToRenderer 调用点出现了未在其他处发射的 wire:${unknown.join(', ')}`).toEqual([])
    expect(wrapperWires.size).toBeGreaterThan(0)
  })

  it('渲染端订阅必须有主进程发射端(缺口仅限如实清单,且清单条目必须仍是真缺口)', () => {
    const gaps = [...subscribes.keys()].filter((wire) => !emitters.has(wire)).sort()
    expect(gaps).toEqual([...KNOWN_DEAD_SUBSCRIPTIONS].sort())
  })

  it('渲染端单向发送必须有主进程 ipcMain.on/once 监听', () => {
    const gaps = [...rendererSends.keys()].filter((wire) => !mainListeners.has(wire)).sort()
    expect(gaps, `preload send 无主进程监听:${gaps.join(', ')}`).toEqual([])
  })

  it('主进程发射必须有渲染端订阅(缺口仅限如实清单,且清单条目必须仍是真缺口)', () => {
    const gaps = [...emitters.keys()].filter((wire) => !subscribes.has(wire)).sort()
    expect(gaps).toEqual([...KNOWN_DEAD_EMITTERS].sort())
  })

  it('主进程监听必须有渲染端发送(缺口仅限如实清单,且清单条目必须仍是真缺口)', () => {
    const gaps = [...mainListeners.keys()].filter((wire) => !rendererSends.has(wire)).sort()
    expect(gaps).toEqual([...KNOWN_DEAD_LISTENERS].sort())
  })

  it('事件 wire 与 registry handler wire 不得共用(请求/响应面与事件面语义分离)', () => {
    const eventWires = new Set([...subscribes.keys(), ...rendererSends.keys(), ...emitters.keys()])
    const overlap = [...eventWires].filter((wire) => registryWires.has(wire)).sort()
    expect(overlap, `事件与 handler 共用 wire:${overlap.join(', ')}`).toEqual([])
    // registry 通道总数金丝雀:301→299(inc-159 收口决策队列 #3,移除 task:executeTool/
    // task:confirm-preview 两个损坏死通道)→287(inc-162 零消费者审计,移除 12 个零消费通道)→288(inc-165 新增 file:extract-office,office 附件内容提取,有真实渲染端消费者)→290(inc-169 新增 app:isAutoLaunch/app:setAutoLaunch,开机自启开关接线,有真实渲染端消费者)→292(inc-239 新增 channel:send-failure-ledger/channel:send-failure-resend,死信台账检视/重投,有真实渲染端消费者)→293(inc-240 新增 channel:send-guard-state,失败冷却态可视化,有真实渲染端消费者)→294(inc-287 新增 channel:thread-ownership-list,bot 线程所有权展示面,有真实渲染端消费者)→295(inc-294 新增 channel:message-react,消息反应操作面,有真实渲染端消费者)→296(inc-295 新增 channel:allowed-reactions,会话允许反应预取,有真实渲染端消费者)→297(inc-299 新增 channel:message-reactions,消息反应读取面,有真实渲染端消费者)→298(inc-301 新增 channel:reaction-remove-own,移除本 bot 全部反应,有真实渲染端消费者)→299(inc-302 新增 channel:message-action,消息动作面,有真实渲染端消费者)→300(inc-306 新增 channel:pinned-messages,置顶存量盘点,有真实渲染端消费者)→301(inc-307 新增 channel:reaction-events,入站反应事件留痕,有真实渲染端消费者)→302(inc-316 新增 channel:pin-events,入站置顶事件留痕,有真实渲染端消费者)→303(inc-323 新增 channel:read-inbound-media,入站媒体内联预览,有真实渲染端消费者)→304(inc-327 新增 channel:attach-delivery-ledger,附件投递台账可见面,有真实渲染端消费者)→305(inc-328 新增 channel:attach-delivery-resubmit,附件重投面,有真实渲染端消费者)→306(inc-332 新增 channel:attach-retry-status,附件自动重试观测面,有真实渲染端消费者)→307(inc-338 新增 channel:event-history,EventBus 历史面观测面,有真实渲染端消费者)。
    // 通道集变化时须在此同步确认,防无声漂移。
    // inc-347 新增 nova:audio:cli:diagnose, 音频 CLI 诊断暴露面(Settings 诊断按钮), 有真实渲染端消费者: 307→308。
    // inc-348 新增 nova:audio:cli:startup, 启动音频 CLI 自动诊断拉取面(Settings 启动警示行), 有真实渲染端消费者: 308→309。
    // inc-352 新增 app:recovery:request-safe-mode, 用户主动安全模式请求接线(设置页「重启到安全模式」行), 有真实渲染端消费者: 309→310。
    // inc-355 新增 nova:audio:cli:history, 诊断历史对比面读取侧(设置页历史时间线 +
    // 相邻条目比较), 有真实渲染端消费者: 310→311。
    // inc-358 新增 nova:audio:cli:history:export, 诊断历史导出面(设置页历史块导出按钮), 有真实渲染端消费者: 311->312。
    // inc-370 新增 nova:audio:cli:history:import, 诊断历史导入面(设置页历史块导入按钮, 导出对称面), 有真实渲染端消费者: 312->313。
    // inc-372 新增 app:recovery:cancel-safe-mode, 安全模式请求取消面(设置页取消按钮, 挂起请求可撤销), 有真实渲染端消费者: 313->314。
    // inc-374 新增 config:clearDialogMemory, 对话框记忆清除面(设置页清除按钮, MRU 专用清除入口), 有真实渲染端消费者: 314->315。
    // inc-413 新增 hooks:list/hooks:setEnabled/hooks:add/hooks:update/hooks:remove/hooks:test, 用户级生命周期 hooks 管理面(设置页 Hook 面板, 规则增删改查/总开关与逐条启用/试运行), 有真实渲染端消费者: 315->321。
    // inc-416 新增 mcpExposure:status/mcpExposure:setEnabled, MCP 暴露开关管理面(默认关闭,设置页 MCP 页签面板消费), 321->323。
    // inc-429 新增 schedule:notifications:list, 调度通知意图环形缓冲读取面(e2e 探针 + 渲染端角标/横幅/浮面同源), 有真实渲染端消费者: 323->324。
    // inc-430 新增 chat:checkpoints:list, 会话检查点摘要读取面(回退/分叉 UX 数据源), 有真实渲染端消费者: 324->325。
    // inc-439 独立搜索页退役, nova:search 移除(联网搜索收敛为 ChatInput 工具条开关, 唯一入口): 325->324。
    expect(registryWires.size).toBe(324)
  })

  it('扫描规模下限(防扫描器损坏导致假通过)', () => {
    expect(emitters.size).toBeGreaterThanOrEqual(20)
    expect(subscribes.size).toBeGreaterThanOrEqual(20)
    expect(rendererSends.size).toBeGreaterThanOrEqual(1)
    expect(mainListeners.size).toBeGreaterThanOrEqual(1)
  })
})
