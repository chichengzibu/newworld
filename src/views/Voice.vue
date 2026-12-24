<!--
  NOVA #005-B \u00b7 M4 \u8bed\u97f3 \u00b7 Voice \u89c6\u56fe (\u7b2c\u2462\u7b14)

  \u7ea2\u7ebf (\u4e0e #004-B \u641c\u7d22\u9875 \u540c\u6784):
    - \u4e0d import Chat.vue / \u4e0d\u8fdb ChatManager (\u89e6\u53d1\u9762 = \u72ec\u7acb\u8def\u7531 /voice)
    - \u4e09\u6001: idle / speaking / error
    - i18n = nova.voice.* (\u9644 zh/en 1:1)
    - \u53d1\u8a00\u8bed\u97f3\u5f15\u64ce = window.speechSynthesis (\u6e32\u67d3\u7aef Web Speech API, F0 \u5b9e\u8bc1 \u5728\u7aef)
    - F0 voices:0 \u5b9e\u8bc1 \u2192 voice picker \u4e0d\u6e32\u67d3 (\u53ea\u5728 voices > 0 \u65f6\u51fa\u73b0)
    - \u671f\u520a\u4e2d\u518d\u70b9 = cancel (speak \u6309\u94ae\u5207\u6362\u4e3a \u505c\u6b62)
-->
<template>
  <div class="voice-page">
    <header class="voice-head">
      <!-- 【inc-443】左上角返回入口: 用户报障「语音朗读页面点进去后左上角没有返回键」
           —— 能力型独立页与对话主页面之间的回程, 沿用工具栏 28px 圆 pill 语言,
           hash 导航回对话页 (与 ChatInput goTool 同款, 不依赖 router 实例) -->
      <button
        class="voice-back"
        :title="t('common.back')"
        :aria-label="t('common.back')"
        data-testid="voice-back"
        @click="goBack"
      >
        <el-icon><ArrowLeft /></el-icon>
        {{ t('common.back') }}
      </button>
      <h2 class="voice-title">{{ t('nova.voice.tts.title') }}</h2>
      <p v-if="voice.state === 'speaking'" class="voice-speaking" aria-live="polite">
        {{ t('nova.voice.tts.state.speaking') }}
      </p>
    </header>

    <div class="voice-band">
      <div class="voice-band-head">{{ t('nova.voice.bands.behavior') }}</div>
      <label class="setting-row">
        <span>{{ t('nova.voice.tts.enabled') }}</span>
        <el-switch
          :model-value="voice.settings.enabled"
          aria-label="tts-enabled"
          @change="onToggleEnabled($event as boolean)"
        />
      </label>
      <label class="setting-row">
        <span>{{ t('nova.voice.tts.autoRead') }}</span>
        <el-switch
          :model-value="voice.settings.autoRead"
          aria-label="tts-autoread"
          @change="onToggleAutoRead($event as boolean)"
        />
      </label>
    </div>

    <div class="voice-band">
      <div class="voice-band-head">{{ t('nova.voice.bands.voice') }}</div>
      <label class="setting-row setting-row--slider">
        <span>{{ t('nova.voice.tts.rate') }}: {{ voice.settings.rate.toFixed(1) }}</span>
        <el-slider
          :model-value="voice.settings.rate"
          :min="0.5" :max="2" :step="0.1"
          aria-label="tts-rate"
          @input="onSetRate($event as number)"
        />
      </label>
      <label class="setting-row setting-row--slider">
        <span>{{ t('nova.voice.tts.pitch') }}: {{ voice.settings.pitch.toFixed(1) }}</span>
        <el-slider
          :model-value="voice.settings.pitch"
          :min="0" :max="2" :step="0.1"
          aria-label="tts-pitch"
          @input="onSetPitch($event as number)"
        />
      </label>
      <label class="setting-row setting-row--slider">
        <span>{{ t('nova.voice.tts.volume') }}: {{ voice.settings.volume.toFixed(1) }}</span>
        <el-slider
          :model-value="voice.settings.volume"
          :min="0" :max="1" :step="0.1"
          aria-label="tts-volume"
          @input="onSetVolume($event as number)"
        />
      </label>
      <label v-if="voices.length > 0" class="setting-row">
        <span>{{ voices[0]?.name }}</span>
        <el-select
          :model-value="voices[0]?.name"
          aria-label="tts-voice"
          class="setting-row__select"
          @change="onSetVoice($event as string)"
        >
          <el-option v-for="v in voices" :key="v.name" :label="`${v.name} (${v.lang})`" :value="v.name" />
        </el-select>
      </label>
    </div>

    <div class="voice-band voice-band--form">
      <div class="voice-band-head">{{ t('nova.voice.bands.preview') }}</div>
      <form class="voice-form" @submit.prevent="onSpeak">
      <textarea
        v-model="text"
        class="voice-input"
        :placeholder="t('nova.voice.tts.placeholder')"
        :disabled="voice.state === 'speaking'"
        rows="4"
        aria-label="tts-input"
      ></textarea>
      <button
        v-if="voice.state !== 'speaking'"
        type="submit"
        class="voice-btn"
        :disabled="!text.trim()"
      >
        {{ t('nova.voice.tts.button.speak') }}
      </button>
      <button
        v-else
        type="button"
        class="voice-btn voice-btn--stop"
        @click="onCancel"
      >
        {{ t('nova.voice.tts.button.stop') }}
      </button>
      </form>
    </div>

    <div v-if="voice.state === 'error'" class="voice-state voice-state--error" role="alert">
      <span>{{ voice.errorText }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * NOVA #005-B \u00b7 M4 \u8bed\u97f3 \u00b7 Voice \u89c6\u56fe script (\u7b2c\u2462\u7b14)
 *
 * \u6e32\u67d3\u7aef TTS \u63a5\u623a\u8def\u5f84 (M4 \u7c89\u9636\u5f0f\u62c6\u5206):
 *   - voice (Pinia store, src/stores/voice.ts): settings \u6301\u4e45\u5316\u8c03 IPC, state \u672c\u5730\u72b6\u6001\u673a
 *   - speechSynthesis \u5f15\u64ce\u672c\u8eab\u5728\u6e32\u67d3\u7aef, \u672c\u9875\u76f4\u63a5\u8c03\u7528 window.speechSynthesis
 *   - \u4e0d\u8fdb\u5165 ChatManager; \u4e0d\u4fee\u6539 Chat.vue; \u4e0d\u52a8 M1 \u9501\u9762
 *
 * 错误状态上报（P2 已落地）：
 *   - 页面每条失败路径都带 code/source/cause 调 voice.setState('error', ...)
 *   - store 统一把错误写进本地台账（voice-unavailable / voice-invalid-text / voice-engine / voice-settings）
 *   - 空文本与引擎失败此前共用「朗读已停止」，现分别显示真实原因
 *   - 未来 W4 接云端 ASR 时沿用同一套 code → kind 映射
 */
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useVoiceStore } from '@/stores/voice';
import { ArrowLeft } from '@element-plus/icons-vue';

interface VoiceInfo { name: string; lang: string }

const { t } = useI18n();
const voice = useVoiceStore();
const text = ref<string>('');
const voices = ref<VoiceInfo[]>([]);

function refreshVoices(): void {
  if (typeof window === 'undefined') return;
  const g = window as { speechSynthesis?: { getVoices?: () => Array<{ name: string; lang: string }> } };
  try {
    if (g.speechSynthesis?.getVoices) {
      voices.value = g.speechSynthesis.getVoices().map((v) => ({ name: v.name, lang: v.lang }));
    }
  } catch (e) {
    voice.reportVoiceError({ code: 'engine-error', source: 'voice:voices', cause: e });
  }
}

/* 【inc-443】返回走 hash 导航: 与 ChatInput goTool 同理, 视图不依赖 router 实例 */
function goBack(): void {
  window.location.hash = '#/chat';
}

function onToggleEnabled(v: boolean): void { void voice.persistSettings({ enabled: v }); }
function onToggleAutoRead(v: boolean): void { void voice.persistSettings({ autoRead: v }); }
function onSetRate(v: number): void { void voice.persistSettings({ rate: v }); }
function onSetPitch(v: number): void { void voice.persistSettings({ pitch: v }); }
function onSetVolume(v: number): void { void voice.persistSettings({ volume: v }); }
function onSetVoice(_v: string): void { /* M4 MVP voices:0, UI 占用位; 真 voice \u9009\u62e9\u5ef6\u540e */ }

function onSpeak(): void {
  if (typeof window === 'undefined') return;
  const win = window as { speechSynthesis?: { speak?: (u: unknown) => void; cancel?: () => void } };
  const ss = win.speechSynthesis;
  if (!ss || !ss.speak) {
    voice.setState('error', t('nova.voice.tts.error.unavailable'), { code: 'unavailable', source: 'voice:tts' });
    return;
  }
  const text2 = text.value.trim();
  if (!text2) {
    voice.setState('error', t('nova.voice.tts.error.empty'), { code: 'invalid-text', source: 'voice:tts' });
    return;
  }
  voice.setState('speaking');
  const U = (globalThis as { SpeechSynthesisUtterance?: new (t: string) => unknown }).SpeechSynthesisUtterance;
  if (!U) {
    voice.setState('error', t('nova.voice.tts.error.noVoice'), { code: 'no-voice', source: 'voice:tts' });
    return;
  }
  const u = new U(text2);
  try {
    (u as { lang?: string }).lang = 'zh-CN';
    (u as { rate?: number }).rate = voice.settings.rate;
    (u as { pitch?: number }).pitch = voice.settings.pitch;
    (u as { volume?: number }).volume = voice.settings.volume;
    (u as { onstart?: () => void }).onstart = () => voice.setState('speaking');
    (u as { onend?: () => void }).onend = () => voice.setState('idle');
    (u as { onerror?: (e?: { error?: string }) => void }).onerror = (e) => {
      voice.setState('error', t('nova.voice.tts.error.engine'), {
        code: 'engine-error',
        source: 'voice:tts',
        cause: new Error(e?.error ?? 'speech-synthesis-onerror'),
      });
    };
    if (ss.cancel) ss.cancel();
    ss.speak(u);
  } catch (e) {
    voice.setState('error', t('nova.voice.tts.error.engine'), { code: 'engine-error', source: 'voice:tts', cause: e });
  }
}

function onCancel(): void {
  if (typeof window === 'undefined') return;
  const g = window as { speechSynthesis?: { cancel?: () => void } };
  try {
    if (g.speechSynthesis && g.speechSynthesis.cancel) g.speechSynthesis.cancel();
  } catch (e) {
    // 停止失败不该改变 UI 状态，但必须可观测
    voice.reportVoiceError({ code: 'engine-error', source: 'voice:tts', cause: e }, t('nova.voice.tts.error.canceled'));
  }
  voice.setState('idle');
}

onMounted(() => {
  refreshVoices();
  if (typeof window !== 'undefined') {
    const g = window as { speechSynthesis?: { addEventListener?: (t: string, h: () => void) => void } };
    g.speechSynthesis?.addEventListener?.('voiceschanged', refreshVoices);
  }
  void voice.loadSettings();
});
</script>

<style lang="scss" scoped>

.voice-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
  /* inc-455: 顶部让出返回键(绝对 pill 28px + 间距), 窄列下标题不压返回键 */
  padding: calc(var(--space-lg) + 36px) var(--space-xl) var(--space-lg);
  max-width: 720px;
  margin: 0 auto;
}

.voice-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/* 【inc-443】返回 pill: 与会话工具栏同款 28px 圆 pill, 发丝描边、hover accent
   接管 —— 能力型独立页的固定「回对话」入口, 左上角一眼可达 */
.voice-back {
  /* inc-455: 钉到 main-content 真·左上角(配合 AppLayout position:relative),
     不再跟随 720px 居中列左缘 —— 用户连续两次报障「左上角没有返回键」 */
  position: absolute;
  left: var(--space-xl);
  top: var(--space-lg);
  z-index: 2;
  appearance: none;
  font-family: inherit;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--border-base);
  border-radius: 9999px;
  background: transparent;
  color: var(--fg-secondary);
  font-size: var(--font-size-caption-1);
  line-height: 18px;
  cursor: pointer;
  transition: color var(--duration-fast) var(--ease-standard),
    border-color var(--duration-fast) var(--ease-standard);

  &:hover {
    color: var(--accent-base);
    border-color: var(--accent-base);
  }

  .el-icon {
    margin-right: 0;
    font-size: var(--icon-size-sm);
  }
}

.voice-title {
  font-size: var(--font-size-title-1);
  font-weight: var(--font-weight-semibold);
  color: var(--fg-primary);
}

.voice-speaking {
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
}

/* 【inc-422】悬浮卡改整页 band: 行与行发丝线分隔, 分组用小号大写字标;
   底部空白消失, 浅色下同样纸感。 */
.voice-band {
  border-top: 1px solid var(--border-subtle);
}

.voice-band-head {
  font-size: var(--font-size-caption-2);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--fg-tertiary);
  padding: 20px 0 8px;
}

.setting-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-sm);
  padding: 14px 0;
  border-bottom: 1px solid var(--border-subtle);
  font-size: var(--font-size-body);
  color: var(--fg-primary);
}

/* inc-446D: 语音下拉不再内联固定宽 —— 窄窗可收缩, 上限仍 320 保持效果图对齐 */
.setting-row__select {
  width: 320px;
  max-width: 100%;
  flex-shrink: 1;
  min-width: 0;
}

/* el-slider 宿主: 不拉伸但窄窗可收缩 (inc-446D; 原 flex:none 固定宽) */
.setting-row--slider .el-slider {
  width: 320px;
  margin-left: var(--space-md);
  flex: 0 1 320px;
  min-width: 0;
  max-width: 100%;
}

/* inc-435: 滑杆对齐效果图细轨 —— 4px 轨 + 14px 圆拇指 */
.setting-row--slider {
  :deep(.el-slider__runway) {
    height: 4px;
    border-radius: 2px;
  }

  :deep(.el-slider__bar) {
    height: 4px;
    border-radius: 2px;
  }

  :deep(.el-slider__button) {
    width: 14px;
    height: 14px;
  }
}

.voice-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.voice-input {
  padding: 10px 12px;
  font-size: var(--font-size-body);
  font-family: var(--font-family-mono);
  background: var(--bg-base);
  border: 1px solid var(--border-base);
  border-radius: 6px;
  color: var(--fg-primary);
  resize: vertical;
}

.voice-input:focus {
  outline: none;
  border-color: var(--accent-base);
}

.voice-btn {
  padding: 10px 16px;
  font-size: var(--font-size-body);
  background: var(--accent-base);
  color: var(--bg-base);
  border: none;
  border-radius: 6px;
  cursor: pointer;
}

.voice-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.voice-btn--stop {
  background: var(--danger);
}

.voice-state--error {
  padding: 10px 12px;
  font-size: var(--font-size-callout);
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  border-radius: 6px;
}
</style>
