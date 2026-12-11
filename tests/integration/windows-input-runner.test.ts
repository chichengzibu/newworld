// @vitest-environment node
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { compileWindowsInputRunner } from '../../scripts/build-win-input-runner.mjs'
import { resolveBuildArtifact } from '../../scripts/lib/build-artifacts.mjs'
import { WindowsInputController } from '../../electron/computeruse/WindowsInputController'

const RUNS_ON_WINDOWS = process.platform === 'win32'
const REPO_ROOT = path.resolve(__dirname, '..', '..')

function resolvePackagedInputRunner(): string | null {
  const candidates = [
    resolveBuildArtifact(REPO_ROOT, path.join('win-unpacked', 'resources', 'resources', 'win-input-runner.exe')).path,
    path.join(REPO_ROOT, 'release', 'win-unpacked', 'resources', 'resources', 'win-input-runner.exe'),
  ]
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  return null
}

const PACKAGED_INPUT_RUNNER = RUNS_ON_WINDOWS ? resolvePackagedInputRunner() : null

describe.skipIf(!RUNS_ON_WINDOWS)('WindowsInputRunner integration', () => {
  let targetProcess: ChildProcessWithoutNullStreams | null = null
  let tempDir = ''

  afterEach(() => {
    if (targetProcess && !targetProcess.killed) {
      targetProcess.kill()
    }
    targetProcess = null
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true })
      tempDir = ''
    }
  })

  it('types into a real foreground WinForms textbox and preserves the target binding', async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-input-runner-'))
    const runnerPath = path.join(tempDir, 'win-input-runner.exe')
    compileWindowsInputRunner({ outputPath: runnerPath })

    if (!supportsSingleMonitor(runnerPath)) return

    const target = writeTextboxTarget(tempDir, 'input-target.ps1')
    targetProcess = launchTextboxTarget(target.scriptPath)
    await waitForFile(target.readyPath, 10_000)
    await delay(350)

    const controller = new WindowsInputController({
      platform: 'win32',
      runnerPath,
    })
    const text = `NW_INPUT_${Date.now()}`
    const plan = await controller.prepare({ kind: 'type', text })
    expect(plan.target.processName.toLowerCase()).toContain('powershell')
    const result = await controller.execute(plan, undefined, plan.createdAt)
    expect(result, result.error).toMatchObject({ ok: true, executed: true })

    fs.writeFileSync(target.stopPath, 'stop', 'utf8')
    await waitForFile(target.resultPath, 5000)
    expect(fs.readFileSync(target.resultPath, 'utf8')).toBe(text)
  }, 30_000)

  it('rejects the approved action when the same window title changes before execution', async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-input-title-'))
    const runnerPath = path.join(tempDir, 'win-input-runner.exe')
    compileWindowsInputRunner({ outputPath: runnerPath })

    if (!supportsSingleMonitor(runnerPath)) return

    const target = writeTextboxTarget(tempDir, 'input-title-target.ps1')
    targetProcess = launchTextboxTarget(target.scriptPath)
    await waitForFile(target.readyPath, 10_000)
    await delay(350)

    const controller = new WindowsInputController({
      platform: 'win32',
      runnerPath,
    })
    const plan = await controller.prepare({ kind: 'type', text: 'SHOULD_NOT_APPEAR' })
    fs.writeFileSync(target.changeTitlePath, 'change', 'utf8')
    await delay(350)

    const result = await controller.execute(plan, undefined, plan.createdAt)
    expect(result).toMatchObject({
      ok: false,
      executed: false,
      code: 'TARGET_TITLE_CHANGED',
    })

    fs.writeFileSync(target.stopPath, 'stop', 'utf8')
    await waitForFile(target.resultPath, 5000)
    expect(fs.readFileSync(target.resultPath, 'utf8')).toBe('')
  }, 30_000)

  it('refuses text and key actions when a real foreground window focuses a password box', async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-input-password-'))
    const runnerPath = path.join(tempDir, 'win-input-runner.exe')
    compileWindowsInputRunner({ outputPath: runnerPath })

    if (!supportsSingleMonitor(runnerPath)) return

    const target = writePasswordBoxTarget(tempDir, 'input-password-target.ps1')
    targetProcess = launchTextboxTarget(target.scriptPath)
    await waitForFile(target.readyPath, 10_000)
    await delay(350)

    // 真实 helper 必须在 inspect 中识别出 ES_PASSWORD 焦点
    const inspectOut = spawnSync(runnerPath, ['--inspect'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
    expect(inspectOut.status, inspectOut.stderr || inspectOut.stdout).toBe(0)
    const inspectFields = parseInspectFields(inspectOut.stdout)
    expect(inspectFields.focusPasswordField, 'password box must be detected at inspect time').toBe('1')

    const controller = new WindowsInputController({
      platform: 'win32',
      runnerPath,
    })
    await expect(controller.prepare({ kind: 'type', text: 'SHOULD_NOT_APPEAR' }))
      .rejects.toMatchObject({ code: 'PASSWORD_FIELD_BLOCKED' })
    await expect(controller.prepare({ kind: 'key-press', key: 'Enter' }))
      .rejects.toMatchObject({ code: 'PASSWORD_FIELD_BLOCKED' })

    // 点击不输入内容: 计划可建立, 但审批文案必须带密码框警告
    const clickPlan = await controller.prepare({ kind: 'click', x: 500, y: 500 })
    expect(clickPlan.target.focusIsPasswordField).toBe(true)
    expect(controller.describePlan(clickPlan)).toContain('密码输入框')

    // 深度防御: 绕过控制器直接 --execute type, helper 仍必须在 SendInput 前拒绝
    const title = Buffer.from(inspectFields.titleBase64, 'base64').toString('utf8')
    const titleHash = crypto.createHash('sha256').update(title).digest('hex')
    const request = [
      'action=type',
      `hwnd=${inspectFields.hwnd}`,
      `pid=${inspectFields.pid}`,
      `titleHash=${titleHash}`,
      `textBase64=${Buffer.from('DIRECT-EXECUTE-ATTEMPT', 'utf8').toString('base64')}`,
    ].join('\n')
    const execOut = spawnSync(runnerPath, ['--execute'], { input: request, encoding: 'utf8', timeout: 10_000, windowsHide: true })
    expect(execOut.status).toBe(121)
    expect(execOut.stdout).toContain(Buffer.from('PASSWORD_FIELD_BLOCKED').toString('base64'))

    // 密码框内容始终为空: 没有任何输入被送达
    fs.writeFileSync(target.stopPath, 'stop', 'utf8')
    await waitForFile(target.resultPath, 5000)
    expect(fs.readFileSync(target.resultPath, 'utf8')).toBe('')
  }, 30_000)
})

interface TextboxTarget {
  scriptPath: string
  readyPath: string
  changeTitlePath: string
  stopPath: string
  resultPath: string
}

function supportsSingleMonitor(runnerPath: string): boolean {
  const probe = spawnSync(runnerPath, ['--probe'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
  expect(probe.status, probe.stderr || probe.stdout).toBe(0)
  const monitorCount = /monitors=(\d+)/.exec(probe.stdout)?.[1]
  // V1 deliberately fails closed on multi-monitor machines.
  return monitorCount === '1'
}

function writeTextboxTarget(tempDir: string, fileName: string): TextboxTarget {
  const target = {
    scriptPath: path.join(tempDir, fileName),
    readyPath: path.join(tempDir, 'ready.txt'),
    changeTitlePath: path.join(tempDir, 'change-title.txt'),
    stopPath: path.join(tempDir, 'stop.txt'),
    resultPath: path.join(tempDir, 'result.txt'),
  }
  fs.writeFileSync(target.scriptPath, `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = 'New World Input Target'
$form.Width = 640
$form.Height = 260
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$box = New-Object System.Windows.Forms.TextBox
$box.Left = 24
$box.Top = 24
$box.Width = 580
$box.Height = 42
$box.Font = New-Object System.Drawing.Font('Segoe UI', 16)
$form.Controls.Add($box)
$form.Add_Shown({
  $form.Activate()
  $box.Focus()
  [System.IO.File]::WriteAllText('${escapePowerShellPath(target.readyPath)}', 'ready')
})
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 100
$timer.Add_Tick({
  if (Test-Path -LiteralPath '${escapePowerShellPath(target.changeTitlePath)}') {
    $form.Text = 'New World Input Target Changed'
  }
  if (Test-Path -LiteralPath '${escapePowerShellPath(target.stopPath)}') {
    [System.IO.File]::WriteAllText('${escapePowerShellPath(target.resultPath)}', $box.Text)
    $timer.Stop()
    $form.Close()
  }
})
$timer.Start()
[System.Windows.Forms.Application]::Run($form)
`, 'utf8')
  return target
}

function launchTextboxTarget(scriptPath: string): ChildProcessWithoutNullStreams {
  return spawn(
    'powershell.exe',
    ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  )
}

async function waitForFile(file: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return
    await delay(50)
  }
  throw new Error(`timed out waiting for ${path.basename(file)}`)
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function escapePowerShellPath(value: string): string {
  return value.replace(/'/g, "''")
}

function parseInspectFields(stdout: string): Record<string, string> {
  const line = /NW_INPUT_INSPECT .*/.exec(stdout)?.[0] ?? ''
  const fields: Record<string, string> = {}
  for (const token of line.trim().split(/\s+/).slice(1)) {
    const separator = token.indexOf('=')
    if (separator > 0) fields[token.slice(0, separator)] = token.slice(separator + 1)
  }
  return fields
}

function writePasswordBoxTarget(tempDir: string, fileName: string): TextboxTarget {
  const target = {
    scriptPath: path.join(tempDir, fileName),
    readyPath: path.join(tempDir, 'ready.txt'),
    changeTitlePath: path.join(tempDir, 'change-title.txt'),
    stopPath: path.join(tempDir, 'stop.txt'),
    resultPath: path.join(tempDir, 'result.txt'),
  }
  fs.writeFileSync(target.scriptPath, `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = 'New World Password Target'
$form.Width = 640
$form.Height = 260
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$box = New-Object System.Windows.Forms.TextBox
$box.Left = 24
$box.Top = 24
$box.Width = 580
$box.Height = 42
$box.UseSystemPasswordChar = $true
$box.Font = New-Object System.Drawing.Font('Segoe UI', 16)
$form.Controls.Add($box)
$form.Add_Shown({
  $form.Activate()
  $box.Focus()
  [System.IO.File]::WriteAllText('${escapePowerShellPath(target.readyPath)}', 'ready')
})
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 100
$timer.Add_Tick({
  if (Test-Path -LiteralPath '${escapePowerShellPath(target.stopPath)}') {
    [System.IO.File]::WriteAllText('${escapePowerShellPath(target.resultPath)}', $box.Text)
    $timer.Stop()
    $form.Close()
  }
})
$timer.Start()
[System.Windows.Forms.Application]::Run($form)
`, 'utf8')
  return target
}

describe.skipIf(!RUNS_ON_WINDOWS || !PACKAGED_INPUT_RUNNER)(
  'packaged win-input-runner regression',
  () => {
    let targetProcess: ChildProcessWithoutNullStreams | null = null
    let tempDir = ''

    afterEach(() => {
      if (targetProcess && !targetProcess.killed) {
        targetProcess.kill()
      }
      targetProcess = null
      if (tempDir) {
        fs.rmSync(tempDir, { recursive: true, force: true })
        tempDir = ''
      }
    })

    it('drives a real foreground window with the helper shipped inside the candidate package', async () => {
      const runnerPath = PACKAGED_INPUT_RUNNER as string
      expect(fs.existsSync(runnerPath), `missing packaged helper: ${runnerPath}`).toBe(true)
      if (!supportsSingleMonitor(runnerPath)) return

      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-packaged-input-'))
      const target = writeTextboxTarget(tempDir, 'packaged-input-target.ps1')
      targetProcess = launchTextboxTarget(target.scriptPath)
      await waitForFile(target.readyPath, 10_000)
      await delay(350)

      const controller = new WindowsInputController({
        platform: 'win32',
        runnerPath,
      })
      const text = `NW_PACKAGED_${Date.now()}`
      const plan = await controller.prepare({ kind: 'type', text })
      expect(plan.target.processName.toLowerCase()).toContain('powershell')
      const result = await controller.execute(plan, undefined, plan.createdAt)
      expect(result, result.error).toMatchObject({ ok: true, executed: true })

      fs.writeFileSync(target.stopPath, 'stop', 'utf8')
      await waitForFile(target.resultPath, 5000)
      expect(fs.readFileSync(target.resultPath, 'utf8')).toBe(text)
    }, 30_000)
  },
)
