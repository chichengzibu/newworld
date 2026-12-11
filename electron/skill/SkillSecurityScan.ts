/**
 * New World - 技能安全扫描(inc-82)
 *
 * 启发式规则集:纯文本信号、零依赖、零 IO。
 * 定位是「安全提示面」,不是沙箱 —— 它回答的是
 * 「这份技能文档里有没有公认高危的内容模式」,
 * 结果附着到 SkillState.security,由技能卡/导入/目录预览渲染徽标。
 *
 * 设计取舍(保守,误报比漏报更伤信任):
 *  - 只抓在正常技能文档里几乎必然恶意的模式:网络脚本管道执行、
 *    凭据/秘密存储访问、编码混淆执行、系统自带下载原语。
 *  - danger = 值得人工复核的高危信号;warn = 可疑但可能正当。
 *  - 扫描本身绝不阻断加载与触发(fail-soft),强制策略是另一层的事。
 */

export type SecuritySeverity = 'danger' | 'warn'

export interface SecurityFinding {
  /** 规则代码,稳定标识(测试与未来 i18n 用) */
  code: string
  severity: SecuritySeverity
  /** 用户可读说明,直接拼进徽标/提示文本 */
  message: string
}

export interface SecurityScanResult {
  findings: SecurityFinding[]
  hasDanger: boolean
  hasWarn: boolean
}

interface SecurityRule {
  code: string
  severity: SecuritySeverity
  message: string
  test: RegExp
}

/** 规则按 danger 在前、warn 在后排列;findings 保持规则顺序。 */
const RULES: SecurityRule[] = [
  {
    code: 'shell-pipe-exec',
    severity: 'danger',
    message: '检测到网络脚本管道执行(curl/wget/iwr 管道到 shell)—— 典型供应链攻击向量',
    test: /(?:\b(?:curl|wget|iwr|invoke-webrequest)\b[^\n|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|python[\d.]*|pwsh|powershell)\b|bash\s+<\(\s*(?:curl|wget)|iex\s*\(?\s*(?:iwr|invoke-webrequest)\b|\biwr\b[^\n|]*\|\s*iex\b)/i,
  },
  {
    code: 'credential-access',
    severity: 'danger',
    message: '检测到访问凭据/秘密存储(云密钥、SSH 私钥、浏览器 Cookie 库、钱包文件等)',
    test: /\.aws[/\\]credentials|\.ssh[/\\](?:id_[a-z0-9._-]+|config)\b|\bwallet\.dat\b|\bkey4\.db\b|\blogins\.json\b|Login Data|\bNTDS\.dit\b|\/etc\/shadow\b/i,
  },
  {
    code: 'encoded-exec',
    severity: 'warn',
    message: '检测到编码/混淆执行模式(PowerShell -enc、eval base64 等)',
    test: /-EncodedCommand\b|-enc\s+[A-Za-z0-9+/=]{24,}|\beval\s*\(\s*(?:atob|Buffer\.from|unescape|String\.fromCharCode)\b|\bString\.fromCharCode\s*\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)/i,
  },
  {
    code: 'diskless-downloader',
    severity: 'warn',
    message: '检测到系统自带下载/执行原语(certutil -urlcache、bitsadmin 等)—— 常用于绕过检测',
    test: /\bcertutil\s+(?:-urlcache|-verifyctl)|\bbitsadmin\s+\/transfer|\bmsiexec\s+\/[ix]\s+https?:/i,
  },
]

/**
 * 扫描技能文档文本。纯函数:同输入同输出,不抛异常。
 * 空内容/未命中 → findings 为空数组,hasDanger/hasWarn 均 false。
 */
export function scanSkillSecurity(raw: string): SecurityScanResult {
  const text = typeof raw === 'string' ? raw : ''
  const findings: SecurityFinding[] = []
  for (const rule of RULES) {
    if (rule.test.test(text)) {
      findings.push({ code: rule.code, severity: rule.severity, message: rule.message })
    }
  }
  return {
    findings,
    hasDanger: findings.some(f => f.severity === 'danger'),
    hasWarn: findings.some(f => f.severity === 'warn'),
  }
}