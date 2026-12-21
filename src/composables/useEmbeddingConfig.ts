/**
 * New World - 嵌入后端配置 composable
 *
 * 自 Settings.vue 机械抽出(代码结构整理):【M3-A】真实向量后端的 provider / baseUrl /
 * apiKey / model 配置、本地模型检测、密钥清除与连通测试探针。读取时 apiKey 永不回填,
 * 保存成功后清空输入框。消息文案经 t 注入 —— 行为与 i18n 口径不变;模板绑定名保持原样。
 */
import { ref, reactive, computed } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';

export interface UseEmbeddingConfigOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useEmbeddingConfig(options: UseEmbeddingConfigOptions) {
  const { t } = options;

  // ══════════ 【M3-A】嵌入后端配置 ══════════
  // 此前真后端(ollama/openai/zhipu)代码都在,但没有任何配置入口 →
  // provider 恒为 stub-deterministic → 召回用 SHA-256 伪向量 = 噪声。

  const embeddingForm = reactive({
    provider: 'stub' as 'stub' | 'ollama' | 'openai' | 'zhipu',
    baseUrl: '',
    apiKey: '',
    model: '',
  });
  const embeddingRealVectors = ref(false);
  const embeddingApiKeyConfigured = ref(false);
  const localEmbeddingModels = ref<string[]>([]);
  const embeddingProbe = ref<any>(null);

  async function loadEmbeddingConfig(): Promise<void> {
    try {
      const res = await (window as any).electronAPI?.hermes?.embedding?.get?.();
      if (res?.success && res.data) {
        const cfg = res.data.config || {};
        embeddingForm.provider = (cfg.provider || 'stub') as any;
        embeddingForm.baseUrl = cfg.baseUrl || '';
        embeddingForm.apiKey = '';
        embeddingForm.model = cfg.model || '';
        embeddingApiKeyConfigured.value = !!cfg.apiKeyConfigured;
        embeddingRealVectors.value = !!res.data.realVectors;
      }
    } catch (e) {
      console.error('读取嵌入后端配置失败', e);
    }
  }

  async function detectLocalEmbeddingModels(): Promise<void> {
    try {
      const res = await (window as any).electronAPI?.hermes?.embedding?.detect?.(embeddingForm.baseUrl || undefined);
      if (res?.success && res.data) {
        localEmbeddingModels.value = res.data.models || [];
        if (localEmbeddingModels.value.length === 0) {
          ElMessage.warning(res.data.available
            ? t('settings.embeddingNoLocalModels')
            : t('settings.embeddingOllamaDown'));
        }
      }
    } catch (e) {
      console.error('检测本地嵌入模型失败', e);
    }
  }

  async function saveEmbeddingConfig(): Promise<void> {
    try {
      const cfg: any = { provider: embeddingForm.provider };
      if (embeddingForm.provider !== 'stub') {
        if (embeddingForm.baseUrl) cfg.baseUrl = embeddingForm.baseUrl;
        if (embeddingForm.apiKey) cfg.apiKey = embeddingForm.apiKey;
        if (embeddingForm.model) cfg.model = embeddingForm.model;
      }
      const res = await (window as any).electronAPI?.hermes?.embedding?.set?.(cfg);
      if (res?.success) {
        embeddingRealVectors.value = embeddingForm.provider !== 'stub';
        embeddingApiKeyConfigured.value = !!res.data?.config?.apiKeyConfigured;
        embeddingForm.apiKey = '';
        ElMessage.success(t('settings.embeddingSaved'));
      }
    } catch (e) {
      console.error('保存嵌入后端配置失败', e);
    }
  }

  async function clearEmbeddingApiKey(): Promise<void> {
    try {
      await ElMessageBox.confirm(
        t('settings.embeddingClearKeyConfirm'),
        t('settings.embeddingClearKey'),
        {
          confirmButtonText: t('common.confirm'),
          cancelButtonText: t('dialog.cancelButton'),
          type: 'warning',
        },
      )
      const cfg: any = {
        provider: embeddingForm.provider,
        apiKey: '',
      }
      if (embeddingForm.baseUrl) cfg.baseUrl = embeddingForm.baseUrl
      if (embeddingForm.model) cfg.model = embeddingForm.model
      const res = await (window as any).electronAPI?.hermes?.embedding?.set?.(cfg)
      if (res?.success) {
        embeddingApiKeyConfigured.value = false
        embeddingForm.apiKey = ''
        ElMessage.success(t('settings.embeddingKeyCleared'))
      }
    } catch (e) {
      if (e !== 'cancel' && e !== 'close') {
        console.error('清除嵌入服务密钥失败', e)
      }
    }
  }

  async function testEmbeddingBackend(): Promise<void> {
    embeddingProbe.value = null;
    try {
      const res = await (window as any).electronAPI?.hermes?.embedding?.test?.({
        provider: embeddingForm.provider,
        baseUrl: embeddingForm.baseUrl || undefined,
        apiKey: embeddingForm.apiKey || undefined,
        modelName: embeddingForm.model || undefined,
      });
      if (res?.success) {
        embeddingProbe.value = res.data;
      } else {
        embeddingProbe.value = { ok: false, error: res?.error };
      }
    } catch (e) {
      embeddingProbe.value = { ok: false, error: String(e) };
    }
  }

  const embeddingProbeTitle = computed(() => {
    const p = embeddingProbe.value;
    if (!p) return '';
    if (!p.ok) return `${t('settings.embeddingTestFail')}${p.error ? ': ' + p.error : ''}`;
    return t('settings.embeddingTestOk');
  });

  const embeddingProbeDetail = computed(() => {
    const p = embeddingProbe.value;
    if (!p || !p.ok) return '';
    const parts: string[] = [];
    if (p.dimension) parts.push(t('settings.embeddingDimension', { n: p.dimension }));
    if (p.latencyMs !== undefined) parts.push(`${p.latencyMs}ms`);
    if (p.semanticCheck) {
      parts.push(p.semanticCheck.meaningful
        ? t('settings.embeddingSemanticOk')
        : t('settings.embeddingSemanticBad'));
      parts.push(t('settings.embeddingSemanticCounts', { similar: p.semanticCheck.similar, unrelated: p.semanticCheck.unrelated }));
    }
    return parts.join(' · ');
  });

  return {
    embeddingForm,
    embeddingRealVectors,
    embeddingApiKeyConfigured,
    localEmbeddingModels,
    embeddingProbe,
    loadEmbeddingConfig,
    detectLocalEmbeddingModels,
    saveEmbeddingConfig,
    clearEmbeddingApiKey,
    testEmbeddingBackend,
    embeddingProbeTitle,
    embeddingProbeDetail,
  };
}
