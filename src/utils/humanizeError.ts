/**
 * New World - 错误人话化工具 (P4-T4.2)
 *
 * 把技术错误(EADDRINUSE / 401 / etc)翻译成用户能懂的提示。
 * 配套 use:
 *   const { userMessage, hint, action } = humanizeError(new Error('ECONNREFUSED 127.0.0.1:11434'))
 *   showToast(userMessage)
 */

import i18n from '@/locales'

export interface HumanizedError {
  /** 给用户看的主消息 */
  userMessage: string
  /** 简短提示(下一步) */
  hint?: string
  /** 建议的操作(可执行) */
  action?: { label: string; command?: string; route?: string }
  /** 原始错误(供日志) */
  raw: string
  /** 错误分类 */
  kind: 'network' | 'auth' | 'permission' | 'rate-limit' | 'config' | 'not-found' | 'oom' | 'unknown'
}

// 【inc-427】文案改键 + 调用时解析: humanizeError() 被错误路径即时调用, 取当前语言
const PATTERNS: Array<{
  test: RegExp
  kind: HumanizedError['kind']
  messageKey: string
  hintKey?: string
  actionKey?: string
  actionRoute?: string
}> = [
  {
    test: /ECONNREFUSED|connection refused|connect ECONNREFUSED/i,
    kind: 'network',
    messageKey: 'humanizeError.connRefusedMessage',
    hintKey: 'humanizeError.connRefusedHint',
  },
  {
    test: /ENOTFOUND|getaddrinfo|dns/i,
    kind: 'network',
    messageKey: 'humanizeError.dnsMessage',
    hintKey: 'humanizeError.dnsHint',
  },
  {
    test: /ETIMEDOUT|timeout|timed out/i,
    kind: 'network',
    messageKey: 'humanizeError.timeoutMessage',
    hintKey: 'humanizeError.timeoutHint',
  },
  {
    test: /EADDRINUSE|address already in use/i,
    kind: 'network',
    messageKey: 'humanizeError.portInUseMessage',
    hintKey: 'humanizeError.portInUseHint',
  },
  {
    test: /401|unauthorized|invalid api key|authentication/i,
    kind: 'auth',
    messageKey: 'humanizeError.authMessage',
    hintKey: 'humanizeError.authHint',
    actionKey: 'humanizeError.openModelsAction',
    actionRoute: '/models',
  },
  {
    test: /403|forbidden|permission denied/i,
    kind: 'permission',
    messageKey: 'humanizeError.forbiddenMessage',
    hintKey: 'humanizeError.forbiddenHint',
  },
  {
    test: /429|rate limit|quota/i,
    kind: 'rate-limit',
    messageKey: 'humanizeError.rateLimitMessage',
    hintKey: 'humanizeError.rateLimitHint',
  },
  {
    test: /404|not found|ENOENT/i,
    kind: 'not-found',
    messageKey: 'humanizeError.notFoundMessage',
    hintKey: 'humanizeError.notFoundHint',
  },
  {
    test: /OOM|out of memory|ENOMEM|cannot allocate/i,
    kind: 'oom',
    messageKey: 'humanizeError.oomMessage',
    hintKey: 'humanizeError.oomHint',
  },
  {
    test: /no.*provider|apiKey missing|not configured/i,
    kind: 'config',
    messageKey: 'humanizeError.configMessage',
    hintKey: 'humanizeError.configHint',
    actionKey: 'humanizeError.openModelsAction',
    actionRoute: '/models',
  },
]

/**
 * 把任意错误转成 HumanizedError
 */
export function humanizeError(err: unknown): HumanizedError {
  const raw = err instanceof Error ? err.message : String(err)
  for (const p of PATTERNS) {
    if (p.test.test(raw)) {
      return {
        userMessage: i18n.global.t(p.messageKey),
        hint: p.hintKey ? i18n.global.t(p.hintKey) : undefined,
        action: p.actionKey ? { label: i18n.global.t(p.actionKey), route: p.actionRoute } : undefined,
        raw,
        kind: p.kind,
      }
    }
  }
  return {
    userMessage: i18n.global.t('humanizeError.unknownMessage'),
    hint: i18n.global.t('humanizeError.unknownHint'),
    raw,
    kind: 'unknown',
  }
}
