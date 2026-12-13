/**
 * The workspace: CUTR's windows, their default layout, resizing, and remembering where the user
 * put them (localStorage). VIEW > RESET WORKSPACE puts everything back.
 */
import { el, trackDrag, place, setTip } from './dom';
import { MWindow } from './widgets';

export interface WinSpec {
  id: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  closable?: boolean;
  resizable?: boolean;
  minW?: number;
  minH?: number;
  /** open at start (default true) */
  open?: boolean;
  /** tabbed window: one pane per tab (MWindow.panes) */
  tabs?: string[];
  onTab?: (i: number) => void;
}

interface Saved {
  x: number;
  y: number;
  w: number;
  h: number;
  open: boolean;
}

const KEY = 'cutr.workspace.v1';

export class Workspace {
  readonly wins = new Map<string, { win: MWindow; spec: WinSpec; onResize: ((w: number, h: number) => void)[] }>();
  private saved: Record<string, Saved> = {};

  constructor(readonly screen: HTMLElement, readonly W: number, readonly H: number) {
    try {
      this.saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Saved>;
    } catch {
      this.saved = {};
    }
    window.addEventListener('pointerup', () => this.save());
  }

  add(spec: WinSpec): MWindow {
    const s = this.saved[spec.id];
    const r = s && spec.resizable ? s : s ? { ...s, w: spec.w, h: spec.h } : null;
    const rect = this.clamp(r ? { x: r.x, y: r.y, w: r.w, h: r.h } : spec, spec);
    const win = new MWindow(this.screen, { title: spec.title, x: rect.x, y: rect.y, w: rect.w, h: rect.h, closable: spec.closable, tabs: spec.tabs, onTab: spec.onTab });
    win.el.dataset.win = spec.id;
    const entry = { win, spec, onResize: [] as ((w: number, h: number) => void)[] };
    this.wins.set(spec.id, entry);
    if (spec.resizable) {
      const g = el('div', 'grip', win.el);
      setTip(g, 'Drag to resize');
      g.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        win.front();
        const w0 = win.o.w, h0 = win.o.h;
        trackDrag(ev, g, ({ dx, dy }) => {
          this.resize(spec.id, Math.round(w0 + dx), Math.round(h0 + dy));
        });
      });
    }
    const open = s ? s.open : spec.open !== false;
    if (!open) win.close();
    return win;
  }

  private clamp(r: { x: number; y: number; w: number; h: number }, spec: WinSpec) {
    const w = Math.max(spec.minW ?? 120, Math.min(this.W, r.w));
    const h = Math.max(spec.minH ?? 60, Math.min(this.H - 16, r.h));
    const x = Math.max(-w + 40, Math.min(this.W - 40, r.x));
    const y = Math.max(16, Math.min(this.H - 20, r.y));
    return { x, y, w, h };
  }

  onResize(id: string, fn: (w: number, h: number) => void): void {
    this.wins.get(id)?.onResize.push(fn);
  }

  resize(id: string, w: number, h: number): void {
    const e = this.wins.get(id);
    if (!e) return;
    const r = this.clamp({ x: e.win.o.x, y: e.win.o.y, w, h }, e.spec);
    e.win.o.w = r.w;
    e.win.o.h = r.h;
    place(e.win.el, e.win.o.x, e.win.o.y, r.w, r.h);
    e.win.body.style.height = r.h - 18 + 'px';
    for (const f of e.onResize) f(r.w, r.h);
  }

  get(id: string): MWindow | undefined {
    return this.wins.get(id)?.win;
  }

  toggle(id: string): void {
    const w = this.get(id);
    if (!w) return;
    if (w.open) w.close();
    else w.show();
    this.save();
  }

  save(): void {
    const out: Record<string, Saved> = {};
    for (const [id, { win }] of this.wins) out[id] = { x: win.o.x, y: win.o.y, w: win.o.w, h: win.o.h, open: win.open };
    this.saved = out;
    try {
      localStorage.setItem(KEY, JSON.stringify(out));
    } catch {
      /* private mode */
    }
  }

  reset(): void {
    localStorage.removeItem(KEY);
    for (const [id, { win, spec }] of this.wins) {
      win.o.x = spec.x;
      win.o.y = spec.y;
      place(win.el, spec.x, spec.y);
      this.resize(id, spec.w, spec.h);
      if (spec.open === false) win.close();
      else win.show();
    }
    this.save();
  }
}

export interface MenuItem {
  label?: string;
  key?: string;
  checked?: () => boolean;
  disabled?: () => boolean;
  action?: () => void;
  sep?: boolean;
  tip?: string;
}

export interface Menu {
  title: string;
  cls?: string;
  items: () => MenuItem[];
}

/** The GEM menu bar: titles that drop down on press, items that fire on release. */
export function buildMenubar(screen: HTMLElement, menus: Menu[]): { bar: HTMLDivElement; status: HTMLDivElement; close: () => void } {
  const bar = el('div', '', screen);
  bar.id = 'menubar';
  bar.setAttribute('role', 'menubar');
  let open: { el: HTMLDivElement; drop: HTMLDivElement } | null = null;
  const close = () => {
    if (!open) return;
    open.el.classList.remove('open');
    open.drop.remove();
    open = null;
  };
  for (const m of menus) {
    const me = el('div', 'menu ' + (m.cls ?? ''), bar, undefined, m.title);
    me.setAttribute('role', 'menuitem');
    me.tabIndex = 0;
    const show = () => {
      close();
      me.classList.add('open');
      const drop = el('div', 'dropdown', me);
      drop.setAttribute('role', 'menu');
      drop.addEventListener('pointerdown', (e) => e.stopPropagation());
      const items: HTMLDivElement[] = [];
      for (const it of m.items()) {
        if (it.sep) {
          el('div', 'sep', drop);
          continue;
        }
        const dis = it.disabled?.() ?? false;
        const d = el('div', 'item' + (it.checked?.() ? ' checked' : '') + (dis ? ' disabled' : ''), drop);
        d.setAttribute('role', 'menuitem');
        d.tabIndex = -1;
        if (it.tip) setTip(d, it.tip);
        el('span', '', d, undefined, it.label ?? '');
        if (it.key) el('span', 'key', d, undefined, it.key);
        const fire = () => {
          if (dis) return;
          close();
          it.action?.();
        };
        d.addEventListener('pointerup', (e) => {
          e.stopPropagation();
          fire();
        });
        d.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fire();
          }
        });
        items.push(d);
      }
      // keyboard: arrows move through the items, Escape closes
      drop.addEventListener('keydown', (e) => {
        const i = items.indexOf(document.activeElement as HTMLDivElement);
        if (e.key === 'ArrowDown') items[(i + 1) % items.length]?.focus();
        else if (e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length]?.focus();
        else if (e.key === 'Escape') {
          close();
          me.focus();
        } else return;
        e.preventDefault();
        e.stopPropagation();
      });
      open = { el: me, drop };
      return items;
    };
    me.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (open?.el === me) close();
      else show();
    });
    me.addEventListener('pointerenter', () => open && open.el !== me && show());
    me.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        show()[0]?.focus();
      }
    });
  }
  const status = el('div', 'status', bar);
  status.setAttribute('role', 'status');
  window.addEventListener('pointerdown', () => close());
  return { bar, status, close };
}
