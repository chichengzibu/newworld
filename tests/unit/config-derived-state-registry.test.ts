/**
 * [inc-379] 配置派生态刷新通用接线面单测 —— ConfigDerivedStateRegistry。
 *
 * 覆盖: 命中即失效 + leading 防抖窗口共享刷新 / 非命中不触发 /
 * matches+invalidate 异常隔离 log.warn / 窗口 promise 诚实上抛(成功 settle, 失败 reject 原拒绝) /
 * 窗口钩子时序(invalidate-open-close-refresh) / unregister 停派发并取消待定窗口(显式 cause 拒绝) /
 * 重复名注册 throw / 最后 unregister 退订(懒订阅卫生) + 再注册复订阅 /
 * 组合例镜像 main.ts 启动诊断接线(窗口内拉取加入待定复核并收敛)。
 * 假路径一律正斜杠形态; TestHost 真实目录; electron 与 electron-log 由全局 electron-setup 提供 mock。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { TestHost } from './test-host'
import type { AudioCliDiagnostic } from '../../electron/llm/AudioCliDetection'
import type { ConfigDerivedStateOptions } from '../../electron/core/ConfigDerivedStateRegistry'

type RegisterFn = <T = void>(opts: ConfigDerivedStateOptions<T>) => () => void
type DisposeFn = () => void

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeDiagnostic(over: Partial<AudioCliDiagnostic> = {}): AudioCliDiagnostic {
  return {
    configured: false,
    command: null,
    commandFound: false,
    commandPath: null,
    wavRequired: false,
    ffmpegFound: false,
    findings: [],
    ...over,
  }
}

describe('[inc-379] 配置派生态刷新通用接线面', () => {
  let store: any
  let registerConfigDerivedState: RegisterFn
  let disposeConfigDerivedState: DisposeFn

  beforeEach(async () => {
    const { setHost } = await import('../../electron/platform/runtime')
    setHost(new TestHost())
    const storeMod = await import('../../electron/core/ConfigStore')
    storeMod.ConfigStore.getInstance().destroy()
    store = storeMod.ConfigStore.getInstance()
    const regMod = await import('../../electron/core/ConfigDerivedStateRegistry')
    registerConfigDerivedState = regMod.registerConfigDerivedState
    disposeConfigDerivedState = regMod.disposeConfigDerivedState
    disposeConfigDerivedState()
    const diagMod = await import('../../electron/llm/AudioCliStartupDiagnostic')
    diagMod.resetStartupAudioCliDiagnostic()
  })

  afterEach(async () => {
    disposeConfigDerivedState()
    const diagMod = await import('../../electron/llm/AudioCliStartupDiagnostic')
    diagMod.resetStartupAudioCliDiagnostic()
    diagMod.setPendingStartupAudioCliRecheck(null)
  })

  it('命中即失效, 防抖窗口内多次命中共享一次刷新', async () => {
    let invalidated = 0
    let refreshed = 0
    const unregister = registerConfigDerivedState({
      name: 'case-window-share',
      matches: (change) => Array.from(change.affectedKeys).some((k) => k.startsWith('demo.a.')),
      invalidate: () => { invalidated++ },
      refresh: () => { refreshed++ },
    })
    store.set('demo.a.x', '1')
    store.set('demo.a.y', '2')
    expect(invalidated).toBe(2)
    expect(refreshed).toBe(0)
    await sleep(500)
    expect(refreshed).toBe(1)
    unregister()
  })

  it('非命中变更不触发失效与刷新', async () => {
    let invalidated = 0
    let refreshed = 0
    const unregister = registerConfigDerivedState({
      name: 'case-non-match',
      matches: (change) => Array.from(change.affectedKeys).some((k) => k.startsWith('demo.b.')),
      invalidate: () => { invalidated++ },
      refresh: () => { refreshed++ },
    })
    store.set('demo.other.x', '1')
    await sleep(500)
    expect(invalidated).toBe(0)
    expect(refreshed).toBe(0)
    unregister()
  })

  it('matches 与 invalidate 异常隔离日志化, 不阻塞其他注册', async () => {
    let invalidatedOk = 0
    let refreshedBadMatches = 0
    let refreshedOk = 0
    const un1 = registerConfigDerivedState({
      name: 'case-bad-matches',
      matches: () => { throw new Error('boom matches') },
      invalidate: () => { refreshedBadMatches++ },
      refresh: () => { refreshedBadMatches++ },
    })
    const un2 = registerConfigDerivedState({
      name: 'case-bad-invalidate',
      matches: () => true,
      invalidate: () => { throw new Error('boom invalidate') },
      refresh: () => { refreshedOk++ },
    })
    const un3 = registerConfigDerivedState({
      name: 'case-ok',
      matches: () => true,
      invalidate: () => { invalidatedOk++ },
      refresh: () => { refreshedOk++ },
    })
    store.set('demo.c.x', '1')
    await sleep(500)
    expect(invalidatedOk).toBe(1)
    expect(refreshedOk).toBe(2)
    expect(refreshedBadMatches).toBe(0)
    un1()
    un2()
    un3()
  })

  it('窗口 promise 诚实上抛: 成功 settle, 失败 reject 原拒绝', async () => {
    let okWindow: Promise<string> | null = null
    let failure: unknown = null
    const un1 = registerConfigDerivedState<string>({
      name: 'case-honest-ok',
      matches: () => true,
      invalidate: () => {},
      refresh: () => 'done',
      onWindowOpen: (w) => { okWindow = w.refresh },
    })
    const un2 = registerConfigDerivedState<string>({
      name: 'case-honest-fail',
      matches: () => true,
      invalidate: () => {},
      refresh: () => Promise.reject(new Error('refresh boom')),
      onWindowOpen: (w) => { void w.refresh.catch((e) => { failure = e }) },
    })
    store.set('demo.d.x', '1')
    expect(okWindow).not.toBeNull()
    await expect(okWindow as Promise<string>).resolves.toBe('done')
    await sleep(500)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('refresh boom')
    un1()
    un2()
  })

  it('窗口钩子时序: onWindowOpen 调度时, onWindowClose 刷新开始前', async () => {
    const order: string[] = []
    let windowRefresh: Promise<unknown> | null = null
    const unregister = registerConfigDerivedState({
      name: 'case-hook-order',
      matches: () => true,
      invalidate: () => { order.push('invalidate') },
      refresh: () => { order.push('refresh') },
      onWindowOpen: (w) => { windowRefresh = w.refresh; order.push('open') },
      onWindowClose: () => { order.push('close') },
    })
    store.set('demo.e.x', '1')
    expect(order).toEqual(['invalidate', 'open'])
    expect(windowRefresh).not.toBeNull()
    await sleep(500)
    expect(order).toEqual(['invalidate', 'open', 'close', 'refresh'])
    unregister()
  })

  it('unregister 停派发并取消待定窗口(窗口 promise 显式 cause 拒绝)', async () => {
    let invalidated = 0
    let failure: unknown = null
    let pending: Promise<unknown> | null = null
    const unregister = registerConfigDerivedState({
      name: 'case-unregister',
      matches: () => true,
      invalidate: () => { invalidated++ },
      refresh: () => 'never',
      onWindowOpen: (w) => {
        pending = w.refresh
        void w.refresh.catch((e) => { failure = e })
      },
    })
    store.set('demo.f.x', '1')
    expect(pending).not.toBeNull()
    unregister()
    await expect(pending as Promise<unknown>).rejects.toThrow('derived state unregistered: case-unregister')
    expect((failure as Error).message).toBe('derived state unregistered: case-unregister')
    store.set('demo.f.y', '2')
    await sleep(500)
    expect(invalidated).toBe(1)
  })

  it('重复名注册 throw', () => {
    const unregister = registerConfigDerivedState({
      name: 'case-dup',
      matches: () => true,
      invalidate: () => {},
      refresh: () => {},
    })
    expect(() =>
      registerConfigDerivedState({
        name: 'case-dup',
        matches: () => true,
        invalidate: () => {},
        refresh: () => {},
      }),
    ).toThrow('derived state already registered: case-dup')
    unregister()
  })

  it('最后 unregister 退订(懒订阅卫生), 再注册复订阅', async () => {
    let refreshed = 0
    const unregister = registerConfigDerivedState({
      name: 'case-lazy-1',
      matches: () => true,
      invalidate: () => {},
      refresh: () => { refreshed++ },
    })
    unregister()
    store.set('demo.g.x', '1')
    await sleep(500)
    expect(refreshed).toBe(0)
    const unregister2 = registerConfigDerivedState({
      name: 'case-lazy-2',
      matches: () => true,
      invalidate: () => {},
      refresh: () => { refreshed++ },
    })
    store.set('demo.g.y', '2')
    await sleep(500)
    expect(refreshed).toBe(1)
    unregister2()
  })

  it('组合例: 启动诊断注册镜像 main.ts 接线, 窗口内拉取加入待定复核并收敛', async () => {
    const diag = await import('../../electron/llm/AudioCliStartupDiagnostic')
    const target = makeDiagnostic({ configured: true, command: 'whisper-cli' })
    const unregister = registerConfigDerivedState<AudioCliDiagnostic>({
      name: 'audio-cli-startup-diagnostic-combo',
      matches: (change) => Array.from(change.affectedKeys).some((k) => diag.isAudioCliDiagnosticConfigKey(k)),
      invalidate: () => diag.resetStartupAudioCliDiagnostic(),
      refresh: () => diag.runStartupAudioCliDiagnostic({ source: 'recheck', runner: async () => target }),
      onWindowOpen: (w) => {
        diag.setPendingStartupAudioCliRecheck(w.refresh)
        void w.refresh.catch(() => {})
      },
      onWindowClose: () => diag.setPendingStartupAudioCliRecheck(null),
    })
    try {
      store.set('nova.audio.cli.command', 'whisper-cli')
      // 窗口内拉取加入待定复核(dispatch 同步, 确定性): 而非另起绕过防抖的运行。
      const pulled = diag.pullStartupAudioCliDiagnostic()
      const d = await pulled
      expect(d.command).toBe('whisper-cli')
      let peeked = diag.peekStartupAudioCliDiagnostic()
      const deadline = Date.now() + 8000
      while (peeked === null && Date.now() < deadline) {
        await sleep(50)
        peeked = diag.peekStartupAudioCliDiagnostic()
      }
      expect(peeked).not.toBeNull()
      expect(peeked?.command).toBe('whisper-cli')
    } finally {
      unregister()
      diag.setPendingStartupAudioCliRecheck(null)
      diag.resetStartupAudioCliDiagnostic()
    }
  })
})