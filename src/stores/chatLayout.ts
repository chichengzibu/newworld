import { defineStore } from 'pinia';
import { ref } from 'vue';

/**
 * Presentation-only state shared between the chat view and the app shell.
 *
 * Keep domain state in the chat store. The shell uses this layout state to keep
 * global controls clear of the composer as attachments and recovery actions
 * change its height.
 */
const DEFAULT_COMPOSER_HEIGHT_PX = 116;

export const useChatLayoutStore = defineStore('chatLayout', () => {
  const recoveryBannerVisible = ref(false);
  const composerHeightPx = ref(DEFAULT_COMPOSER_HEIGHT_PX);

  function setRecoveryBannerVisible(visible: boolean): void {
    recoveryBannerVisible.value = visible;
  }

  function setComposerHeightPx(height: number): void {
    composerHeightPx.value = Number.isFinite(height) && height > 0
      ? Math.ceil(Math.min(480, Math.max(96, height)))
      : DEFAULT_COMPOSER_HEIGHT_PX;
  }

  function reset(): void {
    recoveryBannerVisible.value = false;
    composerHeightPx.value = DEFAULT_COMPOSER_HEIGHT_PX;
  }

  return {
    recoveryBannerVisible,
    composerHeightPx,
    setRecoveryBannerVisible,
    setComposerHeightPx,
    reset,
  };
});
