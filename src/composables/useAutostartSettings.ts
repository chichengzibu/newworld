/**
 * New World - 开机自启设置簇(inc-169,决策队列 D 装饰性开关收口·其一)
 *
 * 设置页「开机自启」此前为纯装饰开关:局部 ref 直接翻转,无持久化、无主进程消费,
 * 刷新即还原且 OS 启动项毫无变化。本簇接到新增 app:isAutoLaunch/app:setAutoLaunch
 * 通道(OS 登录项为真源,不落 ConfigStore 避免双真源):
 *   - 加载:isAutoLaunch 回读 OS 真实状态;API 缺失静默保持关(同 useWindowModeSettings
 *     加载口径,非 Electron 环境不阻塞设置页)
 *   - 切换:setAutoLaunch 动作信封——success:true 才翻转(不乐观翻转),
 *     success:false 显式提示主进程 error 文案(无文案回退通用失败提示),
 *     API 缺失显式提示不可用,调用异常显式失败并落 console
 *   - 非打包环境主进程失败关闭(dev 下注册启动项会指向 electron 外壳,
 *     错误经 res.error 如实透出)
 */
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';

export interface UseAutostartSettingsOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useAutostartSettings(options: UseAutostartSettingsOptions) {
  const { t } = options;

  const autostart = ref(false);

  /** 加载 OS 登录项真实状态(设置页挂载时调用);API 缺失静默保持关,读取异常显式落日志 */
  async function loadAutostart(): Promise<void> {
    const api = window.electronAPI;
    if (!api?.app?.isAutoLaunch) return;
    try {
      const res = await api.app.isAutoLaunch();
      autostart.value = res?.success === true && res.data === true;
    } catch (error) {
      console.error('加载开机自启状态失败:', error);
    }
  }

  /** 切换开机自启;主进程成功后才更新开关状态,失败/不可用显式提示 */
  async function handleAutostartChange(next: boolean): Promise<void> {
    const api = window.electronAPI;
    if (!api?.app?.setAutoLaunch) {
      ElMessage.warning(t('settings.autostartUnavailable'));
      return;
    }
    try {
      const result = await api.app.setAutoLaunch(next);
      if (result?.success) {
        autostart.value = next;
      } else {
        ElMessage.error(result?.error || t('settings.autostartFailed'));
      }
    } catch (error) {
      console.error('设置开机自启失败:', error);
      ElMessage.error(t('settings.autostartFailed'));
    }
  }

  return {
    autostart,
    loadAutostart,
    handleAutostartChange,
  };
}
