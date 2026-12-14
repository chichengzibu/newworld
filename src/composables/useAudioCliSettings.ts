/**
 * New World - 本地 CLI 转写回退配置 composable(inc-344 入站语音理解面 / inc-345 预归一门控)
 *
 * 自 useAudioSettings 机械镜像: CLI 可执行文件 + 参数模板(JSON 字符串数组)
 * + 16-bit WAV 预归一门控(inc-345, whisper.cpp 兼容面)。
 * 只存三键到通用 ConfigStore(nova.audio.cli.command / nova.audio.cli.args /
 * nova.audio.cli.wavRequired); 参数模板在保存前校验(非空时须为 JSON 字符串数组,
 * 否则错误提示不保存)。主进程 getAudioCliEntry 再次如实校验(解析失败按未配置)
 * —— 双层防御同口径。消息文案经 t 注入 —— i18n 同口径。
 */
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';

export interface UseAudioCliSettingsOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

/** finding 严重度(镜像主进程 AudioCliFindingSeverity; warning 预留, 本轮仅产出 error/info)。 */
export type AudioCliFindingSeverityView = 'info' | 'warning' | 'error';

/** 结构化 finding 视图(镜像主进程 AudioCliFinding 形状; 渲染端不 import electron 类型)。 */
export interface AudioCliFindingView {
  checkId: string;
  severity: AudioCliFindingSeverityView;
  message: string;
  path: string | null;
  fixHint: string;
  category: 'fix-now' | 'recommended' | 'historical';
}

/** inc-347 音频 CLI 诊断结果视图(镜像主进程 AudioCliDiagnostic 形状; 渲染端不 import electron 类型, 循 voice.ts 本地接口惯例)。 */
export interface AudioCliDiagnosticView {
  configured: boolean;
  command: string | null;
  commandFound: boolean;
  commandPath: string | null;
  wavRequired: boolean;
  ffmpegFound: boolean;
  findings: AudioCliFindingView[];
}

/** inc-347 nova 诊断通道投影(d.ts nova 属渐进迁移兜底 unknown; 渲染端经本地接口转型访问, 循 voice.ts IpcVoiceApi 惯例)。 */
interface IpcNovaAudioCliApi {
  diagnoseAudioCli?: () => Promise<{ success: boolean; data?: AudioCliDiagnosticView; error?: string }>;
  getAudioCliStartupDiagnostic?: () => Promise<{ success: boolean; data?: AudioCliDiagnosticView; error?: string }>;
}

export function useAudioCliSettings(options: UseAudioCliSettingsOptions) {
  const { t } = options;

  // ===== inc-344 本地 CLI 转写回退配置 / inc-345 预归一门控 =====
  const cliCommand = ref<string>('');
  const cliArgs = ref<string>('');
  const cliWavRequired = ref<boolean>(false);
  // [inc-350] 语言提示 + 初始提示词面(whisper --language / --prompt 配置面; 主进程读取时归一)
  const cliLanguage = ref<string>('');
  const cliPrompt = ref<string>('');

  async function loadAudioCliSettings() {
    try {
      const [c, a, w, l, p] = await Promise.all([
        window.electronAPI?.config?.get?.('nova.audio.cli.command'),
        window.electronAPI?.config?.get?.('nova.audio.cli.args'),
        window.electronAPI?.config?.get?.('nova.audio.cli.wavRequired'),
        window.electronAPI?.config?.get?.('nova.audio.cli.language'),
        window.electronAPI?.config?.get?.('nova.audio.cli.prompt'),
      ]);
      cliCommand.value = typeof c?.data === 'string' ? c.data : '';
      cliArgs.value = typeof a?.data === 'string' ? a.data : '';
      cliWavRequired.value = typeof w?.data === 'boolean' ? w.data : false;
      cliLanguage.value = typeof l?.data === 'string' ? l.data : '';
      cliPrompt.value = typeof p?.data === 'string' ? p.data : '';
    } catch {
      // 读不到就用空(CLI 回退不执行, 事实行兜底), 不阻塞设置页
    }
  }

  async function saveAudioCliSettings() {
    const command = cliCommand.value.trim();
    const argsRaw = cliArgs.value.trim();
    if (argsRaw) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(argsRaw);
      } catch {
        ElMessage.error(t('models.cliArgsInvalid'));
        return;
      }
      if (!Array.isArray(parsed) || !parsed.every((x) => typeof x === 'string')) {
        ElMessage.error(t('models.cliArgsInvalid'));
        return;
      }
    }
    try {
      await Promise.all([
        window.electronAPI?.config?.set?.('nova.audio.cli.command', command),
        window.electronAPI?.config?.set?.('nova.audio.cli.args', argsRaw),
        window.electronAPI?.config?.set?.('nova.audio.cli.wavRequired', cliWavRequired.value === true),
        window.electronAPI?.config?.set?.('nova.audio.cli.language', cliLanguage.value.trim()),
        window.electronAPI?.config?.set?.('nova.audio.cli.prompt', cliPrompt.value.trim()),
      ]);
      ElMessage.success(t('models.cliSaved'));
    } catch (e) {
      ElMessage.error(t('models.cliSaveFail', { error: String(e) }));
    }
  }

  // ===== inc-347 音频 CLI 诊断(doctor 等价) =====
  const cliDiagnostic = ref<AudioCliDiagnosticView | null>(null);
  const cliDiagnosing = ref(false);

  async function runAudioCliDiagnostic() {
    cliDiagnosing.value = true;
    cliDiagnostic.value = null;
    try {
      const w = window as unknown as { electronAPI?: { nova?: IpcNovaAudioCliApi } };
      const res = await w.electronAPI?.nova?.diagnoseAudioCli?.();
      if (res?.success && res.data) {
        cliDiagnostic.value = res.data;
      } else {
        ElMessage.error(res?.error ?? t('models.cliDiagFail'));
      }
    } catch (e) {
      ElMessage.error(t('models.cliDiagFail', { error: String(e) }));
    } finally {
      cliDiagnosing.value = false;
    }
  }

  // ===== inc-348 启动音频 CLI 自动诊断(openclaw doctor 启动等价) =====
  const cliStartupDiagnostic = ref<AudioCliDiagnosticView | null>(null);

  async function loadAudioCliStartupDiagnostic() {
    try {
      const w = window as unknown as { electronAPI?: { nova?: IpcNovaAudioCliApi } };
      const res = await w.electronAPI?.nova?.getAudioCliStartupDiagnostic?.();
      if (res?.success && res.data && Array.isArray(res.data.findings)) {
        cliStartupDiagnostic.value = res.data;
      }
    } catch {
      // 启动诊断读不到就静默(手动诊断按钮仍可用), 不阻塞设置页
    }
  }

  return {
    cliCommand,
    cliArgs,
    cliWavRequired,
    cliLanguage,
    cliPrompt,
    cliDiagnostic,
    cliDiagnosing,
    loadAudioCliSettings,
    saveAudioCliSettings,
    runAudioCliDiagnostic,
    cliStartupDiagnostic,
    loadAudioCliStartupDiagnostic,
  };
}