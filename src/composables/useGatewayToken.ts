/**
 * New World - 网关访问令牌簇(inc-168,决策队列 D「网关伙伴令牌不可达」收口)
 *
 * gateway:auth-token IPC 链路(handler/preload/d.ts/registry)此前齐备,但产品端
 * 零消费:外部工具经本机网关(OpenClaw HTTP,/execute 等)接入时需携带 token,
 * 而唯一指引是 401 响应指向 userData/openclaw-token.json —— 系统加密存储可用时
 * 该文件为 safeStorage 密文,外部方按指引拿不到 token。本簇把令牌接入设置页
 * 基础设置段(零新增通道):
 *   - 加载:挂载时 getAuthToken;API 缺失显式不可用(本段专为令牌而设,
 *     缺失即能力缺失,不静默);token:null 为 NW_OPENCLAW_NO_AUTH=1 的
 *     鉴权禁用口径(handler 返回 data:{token:null})
 *   - 默认掩码(固定长度,不泄露真实令牌长度)、显式显示、显式复制
 *     (navigator.clipboard,缺失降级 textarea+execCommand,同 Search.vue onCopy 口径)
 *   - 令牌只驻留渲染进程内存,不落盘、不进日志;复制失败显式提示(同窗口模式切换口径)
 */
import { ref, computed } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';

export type GatewayTokenStatus = 'loading' | 'ready' | 'disabled' | 'error';

export interface UseGatewayTokenOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

export function useGatewayToken(options: UseGatewayTokenOptions) {
  const { t } = options;

  const token = ref<string | null>(null);
  const status = ref<GatewayTokenStatus>('loading');
  const errorMessage = ref('');
  const revealed = ref(false);
  const copied = ref(false);
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  /** 掩码展示:固定 16 字符(\u2022),不泄露真实令牌长度 */
  const maskedValue = computed(() => '\u2022'.repeat(16));

  /** 加载当前令牌(设置页挂载时调用);API 缺失/失败信封/调用异常均显式落 error 态 */
  async function loadGatewayToken(): Promise<void> {
    const api = window.electronAPI;
    if (!api?.gateway?.getAuthToken) {
      status.value = 'error';
      errorMessage.value = t('settings.gatewayTokenUnavailable');
      return;
    }
    try {
      const res = await api.gateway.getAuthToken();
      if (res?.success) {
        const value = res.data?.token;
        if (typeof value === 'string' && value.length > 0) {
          token.value = value;
          status.value = 'ready';
          errorMessage.value = '';
        } else if (value === null) {
          // 鉴权禁用口径:handler 返回 data:{token:null}(NW_OPENCLAW_NO_AUTH=1)
          token.value = null;
          status.value = 'disabled';
          errorMessage.value = '';
        } else {
          status.value = 'error';
          errorMessage.value = res.error || t('settings.gatewayTokenLoadFailed');
        }
      } else {
        status.value = 'error';
        errorMessage.value = res?.error || t('settings.gatewayTokenLoadFailed');
      }
    } catch (error) {
      console.error('加载网关访问令牌失败:', error);
      status.value = 'error';
      errorMessage.value = t('settings.gatewayTokenLoadFailed');
    }
  }

  /** 切换显示/隐藏(显式动作,默认隐藏) */
  function toggleReveal(): void {
    revealed.value = !revealed.value;
  }

  /** 复制令牌;成功后「已复制」停留 1.6s,失败显式提示(同窗口模式切换口径) */
  async function copyGatewayToken(): Promise<void> {
    if (!token.value || copied.value) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(token.value);
      } else {
        // 降级: textarea execCommand(无 clipboard 权限环境,同 Search.vue onCopy)
        const ta = document.createElement('textarea');
        ta.value = token.value;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      copied.value = true;
      if (copyResetTimer) clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        copied.value = false;
      }, 1600);
    } catch (error) {
      console.error('复制网关访问令牌失败:', error);
      copied.value = false;
      ElMessage.error(t('settings.gatewayTokenCopyFailed'));
    }
  }

  return {
    token,
    status,
    errorMessage,
    revealed,
    copied,
    maskedValue,
    loadGatewayToken,
    toggleReveal,
    copyGatewayToken,
  };
}
