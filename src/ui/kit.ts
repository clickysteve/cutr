/**
 * Small building blocks for CUTR's control windows, in the 1-bit language: labelled range bars in
 * real units (double-click the label or right-click the bar to reset), Atari checkboxes,
 * segmented radio rows and colour swatches. Video colours shown in swatches are full colour.
 */
import { el, setTip, view } from './dom';
import { Button, RangeBar } from './widgets';

export interface SliderOpts {
  label: string;
  tip: string;
  min: number;
  max: number;
  /** the value that changes nothing (reset) */
  neutral: number;
  get: () => number;
  set: (v: number, final: boolean) => void;
  digits?: number;
  /** label column width */
  lw?: number;
}

export interface Slider {
  bar: RangeBar;
  label: HTMLDivElement;
  update(): void;
}

/** A labelled range bar in real units: typing takes the shown units. */
export function slider(parent: HTMLElement, x: number, y: number, w: number, o: SliderOpts): Slider {
  const lw = o.lw ?? 78;
  const span = o.max - o.min;
  const dg = o.digits ?? 2;
  const lab = el('div', 'label small ctl-label', parent, [x, y + 3, lw], o.label);
  setTip(lab, `${o.tip} Double-click the name to reset it.`);
  const bar = new RangeBar(parent, [x + lw, y, w - lw, 14], {
    label: o.label,
    tip: o.tip,
    get: () => (o.get() - o.min) / span,
    set: (v, final) => o.set(Math.round((o.min + v * span) * 10 ** dg) / 10 ** dg, final),
    format: (v) => (o.min + v * span).toFixed(dg),
    parse: (t) => (/^-?\d*\.?\d+$/.test(t.trim()) ? Math.max(0, Math.min(1, (Number(t) - o.min) / span)) : null),
    editText: (v) => (o.min + v * span).toFixed(dg),
    origin: o.neutral > o.min && o.neutral < o.max ? (o.neutral - o.min) / span : undefined,
  });
  const reset = () => {
    o.set(o.neutral, true);
    bar.update();
  };
  lab.addEventListener('dblclick', reset);
  bar.el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    reset();
  });
  return { bar, label: lab, update: () => bar.update() };
}

/** An Atari checkbox: a box with a cross, then its label. */
export function check(parent: HTMLElement, x: number, y: number, w: number, label: string, tip: string, get: () => boolean, set: (v: boolean) => void): { el: HTMLDivElement; update(): void; set disabled(v: boolean) } {
  const box = el('div', 'chk', parent, [x, y, w, 12]);
  box.setAttribute('role', 'checkbox');
  box.tabIndex = 0;
  el('span', 'chk-box', box);
  el('span', 'chk-text', box, undefined, label);
  setTip(box, tip);
  const update = () => {
    const on = get();
    box.classList.toggle('on', on);
    box.setAttribute('aria-checked', String(on));
  };
  const toggle = () => {
    if (box.classList.contains('disabled')) return;
    set(!get());
    update();
  };
  box.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    toggle();
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      toggle();
    }
  });
  update();
  return {
    el: box,
    update,
    set disabled(v: boolean) {
      box.classList.toggle('disabled', v);
    },
  };
}

/** A row of radio buttons (the chosen one inverted). */
export function seg<T extends string>(parent: HTMLElement, x: number, y: number, w: number, h: number, opts: { id: T; label: string; tip: string }[], get: () => T, set: (v: T) => void): { update(): void; buttons: Button[] } {
  const bw = Math.floor((w - (opts.length - 1) * 2) / opts.length);
  const buttons = opts.map((o, i) => new Button(parent, [x + i * (bw + 2), y, bw, h], o.label, { tip: o.tip, onPress: () => { set(o.id); update(); } }));
  buttons.forEach((b) => b.el.setAttribute('role', 'radio'));
  const update = () => {
    const v = get();
    opts.forEach((o, i) => (buttons[i]!.on = o.id === v));
  };
  update();
  return { update, buttons };
}

/** A heading rule across a window. */
export function heading(parent: HTMLElement, x: number, y: number, w: number, text: string): HTMLDivElement {
  const h = el('div', 'kit-head', parent, [x, y, w, 11]);
  el('span', '', h, undefined, text);
  return h;
}

/** A strip of video colours (full colour, never themed). */
export function swatches(parent: HTMLElement, rect: [number, number, number, number], cols: string[]): HTMLDivElement {
  const s = el('div', 'swatches', parent, rect);
  fillSwatches(s, cols);
  return s;
}

export function fillSwatches(s: HTMLElement, cols: string[]): void {
  s.replaceChildren();
  for (const c of cols) {
    const d = document.createElement('div');
    d.style.background = c;
    s.appendChild(d);
  }
}

export interface CtxItem {
  label?: string;
  sep?: boolean;
  disabled?: boolean;
  tip?: string;
  action?: () => void;
}

let openCtx: HTMLDivElement | null = null;
/** Close the context menu, if one is open. */
export function closeContextMenu(): void {
  openCtx?.remove();
  openCtx = null;
}

/** A right-click menu at the pointer, in the GEM style. Any click elsewhere or ESC closes it. */
export function contextMenu(screen: HTMLElement, ev: { clientX: number; clientY: number }, items: CtxItem[]): void {
  closeContextMenu();
  if (!items.length) return;
  const r = screen.getBoundingClientRect();
  const s = view.scale;
  const m = el('div', 'ctx-menu', screen);
  m.setAttribute('role', 'menu');
  for (const it of items) {
    if (it.sep) { el('div', 'sep', m); continue; }
    const row = el('div', 'item' + (it.disabled ? ' disabled' : ''), m, undefined, it.label ?? '');
    row.setAttribute('role', 'menuitem');
    if (it.tip) setTip(row, it.tip);
    row.addEventListener('pointerup', (e) => {
      e.stopPropagation();
      if (it.disabled) return;
      closeContextMenu();
      it.action?.();
    });
  }
  const sw = screen.offsetWidth, sh = screen.offsetHeight;
  let x = (ev.clientX - r.left) / s, y = (ev.clientY - r.top) / s;
  if (x + m.offsetWidth > sw) x = Math.max(0, sw - m.offsetWidth - 2);
  if (y + m.offsetHeight > sh) y = Math.max(0, sh - m.offsetHeight - 2);
  m.style.left = x + 'px';
  m.style.top = y + 'px';
  openCtx = m;
  const away = (e: Event) => {
    if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
    if (e.target instanceof Node && m.contains(e.target)) return;
    closeContextMenu();
    window.removeEventListener('pointerdown', away, true);
    window.removeEventListener('keydown', away, true);
  };
  setTimeout(() => {
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', away, true);
  }, 0);
}
