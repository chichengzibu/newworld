/**
 * New World - electron/channel/FeishuExternalKey(inc-321)
 * ═══════════════════════════════════════════════════════════════
 * 飞书外部资源键归一 —— openclaw extensions/feishu/src/external-keys.ts 融合等价。
 *
 * 【对标取证(归档 .tmp-build-logs/inc321-openclaw-feishu-external-keys.ts, 372B 活体实取)】
 *  - FEISHU_EXTERNAL_KEY_PATTERN: 非空 + 无首尾空白 + 无 ..(路径穿越守卫) +
 *    无控制字符/代理对/正斜杠/反斜杠 + ≤512 字符;
 *  - normalizeFeishuExternalKey: 非字符串 → undefined; trim → 模式校验。
 *  - 消费面: post 附件收集(FeishuPostContent) + 媒体资源下载(FeishuMedia) ——
 *    键未来参与文件路径, 守卫是安全前置。
 */

/** openclaw FEISHU_EXTERNAL_KEY_PATTERN 等价(路径穿越 + 字符集守卫 + 512 上限) */
export const FEISHU_EXTERNAL_KEY_PATTERN = /^(?!\s)(?![\s\S]*\s$)(?![\s\S]*\.\.)[^\p{Cc}\p{Cs}/\\]{1,512}$/u

/** openclaw normalizeFeishuExternalKey 等价: 非字符串 → undefined; trim → 模式校验 */
export function normalizeFeishuExternalKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim()
  return FEISHU_EXTERNAL_KEY_PATTERN.test(normalized) ? normalized : undefined
}
