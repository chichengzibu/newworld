/**
 * New World - 调度通知开关簇 (渲染端 · inc-429「调度产品化三件套」· 设置「通知」页签)
 *
 * 【定位】三语义开关(fail/expire/success)写主进程 ConfigStore 的 schedule.notify.* 键;
 * ScheduleNotifier 发射意图前读取这三键(开关关闭则该语义不发 intent),
 * 本簇是主进程「是否通知」的唯一用户入口。运行历史与横幅计数源不受开关影响
 * (ScheduleTask 始终写运行历史),开关只决定通知推送。
 *
 * 【口径】
 *   · 读:config:get('schedule.notify') 整对象取 —— ConfigStore 默认深合并,
 *     旧配置(无 notify 节)加载即补齐,渲染端不再二次兜底默认值;
 *     缺失/非法字段保留当前值(fail-open 到默认,不谎报用户选择)。
 *   · 写:config:set 叶子键(schedule.notify.fail 等),即时生效,持久化由主进程负责;
 *     切换乐观翻转本地态,写入失败回滚(开关状态不谎报)。
 *   · 非 Electron 环境(纯浏览器/单测)无 electronAPI:静默保留默认值,
 *     不呈「不支持」态(低频配置面,静默降级与 inc-169 口径一致)。
 *   · 切换不弹 toast(开关态即反馈);读写失败仅 console 记录。
 */
import { ref, type Ref } from 'vue';

/** 与主进程 ConfigStore schedule.notify 节同形(三语义开关)。 */
export interface ScheduleNotifySettings {
  fail: boolean;
  expire: boolean;
  success: boolean;
}

/** 与主进程 ConfigStore 默认一致:失败/到期推送开,成功静默(运行历史始终写)。 */
const DEFAULT_SETTINGS: ScheduleNotifySettings = { fail: true, expire: true, success: false };

interface ConfigResponse {
  success?: boolean;
  data?: unknown;
}

interface ConfigApi {
  get?: (key: string) => Promise<ConfigResponse>;
  set?: (key: string, value: unknown) => Promise<ConfigResponse>;
}

function configApi(): ConfigApi | undefined {
  return (window as unknown as { electronAPI?: { config?: ConfigApi } }).electronAPI?.config;
}

export function useScheduleNotifySettings() {
  const notifyFail = ref(DEFAULT_SETTINGS.fail);
  const notifyExpire = ref(DEFAULT_SETTINGS.expire);
  const notifySuccess = ref(DEFAULT_SETTINGS.success);

  const refsByKind: Record<keyof ScheduleNotifySettings, Ref<boolean>> = {
    fail: notifyFail,
    expire: notifyExpire,
    success: notifySuccess,
  };

  /** 读取三开关(整对象;缺失/非法字段保留当前值)。 */
  async function loadScheduleNotifySettings(): Promise<void> {
    const api = configApi();
    if (!api || typeof api.get !== 'function') return;
    try {
      const result = await api.get('schedule.notify');
      const data = result?.success ? result.data : undefined;
      if (!data || typeof data !== 'object') return;
      const node = data as Record<string, unknown>;
      if (typeof node.fail === 'boolean') notifyFail.value = node.fail;
      if (typeof node.expire === 'boolean') notifyExpire.value = node.expire;
      if (typeof node.success === 'boolean') notifySuccess.value = node.success;
    } catch (error) {
      console.error('schedule notify settings load failed:', error);
    }
  }

  /** 写单叶子键(即时生效);返回是否写入成功(调用方据此回滚,本簇不弹 toast)。 */
  async function setScheduleNotify(kind: keyof ScheduleNotifySettings, value: boolean): Promise<boolean> {
    const api = configApi();
    if (!api || typeof api.set !== 'function') return false;
    try {
      const result = await api.set(`schedule.notify.${kind}`, value);
      return result?.success !== false;
    } catch (error) {
      console.error('schedule notify settings save failed:', error);
      return false;
    }
  }

  /** 开关处理:乐观翻转本地态,写入失败回滚(开关状态不谎报)。 */
  async function handleScheduleNotifyChange(kind: keyof ScheduleNotifySettings, next: boolean): Promise<void> {
    const target = refsByKind[kind];
    if (!target) return;
    const previous = target.value;
    target.value = next;
    const ok = await setScheduleNotify(kind, next);
    if (!ok) target.value = previous;
  }

  return {
    notifyFail,
    notifyExpire,
    notifySuccess,
    loadScheduleNotifySettings,
    setScheduleNotify,
    handleScheduleNotifyChange,
  };
}
