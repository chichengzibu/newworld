/**
 * New World - 渲染端导航守卫纯函数(inc-66)
 *
 * 【为什么需要】应用的 HTML 渲染面(聊天 markdown、邮件查看器)经 v-html 注入,
 * marked 等会把任意 <a href> 透传进 DOM。渲染端一旦被导航到外部页面,SPA 即被销毁
 * (全部内存状态丢失),注入内容也可借 location 跳转做攻击面。
 *
 * 【守卫口径】will-navigate 只由「页面内发起的导航」触发(链接点击、表单提交、
 * location 赋值);主进程侧 loadURL/loadFile/reload 不触发它,因此不受影响。
 * 本层拦截目标与当前不一致的页内导航;外链经全局 setWindowOpenHandler
 * (target=_blank → shell.openExternal)交给系统浏览器,应用内不需要任何页内导航。
 *
 * 【边界】同页 fragment(#section)不触发 will-navigate,不受影响;
 * 目标与当前一致的 no-op 导航放行(如 location.reload(),无副作用)。
 */
export function shouldBlockNavigation(currentUrl: string, targetUrl: string): boolean {
  if (typeof targetUrl !== 'string' || targetUrl === '') return true
  if (typeof currentUrl !== 'string' || currentUrl === '') return true
  return targetUrl !== currentUrl
}
