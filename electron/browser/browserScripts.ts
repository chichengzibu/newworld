/**
 * browserScripts — 两种后端（WebContentsView / CDP）共享的 DOM 注入脚本
 * ═══════════════════════════════════════════════════════════════
 * 这些脚本是纯 JS 字符串，在目标页面的 frame 上下文执行：
 *   · 内置后端：WebFrameMain.executeJavaScript(script, true)
 *   · CDP 后端：Runtime.evaluate({ expression: script, returnByValue: true })
 * 抽成共享模块的唯一目的：**保证两后端的元素标记/ref 语义零漂移**。
 * 改这里 = 两种后端同时生效，杜绝"内置能用、CDP 不行"的分叉。
 */

/** 给【单个 frame】里的元素打 data-nw-ref 标记的脚本 */
export const TAG_SCRIPT = `((cfg) => {
  const sel = 'a,button,input,textarea,select,[role="button"],[role="link"],[contenteditable="true"],h1,h2,h3';
  const out = [];
  const walker = (root) => {
    const els = Array.from(root.querySelectorAll(sel));
    for (const el of els) {
      if (out.length >= cfg.max) return;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) continue;
      const ref = 'nw' + out.length;
      el.setAttribute('data-nw-ref', ref);
      el.setAttribute('data-nw-ref-gen', String(cfg.gen));
      out.push({
        ref, tag: el.tagName.toLowerCase(),
        text: (el.innerText || el.textContent || '').trim().slice(0, 120),
        placeholder: el.getAttribute('placeholder') || '',
        href: el.getAttribute('href') || '',
        type: el.getAttribute('type') || '',
        visible: true
      });
      if (el.shadowRoot) walker(el.shadowRoot);
    }
    for (const host of Array.from(root.querySelectorAll('*'))) {
      if (out.length >= cfg.max) break;
      if (host.shadowRoot && !els.includes(host)) walker(host.shadowRoot);
    }
  };
  walker(document);
  return out;
})`

/** 操作前校验 ref：存在 / 代次匹配 / 可见 / 未禁用 / 视口内 / 未被遮挡 */
export const CHECK_REF_SCRIPT = `((cfg) => {
  const byRef = (root) => {
    const hit = root.querySelector('[data-nw-ref=' + JSON.stringify(cfg.ref) + ']');
    if (hit) return hit;
    for (const host of Array.from(root.querySelectorAll('*'))) {
      if (host.shadowRoot) { const inner = byRef(host.shadowRoot); if (inner) return inner; }
    }
    return null;
  };
  const el = byRef(document);
  if (!el) return { ok: false, reason: 'NOT_FOUND' };
  if (el.getAttribute('data-nw-ref-gen') !== cfg.gen) return { ok: false, reason: 'STALE' };
  const st = window.getComputedStyle(el);
  if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return { ok: false, reason: 'HIDDEN' };
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return { ok: false, reason: 'DISABLED' };
  const r = el.getBoundingClientRect();
  if (r.width <= 0 && r.height <= 0) return { ok: false, reason: 'HIDDEN' };
  const vw = window.innerWidth, vh = window.innerHeight;
  if (r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh) return { ok: false, reason: 'OUT_OF_VIEWPORT' };
  const x = Math.min(Math.max(r.left + r.width / 2, 0), Math.max(vw - 1, 0));
  const y = Math.min(Math.max(r.top + r.height / 2, 0), Math.max(vh - 1, 0));
  let hit = document.elementFromPoint(x, y);
  if (hit && hit.shadowRoot) hit = hit.shadowRoot.elementFromPoint(x, y) || hit;
  if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) return { ok: false, reason: 'OBSCURED' };
  return { ok: true };
})`

/** 在 shadow DOM 里按 ref 找元素（click/fill 共用） */
export const FIND_BY_REF_SCRIPT = `((ref) => {
  const byRef = (root) => {
    const hit = root.querySelector('[data-nw-ref=' + JSON.stringify(ref) + ']');
    if (hit) return hit;
    for (const host of Array.from(root.querySelectorAll('*'))) {
      if (host.shadowRoot) { const inner = byRef(host.shadowRoot); if (inner) return inner; }
    }
    return null;
  };
  return byRef(document);
})`

export const REF_FAIL_HINT: Record<string, string> = {
  NOT_FOUND: '元素不存在',
  STALE: 'ref 代次已过期（页面在快照后发生了变化）',
  HIDDEN: '元素不可见',
  DISABLED: '元素被禁用',
  OUT_OF_VIEWPORT: '元素在视口外，请先 scroll',
  OBSCURED: '元素被其它元素遮挡（如弹窗 / cookie 提示条）',
}

/** `f<idx>-nw<n>` → { frameIdx, innerRef }；裸 `nw<n>` 视作主帧 */
export function parseRef(ref: string): { frameIdx: number; innerRef: string } | null {
  const m = /^f(\d+)-(nw\d+)$/.exec(ref)
  if (m) return { frameIdx: Number(m[1]), innerRef: m[2] }
  if (/^nw\d+$/.test(ref)) return { frameIdx: 0, innerRef: ref }
  return null
}

/** fill 用的 value setter + input/change 事件脚本（两后端共享） */
export function fillScript(innerRef: string, value: string): string {
  return `(() => {
    const el = (${FIND_BY_REF_SCRIPT})(${JSON.stringify(innerRef)});
    if (!el) return false;
    const tag = el.tagName.toLowerCase();
    const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype
      : tag === 'select' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    setter?.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`
}
