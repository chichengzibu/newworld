/**
 * New World - 反馈提交交接簇(inc-170,决策队列 D「反馈提交剧场」收口)
 *
 * FeedbackModal「提交」此前为纯剧场:校验通过后只弹「感谢您的反馈!我们会尽快处理」
 * 成功提示并关窗,反馈内容没有任何去向(无后端、无持久化、无导出),成功提示系
 * 虚假声明;inc-167 已把「已自动附加崩溃报告」的虚假文案改为只陈述检测事实,但
 * 「附加」本身从未落地。本地优先、无后端的形态下,应用无法替用户把反馈送达任何
 * 服务器,诚实的最大能力是把反馈(含最近崩溃报告摘要)整理成完整文本复制到剪贴板,
 * 由用户粘贴至项目反馈渠道(README 载明的 GitHub Issues)提交——本簇零新增 IPC
 * 通道(剪贴板为渲染端能力,同 Search.vue onCopy / useGatewayToken 复制口径)。
 *   - buildFeedbackText: 纯函数,整理反馈正文(类型/描述/联系方式/环境信息/最近
 *     崩溃报告摘要);崩溃堆栈截断、附加条数封顶,防剪贴板文本失控
 *   - copyTextToClipboard: navigator.clipboard.writeText,缺失降级 textarea +
 *     execCommand(同 Search.vue onCopy 口径)
 *   - submitFeedback: 整理 + 复制,返回是否复制成功;失败不谎报成功
 * 文案口径(inc-427 起):FeedbackModal 全文与 buildFeedbackText 已全量 i18n
 * (feedback 命名空间),useCrashReports 同批收口(crashReports 命名空间)——
 * 原「弹窗 i18n 化另行入账」挂账随 inc-427 清零。
 */
import i18n from '@/locales';
import type { CrashReportItem } from '@/composables/useCrashReports';

export interface FeedbackPayload {
  type: string;
  description: string;
  contact: string;
}

export interface FeedbackSubmitOptions {
  /** 反馈类型的人读标签(bug→Bug 反馈 等),由调用方解析传入。 */
  typeLabel: string;
  /** 应用版本(appStore.version,缺失时调用方传兜底文案)。 */
  version: string;
  /** 平台标识(navigator.platform)。 */
  platform: string;
  /** 最近崩溃报告(useCrashReports.reports),用于附加摘要。 */
  reports: CrashReportItem[];
}

export interface FeedbackSubmitResult {
  copied: boolean;
  /** 实际整理并尝试复制的完整文本。 */
  text: string;
}

/** 崩溃报告摘要最多附加条数与单条堆栈截断长度(防剪贴板文本失控) */
const MAX_ATTACHED_REPORTS = 5;
const MAX_STACK_CHARS = 500;

/** 整理反馈正文为可粘贴的完整文本(纯函数,便于单测) */
export function buildFeedbackText(payload: FeedbackPayload, options: FeedbackSubmitOptions): string {
  const { typeLabel, version, platform, reports } = options;
  const lines: string[] = [];
  lines.push(i18n.global.t('feedback.bodyTypeLine', { label: typeLabel }));
  lines.push(i18n.global.t('feedback.bodyDescLine'));
  lines.push(payload.description.trim());
  lines.push(i18n.global.t('feedback.bodyContactLine'));
  lines.push(payload.contact.trim() || i18n.global.t('feedback.notProvided'));
  lines.push('');
  lines.push(i18n.global.t('feedback.bodyEnvLine'));
  lines.push(i18n.global.t('feedback.bodyEnvMeta', { version: version || i18n.global.t('feedback.unknown'), platform: platform || i18n.global.t('feedback.unknown'), time: new Date().toLocaleString() }));

  const attached = reports.slice(0, MAX_ATTACHED_REPORTS);
  if (attached.length > 0) {
    lines.push('');
    lines.push(i18n.global.t('feedback.bodyCrashLine', { n: attached.length, m: reports.length }));
    attached.forEach((item, index) => {
      const data = item.data;
      const message = data.error?.message || i18n.global.t('feedback.noErrorMessage');
      lines.push(`${index + 1}. ${data.timestamp} · ${data.type} · ${message}`);
      const stack = data.error?.stack;
      if (stack) {
        lines.push(stack.length > MAX_STACK_CHARS ? `${stack.slice(0, MAX_STACK_CHARS)}${i18n.global.t('feedback.truncated')}` : stack);
      }
    });
  }
  return lines.join('\n');
}

/** 复制文本到剪贴板;成功 true,失败 false(不抛错,由调用方决定提示) */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    // 降级: textarea execCommand(无 clipboard 权限环境,同 Search.vue onCopy)
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    return true;
  } catch (error) {
    console.error('复制反馈内容失败:', error);
    return false;
  }
}

export function useFeedbackSubmit() {
  /** 整理并复制反馈;返回是否复制成功(失败不谎报成功) */
  async function submitFeedback(payload: FeedbackPayload, options: FeedbackSubmitOptions): Promise<FeedbackSubmitResult> {
    const text = buildFeedbackText(payload, options);
    const copied = await copyTextToClipboard(text);
    return { copied, text };
  }
  return { submitFeedback };
}
