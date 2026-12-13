/* Adapted from The Breakery (https://github.com/clickysteve/the-breakery, MIT, (c) The Breakery contributors), src/ui/dom.ts, for CUTR. */
/** Tiny DOM helpers for the fixed-coordinate "screen" (the same approach as emmm). */

/** Current screen scale (logical px → CSS px). Set by main.ts. */
export const view = { scale: 1 };

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement | null, rect?: [number, number, number?, number?], text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (rect) place(e, ...rect);
  if (text !== undefined) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

export function place(e: HTMLElement, x: number, y: number, w?: number, h?: number): HTMLElement {
  e.style.left = x + 'px';
  e.style.top = y + 'px';
  if (w !== undefined) e.style.width = w + 'px';
  if (h !== undefined) e.style.height = h + 'px';
  return e;
}

export function label(parent: HTMLElement, x: number, y: number, text: string, cls = ''): HTMLDivElement {
  return el('div', 'label ' + cls, parent, [x, y], text);
}

/** An inline SVG element sized w×h with crisp edges. */
export function svgEl(w: number, h: number, inner = '', cls = ''): SVGSVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('width', String(w));
  s.setAttribute('height', String(h));
  s.setAttribute('viewBox', `0 0 ${w} ${h}`);
  s.setAttribute('shape-rendering', 'crispEdges');
  if (cls) s.setAttribute('class', cls);
  s.innerHTML = inner;
  return s;
}

/** Pointer position in the element's logical coordinates. */
export function localPoint(e: Element, ev: { clientX: number; clientY: number }): { x: number; y: number; w: number; h: number } {
  const r = e.getBoundingClientRect();
  const s = view.scale;
  return { x: (ev.clientX - r.left) / s, y: (ev.clientY - r.top) / s, w: r.width / s, h: r.height / s };
}

/** Track a pointer drag after pointerdown, in logical pixels. */
export function trackDrag(start: PointerEvent, target: Element, move: (d: { dx: number; dy: number; ev: PointerEvent }) => void, up?: (d: { moved: boolean; ev: PointerEvent }) => void): void {
  const sx = start.clientX;
  const sy = start.clientY;
  let moved = false;
  try {
    (target as HTMLElement).setPointerCapture(start.pointerId);
  } catch {
    /* ignore */
  }
  const onMove = (ev: PointerEvent) => {
    const dx = (ev.clientX - sx) / view.scale;
    const dy = (ev.clientY - sy) / view.scale;
    if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
    move({ dx, dy, ev });
  };
  const onUp = (ev: PointerEvent) => {
    target.removeEventListener('pointermove', onMove as EventListener);
    target.removeEventListener('pointerup', onUp as EventListener);
    target.removeEventListener('pointercancel', onUp as EventListener);
    up?.({ moved, ev });
  };
  target.addEventListener('pointermove', onMove as EventListener);
  target.addEventListener('pointerup', onUp as EventListener);
  target.addEventListener('pointercancel', onUp as EventListener);
}

/** Set an element's tooltip text (shown by the shared tooltip layer, see tooltip.ts). */
export function setTip(e: Element, text: string): void {
  const h = e as HTMLElement;
  if (h.dataset.tip !== text) h.dataset.tip = text;
  if (e.hasAttribute('title')) e.removeAttribute('title');
}

export const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
