/**
 * IPC domain: private HTTPS Git credentials.
 *
 * Secrets cross the renderer boundary only when the user creates or rotates a
 * credential. Reads return redacted views; the encrypted store remains the only
 * source consumed by the main-process Git remote executor.
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 gitChannels(inc-126),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { isSecureStorageAvailable } from '../core/secureJsonStore'
import {
  GitCredentialStore,
  MAX_GIT_CREDENTIALS,
  type GitCredentialInput,
} from '../git/GitCredentialStore'
import { gitChannels } from './channelRegistry'
import type { IpcContext } from './types'

interface GitCredentialIpcDependencies {
  store?: GitCredentialStore
}

let defaultStore: GitCredentialStore | null = null

function getDefaultStore(): GitCredentialStore {
  if (!defaultStore) defaultStore = new GitCredentialStore()
  return defaultStore
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function registerGitCredentialIpc(
  ctx: IpcContext,
  dependencies: GitCredentialIpcDependencies = {},
): void {
  const getStore = (): GitCredentialStore => dependencies.store ?? getDefaultStore()

  ipcMain.handle(gitChannels.list, () => {
    try {
      return { success: true, data: getStore().list() }
    } catch (error) {
      ctx.log.error('git:credentials:list failed', error)
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle(gitChannels.status, () => {
    try {
      const store = getStore()
      return {
        success: true,
        data: {
          encryptionAvailable: isSecureStorageAvailable(),
          count: store.list().length,
          maxCredentials: MAX_GIT_CREDENTIALS,
          persistence: store.getPersistenceHealth(),
        },
      }
    } catch (error) {
      ctx.log.error('git:credentials:status failed', error)
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle(gitChannels.save, async (_, input: GitCredentialInput) => {
    try {
      const saved = await getStore().save(input)
      ctx.log.info('Git credential saved', {
        id: saved.id,
        origin: saved.origin,
        pathPrefix: saved.pathPrefix,
      })
      return { success: true, data: saved }
    } catch (error) {
      ctx.log.warn('git:credentials:save failed', errorMessage(error))
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle(gitChannels.remove, async (_, id: string) => {
    try {
      const removed = await getStore().remove(id)
      if (!removed) return { success: false, error: 'Git credential does not exist' }
      ctx.log.info('Git credential removed', { id })
      return { success: true, data: { removed: true } }
    } catch (error) {
      ctx.log.warn('git:credentials:remove failed', errorMessage(error))
      return { success: false, error: errorMessage(error) }
    }
  })
}
