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

export function useAudioCliSettings(options: UseAudioCliSettingsOptions) {
  const { t } = options;

  // ===== inc-344 本地 CLI 转写回退配置 / inc-345 预归一门控 =====
  const cliCommand = ref<string>('');
  const cliArgs = ref<string>('');
  const cliWavRequired = ref<boolean>(false);

  async function loadAudioCliSettings() {
    try {
      const [c, a, w] = await Promise.all([
        window.electronAPI?.config?.get?.('nova.audio.cli.command'),
        window.electronAPI?.config?.get?.('nova.audio.cli.args'),
        window.electronAPI?.config?.get?.('nova.audio.cli.wavRequired'),
      ]);
      cliCommand.value = typeof c?.data === 'string' ? c.data : '';
      cliArgs.value = typeof a?.data === 'string' ? a.data : '';
      cliWavRequired.value = typeof w?.data === 'boolean' ? w.data : false;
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
      ]);
      ElMessage.success(t('models.cliSaved'));
    } catch (e) {
      ElMessage.error(t('models.cliSaveFail', { error: String(e) }));
    }
  }

  return {
    cliCommand,
    cliArgs,
    cliWavRequired,
    loadAudioCliSettings,
    saveAudioCliSettings,
  };
}