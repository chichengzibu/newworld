import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useChatLayoutStore } from '@/stores/chatLayout';

describe('chat layout store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('tracks recovery banner visibility for the app shell', () => {
    const store = useChatLayoutStore();

    expect(store.recoveryBannerVisible).toBe(false);
    store.setRecoveryBannerVisible(true);
    expect(store.recoveryBannerVisible).toBe(true);
    store.reset();
    expect(store.recoveryBannerVisible).toBe(false);
  });

  it('tracks a bounded composer height and restores the default on reset', () => {
    const store = useChatLayoutStore();

    expect(store.composerHeightPx).toBe(116);
    store.setComposerHeightPx(173.4);
    expect(store.composerHeightPx).toBe(174);
    store.setComposerHeightPx(Number.NaN);
    expect(store.composerHeightPx).toBe(116);
    store.setComposerHeightPx(20);
    expect(store.composerHeightPx).toBe(96);
    store.reset();
    expect(store.composerHeightPx).toBe(116);
  });
});
