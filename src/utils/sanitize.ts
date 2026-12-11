/**
 * New World - HTML 消毒共享模块(inc-65 聊天渲染 / inc-66 邮件查看)
 *
 * 【为什么共享】应用有两处 HTML 渲染面:聊天 markdown(marked 解析结果,
 * 默认透传原始 HTML)与邮件 HTML 正文展示。二者都经 v-html 注入 DOM,而渲染
 * 进程持有 contextBridge —— XSS 即等于全 IPC 访问。消毒口径必须统一、可审计。
 *
 * 【口径】黑名单式加固(非白名单重写):
 *   · SANITIZE_CONFIG —— 聊天:禁 14 类可执行/表单/嵌入标签,剥 srcdoc/formaction。
 *   · EMAIL_SANITIZE_CONFIG —— 邮件:在聊天基础上再禁 img/video/audio 等全部
 *     远程资源加载标签与 style 属性(CSS url() 同样可触发远程加载),
 *     不允许跟踪像素与请求侧信道。
 *   · javascript: 等危险 URI 由 DOMPurify 默认协议白名单拦截。
 *   · KEEP_CONTENT=false:被禁标签内容整体丢弃,不留 inert 残文。
 *   · <a> 统一 target=_blank + rel=noopener noreferrer:点击经全局
 *     setWindowOpenHandler 交系统浏览器;页内导航由 navigationGuard 拦截。
 */
import type { Config, DOMPurify as DOMPurifyInstance } from 'dompurify'

/** 聊天渲染消毒配置(inc-65) */
export const SANITIZE_CONFIG: Config = {
  // DOMPurify 3.5 默认不允许 target 属性；钩子统一给 <a> 加 target=_blank 交系统浏览器，需显式放行
  ADD_ATTR: ['target'],
  FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base', 'template'],
  FORBID_ATTR: ['srcdoc', 'formaction'],
  ALLOW_DATA_ATTR: false,
  KEEP_CONTENT: false,
}

/** 邮件正文消毒配置(inc-66):比聊天更严 —— 不允许任何远程资源加载 */
export const EMAIL_SANITIZE_CONFIG: Config = {
  ADD_ATTR: ['target'],
  FORBID_TAGS: [
    'script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base', 'template',
    'img', 'video', 'audio', 'source', 'track', 'frame', 'frameset', 'applet', 'picture',
  ],
  FORBID_ATTR: ['srcdoc', 'formaction', 'srcset', 'style'],
  ALLOW_DATA_ATTR: false,
  KEEP_CONTENT: false,
}

let anchorHookInstalled = false

/**
 * 用给定 DOMPurify 实例消毒。首次调用时为该实例安装 <a> 钩子(幂等):
 * 链接统一加 target=_blank + rel=noopener noreferrer,点击交系统浏览器。
 */
export function sanitizeHtml(purify: DOMPurifyInstance, html: string, config: Config): string {
  if (!anchorHookInstalled) {
    anchorHookInstalled = true
    purify.addHook('afterSanitizeElements', (node) => {
      // nodeName 判定跨 realm 安全（jsdom / 渲染进程 / 测试环境）
      if (node.nodeName === 'A' && node instanceof Element) {
        node.setAttribute('target', '_blank')
        node.setAttribute('rel', 'noopener noreferrer')
      }
    })
  }
  return purify.sanitize(html, config)
}
