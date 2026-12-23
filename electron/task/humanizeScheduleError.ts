/**
 * New World - 调度失败原因人话化（主进程侧 · inc-429）
 *
 * 【为什么主进程要有一份独立实现】
 * 渲染端 src/utils/humanizeError.ts 把人话文案挂在 vue-i18n 的 i18n.global.t 上,
 * 而 vue-i18n 走构建期预编译 AST(见 vite.config.mts precompileI18nPlugin),主进程
 * 读不到那份打包产物 —— 直接 import src 既跨 bundle 边界又拿不到文案。故此处做一份
 * 主进程内等价实现:正则分类口径与渲染端 PATTERNS 逐条对齐(同一批错误签名),
 * 文案改为自带 zh/en 双语小字典,由调用方(ScheduleNotifier)按 app.locale 选取。
 *
 * 【有意例外说明】主进程消息表独立于 vue-i18n bundle 是设计而非疏漏:渲染端字典
 * 进不了主进程,主进程文案也不该被 vue-i18n 的 CSP/AST 约束绑死。两份字典各自
 * 服务各自进程,口径(分类正则 + 人话风格)保持一致即可。
 *
 * 【正文长度纪律】只返回一句人话原因(≤2 行预算内),原始错误留给运行历史/TaskLog
 * 经「查看详情」呈现,不塞进通知正文 —— 与渲染端 humanizeError「userMessage 给人看、
 * raw 给日志」的同款分工。
 */

/** 与渲染端 humanizeError 的错误分类一一对应(子粒度比 kind 更细,便于文案精准)。 */
export type ScheduleErrorId =
  | 'connRefused'
  | 'dns'
  | 'timeout'
  | 'portInUse'
  | 'auth'
  | 'forbidden'
  | 'rateLimit'
  | 'notFound'
  | 'oom'
  | 'config'
  | 'unknown'

/** 分类正则表:与 src/utils/humanizeError.ts 的 PATTERNS 同序同义(改一边需同步另一边)。 */
const PATTERNS: Array<{ test: RegExp; id: ScheduleErrorId }> = [
  { test: /ECONNREFUSED|connection refused|connect ECONNREFUSED/i, id: 'connRefused' },
  { test: /ENOTFOUND|getaddrinfo|dns/i, id: 'dns' },
  { test: /ETIMEDOUT|timeout|timed out/i, id: 'timeout' },
  { test: /EADDRINUSE|address already in use/i, id: 'portInUse' },
  { test: /401|unauthorized|invalid api key|authentication/i, id: 'auth' },
  { test: /403|forbidden|permission denied/i, id: 'forbidden' },
  { test: /429|rate limit|quota/i, id: 'rateLimit' },
  { test: /404|not found|ENOENT/i, id: 'notFound' },
  { test: /OOM|out of memory|ENOMEM|cannot allocate/i, id: 'oom' },
  { test: /no.*provider|apiKey missing|not configured/i, id: 'config' },
]

/** zh/en 人话文案表:风格对齐渲染端 humanizeError.* 文案(口语、一句、给非技术用户)。 */
const MESSAGES: Record<ScheduleErrorId, Record<'zh-CN' | 'en-US', string>> = {
  connRefused: { 'zh-CN': '本地服务没起来，连不上', 'en-US': 'The local service is not running' },
  dns: { 'zh-CN': '找不到服务器（DNS 解析失败）', 'en-US': 'Server not found (DNS lookup failed)' },
  timeout: { 'zh-CN': '请求超时，服务没在限定时间内回应', 'en-US': 'Request timed out before the service responded' },
  portInUse: { 'zh-CN': '端口已被占用，启不起来', 'en-US': 'The port is already in use' },
  auth: { 'zh-CN': 'API Key 不对，或没填', 'en-US': 'The API key is invalid or missing' },
  forbidden: { 'zh-CN': '权限不够，操作被拒绝', 'en-US': 'Permission denied for this operation' },
  rateLimit: { 'zh-CN': '请求太快，被限流了', 'en-US': 'Rate limited due to too many requests' },
  notFound: { 'zh-CN': '找不到资源（文件 / API / 页面）', 'en-US': 'Resource not found (file / API / page)' },
  oom: { 'zh-CN': '内存不足，任务被系统终止', 'en-US': 'Out of memory; the task was terminated' },
  config: { 'zh-CN': '还没配置模型 provider', 'en-US': 'No model provider is configured yet' },
  unknown: { 'zh-CN': '执行出错，详情见运行记录', 'en-US': 'Execution failed; see the run history for details' },
}

/** 把原始错误串分类到一个错误签名 id(无命中 → unknown)。 */
export function classifyScheduleError(raw: string): ScheduleErrorId {
  for (const p of PATTERNS) {
    if (p.test.test(raw)) return p.id
  }
  return 'unknown'
}

/**
 * 把原始错误串转成一句人话原因。locale 非 'en-US' 一律落 zh-CN(与渲染端
 * fallbackLocale 口径一致:中文是兜底语言)。
 */
export function humanizeScheduleError(raw: string, locale: string): string {
  const id = classifyScheduleError(raw)
  const entry = MESSAGES[id]
  return locale === 'en-US' ? entry['en-US'] : entry['zh-CN']
}
