/**
 * New World - web_fetch 内网访问显式放行开关簇 (inc-194,目录表面 11「设置页可视化开关待补」)
 *
 * SSRF 守卫(inc-158)默认阻断回环/内网/链路本地等非公网地址,阻断消息引导用户
 * 「显式开启 network.webFetchAllowPrivateNetwork 配置」——但该配置此前没有 UI 入口,
 * 用户只能手改 config.json 才能照做。本簇经既有 config:get/config:set 通道接线设置页
 * 开关(零新增通道零新 IPC):
 *   - 加载:config.get 回读只接受布尔(默认配置 false);API 缺失静默保持关(同
 *     useAutostartSettings 加载纪律,非 Electron 环境不阻塞设置页),读取异常显式落日志
 *   - 切换:config.set success:true 才翻转(不乐观翻转——这是安全放松动作,
 *     UI 不能显示未生效状态),失败显式提示主进程文案(无文案回退通用提示),
 *     API 缺失显式提示不可用,调用异常显式失败并落 console
 *   - 运行时语义:WebFetchTool 每次 fetch 经惰性 getter 读本键,切换后即生效无需重启
 *   - 本开关只影响 web_fetch 的地址分类层;协议白名单(仅 http/https)、confirm 门、
 *     不可信内容包装不受影响——设置页边界文案必须如实说明这一点
 */
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import i18n from '@/locales';

export const WEB_FETCH_ALLOW_PRIVATE_CONFIG_KEY = 'network.webFetchAllowPrivateNetwork';

export function useWebFetchNetworkPolicy() {
  const allowPrivate = ref(false);

  /** 加载当前配置(设置页挂载时调用);API 缺失静默保持关,读取异常显式落日志 */
  async function loadWebFetchNetworkPolicy(): Promise<void> {
    const api = window.electronAPI;
    if (!api?.config?.get) return;
    try {
      const res = await api.config.get(WEB_FETCH_ALLOW_PRIVATE_CONFIG_KEY);
      allowPrivate.value = res?.success === true && res.data === true;
    } catch (error) {
      console.error('加载 web_fetch 内网放行配置失败:', error);
    }
  }

  /** 切换内网放行;主进程成功后才更新开关状态,失败/不可用显式提示 */
  async function handleWebFetchAllowPrivateChange(next: boolean): Promise<void> {
    const api = window.electronAPI;
    if (!api?.config?.set) {
      ElMessage.warning(i18n.global.t('settings.webFetchChannelUnavailable'));
      return;
    }
    try {
      const result = await api.config.set(WEB_FETCH_ALLOW_PRIVATE_CONFIG_KEY, next);
      if (result?.success) {
        allowPrivate.value = next;
      } else {
        ElMessage.error(result?.error || i18n.global.t('settings.webFetchSaveFailed'));
      }
    } catch (error) {
      console.error('修改 web_fetch 内网放行设置失败:', error);
      ElMessage.error(i18n.global.t('settings.webFetchSaveFailed'));
    }
  }

  return {
    allowPrivate,
    loadWebFetchNetworkPolicy,
    handleWebFetchAllowPrivateChange,
  };
}
