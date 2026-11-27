// 极简 DOM 构建与 toast
type ElProps<K extends keyof HTMLElementTagNameMap> = {
  class?: string;
  style?: string | Partial<CSSStyleDeclaration>;
  dataset?: Record<string, string>;
} & {
  [P in Exclude<keyof HTMLElementTagNameMap[K], 'style' | 'constructor'>]?: unknown;
};

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps<K> = {} as ElProps<K>,
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    if (k === 'class') el.className = v as string;
    else if (k === 'style') el.setAttribute('style', v as string);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (typeof v === 'number' || typeof v === 'boolean') {
      // input min/max/step、selected 等反射属性以字符串/布尔形式写入
      try {
        (el as Record<string, unknown>)[k] = v;
      } catch {
        el.setAttribute(k, String(v));
      }
      if (typeof v === 'number') el.setAttribute(k, String(v));
    } else (el as Record<string, unknown>)[k] = v;
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

let toastWrap: HTMLDivElement | null = null;

export function toast(message: string, kind: 'info' | 'good' | 'bad' = 'info', duration = 2600): void {
  if (!toastWrap) {
    toastWrap = h('div', { class: 'toast-wrap' });
    document.body.append(toastWrap);
  }
  const el = h('div', { class: `toast ${kind === 'info' ? '' : kind}` }, message);
  toastWrap.append(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.3s';
    setTimeout(() => el.remove(), 320);
  }, duration);
}

export function clearChildren(el: HTMLElement): void {
  el.replaceChildren();
}
