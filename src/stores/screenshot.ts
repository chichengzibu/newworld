import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { D1ScreenshotPayload } from '@/types/electron-api'

/**
 * Transient handoff between the app-level global shortcut listener and the
 * chat composer. Screenshot data is deliberately not persisted.
 */
export const useScreenshotStore = defineStore('screenshot', () => {
  const pending = ref<D1ScreenshotPayload | null>(null)

  function queue(payload: D1ScreenshotPayload): void {
    pending.value = payload
  }

  function consume(): D1ScreenshotPayload | null {
    const value = pending.value
    pending.value = null
    return value
  }

  return { pending, queue, consume }
})
