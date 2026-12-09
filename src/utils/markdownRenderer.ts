/**
 * New World - Markdown 渲染器(P1-6 惰性加载管线)
 *
 * 自 Chat.vue 机械抽出(代码结构整理):marked + highlight.js/core 首次渲染消息时
 * 再加载,用 lib/core(不带全语言注册)仅按需注册 10 种常用语言,避免 import
 * 'highlight.js' 触发全 190+ 语言自动注册 (chunk ~947KB)。
 * 异步加载完成前 renderMarkdown 返回转义后纯文本兜底,不让用户看到空白;
 * 加载完成后 marked 解析结果经 DOMPurify 消毒(inc-65):marked 默认透传原始 HTML,
 * 工具结果经提示注入被模型回显时不允许直达 v-html。
 * 调用方可提前 void ensureMarkdownLoaded() 利用 idle 时间预热。
 */
let markedInstance: typeof import('marked')['marked'] | null = null;
let hljsInstance: typeof import('highlight.js').default | null = null;
let purifyInstance: typeof import('dompurify').default | null = null;
let markdownReady: Promise<void> | null = null;
export async function ensureMarkdownLoaded(): Promise<void> {
  if (markdownReady) return markdownReady;
  markdownReady = (async () => {
    // 静态导入 (避免动态模板字符串在浏览器运行时的 specifier 解析失败:
    //   "Failed to resolve module specifier 'highlight.js/lib/languages/javascript'")
    // 浏览器原生 dynamic import 不支持裸路径模板字符串拼接, 必须静态化或用 import.meta.glob
    const [{ marked }, hljsMod, purifyMod, jsLang, tsLang, pyLang, javaLang, goLang,
      jsonLang, xmlLang, sqlLang, bashLang, cssLang] = await Promise.all([
      import('marked'),
      import('highlight.js/lib/core'),
      import('dompurify'),
      import('highlight.js/lib/languages/javascript'),
      import('highlight.js/lib/languages/typescript'),
      import('highlight.js/lib/languages/python'),
      import('highlight.js/lib/languages/java'),
      import('highlight.js/lib/languages/go'),
      import('highlight.js/lib/languages/json'),
      import('highlight.js/lib/languages/xml'),
      import('highlight.js/lib/languages/sql'),
      import('highlight.js/lib/languages/bash'),
      import('highlight.js/lib/languages/css'),
    ])
    hljsInstance = hljsMod.default
    purifyInstance = purifyMod.default
    // 注册常用 10 种语言
    hljsInstance.registerLanguage('javascript', jsLang.default)
    hljsInstance.registerLanguage('typescript', tsLang.default)
    hljsInstance.registerLanguage('python', pyLang.default)
    hljsInstance.registerLanguage('java', javaLang.default)
    hljsInstance.registerLanguage('go', goLang.default)
    hljsInstance.registerLanguage('json', jsonLang.default)
    hljsInstance.registerLanguage('xml', xmlLang.default)
    hljsInstance.registerLanguage('sql', sqlLang.default)
    hljsInstance.registerLanguage('bash', bashLang.default)
    hljsInstance.registerLanguage('css', cssLang.default)
    marked.setOptions({ breaks: true, gfm: true })
    marked.use({
      renderer: {
        /**
         * marked >= 13 的 code 渲染器收到的是 Tokens.Code 对象 ({ text, lang, escaped }),
         * 不是旧版的 (code, lang) 位置参数 —— 旧签名会让所有围栏代码块渲染抛错
         * (类型断言掩盖过该不匹配, 2026-12-08 由 markdown-renderer 单测暴露并修复)。
         */
        code({ text, lang }: { text: string; lang?: string; escaped?: boolean }): string {
          if (lang && hljsInstance!.getLanguage(lang)) {
            return `<pre><code class="hljs language-${lang}">${hljsInstance!.highlight(text, { language: lang }).value}</code></pre>`
          }
          // 未知 / 未注册语言: 跳过高亮,escape HTML
          return `<pre><code class="hljs">${escapeHtml(text)}</code></pre>`
        }
      }
    } as unknown as Parameters<typeof marked.use>[0])
    markedInstance = marked
  })()
  return markdownReady
}

/**
 * inc-65: marked 解析输出的消毒配置。
 * 显式黑名单禁掉可执行/表单/嵌入类标签与 srcdoc/formaction 属性;
 * javascript: 等危险 URI 由 DOMPurify 默认协议白名单拦截,无需重复配置。
 * KEEP_CONTENT=false: 被禁标签的内容一并丢弃(如 script 正文),不留 inert 残文。
 */
const SANITIZE_CONFIG: import('dompurify').Config = {
  FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base', 'template'],
  FORBID_ATTR: ['srcdoc', 'formaction'],
  ALLOW_DATA_ATTR: false,
  KEEP_CONTENT: false,
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
}

/**
 * 渲染一条 Markdown 消息为 HTML。
 */
export function renderMarkdown(content: string): string {
  // 异步加载时 fallback: 简单转义,不让用户看到空白
  if (!markedInstance) {
    // 异步触发加载,本次返回转义后纯文本
    void ensureMarkdownLoaded();
    return content.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
  }
  // inc-65: marked 默认透传原始 HTML,解析结果必须消毒后才能交给 v-html
  return purifyInstance!.sanitize(markedInstance.parse(content) as string, SANITIZE_CONFIG);
}
