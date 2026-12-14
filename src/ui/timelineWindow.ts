/**
 * TIMELINE: the song and the generated video, lane by lane.
 *
 *   RULER       bars (or seconds in free time), the loop region (shift-drag), the playhead
 *   AUDIO       the waveform, with the beat grid
 *   STRUCTURE   the song's sections (drag a boundary to move it)
 *   SCENES      one per section (click to select; shift-click adds)
 *   SHOTS       cuts and transitions (click to select; drag a cut to move it)
 *   TITLES      typography over the picture
 *   EVENTS      flashes, bends, stutters, strobes
 *   COLOUR      colour treatments (shot, scene, region) and the COLOUR lane's keys
 *   AUTOMATION  the selected shot's parameter automation
 *
 * Held shots show a bar over the shots they hold across. Right-click anything for its commands.
 *
 * Drawn on a canvas: a cached layer for everything but the playhead, redrawn when the project,
 * selection or view changes; the playhead is drawn over it on every tick.
 */
import type { App } from '../app/app';
import { fmtTime } from '../app/app';
import { moveCut, moveSectionBoundary } from '../timeline/edit';
import { sourceValue, type TimelineShot } from '../timeline/evaluate';
import { el, localPoint, setTip, trackDrag, view } from './dom';
import { contextMenu, type CtxItem } from './kit';
import { Button } from './widgets';
import type { Workspace } from './workspace';

const HEAD = 70;
const TOOL = 20;
const SCROLL = 10;

interface Lane {
  id: 'ruler' | 'audio' | 'structure' | 'scenes' | 'shots' | 'titles' | 'events' | 'colour' | 'auto';
  name: string;
  h: number;
  grow?: number;
}

const LANES: Lane[] = [
  { id: 'ruler', name: 'BARS', h: 16 },
  { id: 'audio', name: 'AUDIO', h: 40, grow: 0.5 },
  { id: 'structure', name: 'STRUCTURE', h: 18 },
  { id: 'scenes', name: 'SCENES', h: 16 },
  { id: 'shots', name: 'SHOTS', h: 36, grow: 0.5 },
  { id: 'titles', name: 'TITLES', h: 14 },
  { id: 'events', name: 'EVENTS', h: 14 },
  { id: 'colour', name: 'COLOUR', h: 14 },
  { id: 'auto', name: 'AUTOMATION', h: 36 },
];

interface Colors {
  ink: string;
  paper: string;
  sel: string;
  dim: string;
  act: string;
  desk: string;
}

function readColors(): Colors {
  const cs = getComputedStyle(document.documentElement);
  const g = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
  return { ink: g('--ink', '#000'), paper: g('--paper', '#fff'), sel: g('--selection', '#000'), dim: g('--dim', '#000'), act: g('--activity', '#000'), desk: g('--desktop', '#000') };
}

/** 1-bit fill patterns as canvas patterns. */
function patterns(ctx: CanvasRenderingContext2D, ink: string, paper: string) {
  const mk = (cells: [number, number][], size: number) => {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const x = c.getContext('2d')!;
    x.fillStyle = paper;
    x.fillRect(0, 0, size, size);
    x.fillStyle = ink;
    for (const [a, b] of cells) x.fillRect(a, b, 1, 1);
    return ctx.createPattern(c, 'repeat')!;
  };
  return {
    grey: mk([[0, 0], [1, 1]], 2),
    light: mk([[0, 0], [2, 2]], 4),
    dots: mk([[1, 1]], 4),
    hatch: mk([[3, 0], [2, 1], [1, 2], [0, 3]], 4),
    vert: mk([[0, 0], [0, 1], [0, 2], [0, 3]], 3),
  };
}

export type TimelineTarget = { kind: 'shot'; id: string } | { kind: 'scene'; id: string } | { kind: 'region' } | { kind: 'time'; t: number };

export function timelineWindow(ws: Workspace, app: App, hooks: { openInspector: () => void; contextItems?: (target: TimelineTarget, t: number) => CtxItem[]; dropItem?: (data: DataTransfer, t: number, shotId: string | null) => boolean; dropType?: string }) {
  const win = ws.add({ id: 'timeline', title: 'TIMELINE', x: 4, y: 424, w: 1272, h: 314, resizable: true, minW: 400, minH: 200 });
  const b = win.body;
  const tools = el('div', 'tl-tools', b, [0, 0]);
  const canvas = el('canvas', 'tl-canvas', b);
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Timeline. Click to seek, shift-drag on the ruler to choose a region, click a shot or scene to select it.');
  const ctx = canvas.getContext('2d')!;
  const layer = document.createElement('canvas');
  const lctx = layer.getContext('2d')!;
  const info = el('div', 'tl-info', tools);

  const st = {
    t0: 0,
    pps: 10,
    snap: true,
    follow: true,
    fitted: false,
    w: 0,
    h: 0,
    k: 1,
    hover: -1 as number,
    lanes: [] as (Lane & { y: number; hh: number })[],
  };
  let colors = readColors();
  let pats = patterns(lctx, colors.ink, colors.paper);
  let dirty = true;

  const tb = (x: number, w: number, text: string, tip: string, fn: () => void) => new Button(tools, [x, 2, w, 15], text, { tip, onPress: fn });
  tb(2, 22, '-', 'Zoom out (-)', () => zoom(1 / 1.5));
  tb(26, 22, '+', 'Zoom in (+)', () => zoom(1.5));
  tb(50, 30, 'FIT', 'Show the whole song', () => fit());
  const snapB = tb(84, 40, 'SNAP', 'Snap edits to the beat grid (in free time: to onsets)', () => {
    st.snap = !st.snap;
    snapB.on = st.snap;
  });
  snapB.on = true;
  const followB = tb(128, 48, 'FOLLOW', 'Keep the playhead in view while playing', () => {
    st.follow = !st.follow;
    followB.on = st.follow;
  });
  followB.on = true;
  tb(184, 76, 'INSPECT', 'Open the shot inspector for the selection (double-click a shot)', () => hooks.openInspector());
  setTip(info, 'The selection and what is under the pointer');

  function duration(): number {
    return Math.max(1, app.timeline.duration || app.preview.duration || 60);
  }

  function layout(): void {
    const w = win.o.w - 2, h = win.o.h - 18 - TOOL;
    st.w = w;
    st.h = h;
    tools.style.width = w + 'px';
    info.style.left = '270px';
    info.style.width = w - 274 + 'px';
    const fixed = LANES.reduce((s, l) => s + l.h, 0);
    const spare = Math.max(0, h - SCROLL - fixed);
    let y = 0;
    st.lanes = LANES.map((l) => {
      const hh = l.h + Math.floor(spare * (l.grow ?? 0));
      const out = { ...l, y, hh };
      y += hh;
      return out;
    });
    st.k = Math.max(1, Math.round(view.scale * (window.devicePixelRatio || 1)));
    for (const c of [canvas, layer]) {
      c.width = w * st.k;
      c.height = h * st.k;
    }
    Object.assign(canvas.style, { left: '0px', top: TOOL + 'px', width: w + 'px', height: h + 'px' });
    if (!st.fitted) fit();
    dirty = true;
    paint();
  }
  ws.onResize('timeline', layout);

  const xOf = (t: number) => HEAD + (t - st.t0) * st.pps;
  const tOf = (x: number) => st.t0 + (x - HEAD) / st.pps;
  const visW = () => st.w - HEAD;

  function clampView(): void {
    const d = duration();
    st.pps = Math.max(visW() / (d * 1.02), Math.min(400, st.pps));
    st.t0 = Math.max(0, Math.min(st.t0, d - visW() / st.pps * 0.98));
    if (st.t0 < 0) st.t0 = 0;
  }

  function fit(): void {
    st.pps = visW() / (duration() * 1.01);
    st.t0 = 0;
    st.fitted = true;
    clampView();
    dirty = true;
    paint();
  }

  function zoom(f: number, at?: number): void {
    const center = at ?? (app.preview.time >= st.t0 && app.preview.time <= tOf(st.w) ? app.preview.time : tOf(HEAD + visW() / 2));
    const x = xOf(center);
    st.pps *= f;
    clampView();
    st.t0 = center - (x - HEAD) / st.pps;
    clampView();
    dirty = true;
    paint();
  }

  function snapT(t: number, ev?: { altKey: boolean }): number {
    if (!st.snap || ev?.altKey) return t;
    const tl = app.timeline;
    if (!tl.tempo.free) return tl.tempo.snap(t, st.pps > 120 ? 0.25 : st.pps > 40 ? 0.5 : 1);
    const on = app.analysis?.onsets;
    if (!on?.length) return t;
    let best = t, bd = 8 / st.pps;
    for (const o of on) {
      const d = Math.abs(o.time - t);
      if (d < bd) {
        bd = d;
        best = o.time;
      }
    }
    return best;
  }

  // ------------------------------------------------------------------ drawing

  function laneOf(y: number) {
    return st.lanes.find((l) => y >= l.y && y < l.y + l.hh) ?? null;
  }

  function text(c: CanvasRenderingContext2D, s: string, x: number, y: number, maxW?: number, font = '8px Silkscreen, monospace'): void {
    c.font = font;
    if (maxW !== undefined) {
      if (maxW < 8) return;
      let t = s;
      while (t.length > 1 && c.measureText(t).width > maxW) t = t.slice(0, -1);
      if (t !== s && t.length > 1) t = t.slice(0, -1) + '.';
      c.fillText(t, x, y);
    } else c.fillText(s, x, y);
  }

  function drawLayer(): void {
    const c = lctx;
    const { w, h, k } = st;
    c.setTransform(k, 0, 0, k, 0, 0);
    c.imageSmoothingEnabled = false;
    c.textBaseline = 'middle';
    c.fillStyle = colors.paper;
    c.fillRect(0, 0, w, h);
    const p = app.project;
    const tl = app.timeline;
    const t0 = st.t0, t1 = tOf(w);
    const L = Object.fromEntries(st.lanes.map((l) => [l.id, l])) as Record<Lane['id'], Lane & { y: number; hh: number }>;
    const bottom = st.lanes.at(-1)!.y + st.lanes.at(-1)!.hh;

    // grid: beats (dotted) and bars (solid) across the lanes below the ruler
    const gridTop = L.audio.y, gridBottom = bottom;
    if (p.song && !tl.tempo.free) {
      const beats = tl.tempo.beatsIn(Math.max(0, t0), t1);
      const step = st.pps * (60 / (tl.tempo.bpmAt(t0) || 120)) < 4 ? 0 : 1;
      const bars = tl.tempo.barsIn(Math.max(0, t0), t1);
      c.fillStyle = pats.light;
      if (step) for (const bt of beats) c.fillRect(Math.round(xOf(bt)), gridTop, 1, gridBottom - gridTop);
      c.fillStyle = pats.grey;
      for (const bt of bars) c.fillRect(Math.round(xOf(bt)), gridTop, 1, gridBottom - gridTop);
    }

    // loop region
    const r = app.selection.region;
    if (r) {
      c.fillStyle = pats.dots;
      const xa = Math.max(HEAD, xOf(r.start)), xb = Math.min(w, xOf(r.end));
      if (xb > xa) {
        c.save();
        c.globalCompositeOperation = 'multiply';
        c.fillRect(xa, L.ruler.y, xb - xa, bottom);
        c.restore();
      }
    }

    // returned BENDR performances: a bar under the ruler (solid: playing; grey: switched off)
    for (const o of p.performances ?? []) {
      const xa = Math.max(HEAD, xOf(o.start)), xb = Math.min(w, xOf(o.end));
      if (xb <= xa) continue;
      c.fillStyle = o.enabled && !app.bypass.performances ? colors.ink : pats.grey;
      c.fillRect(xa, L.ruler.y + L.ruler.hh - 5, xb - xa, 3);
    }

    // ruler
    c.fillStyle = colors.ink;
    c.fillRect(HEAD, L.ruler.y + L.ruler.hh - 1, w - HEAD, 1);
    if (p.song && !tl.tempo.free) {
      const bars = tl.tempo.barsIn(Math.max(0, t0), t1);
      let lastX = -999;
      for (const bt of bars) {
        const x = Math.round(xOf(bt));
        c.fillRect(x, L.ruler.y + 8, 1, 7);
        const n = Math.floor(tl.tempo.barAt(bt + 1e-3)) + 1;
        if (x - lastX > 26) {
          text(c, String(n), x + 2, L.ruler.y + 5);
          lastX = x;
        }
      }
    } else {
      const span = visW() / st.pps;
      const step = [1, 2, 5, 10, 15, 30, 60, 120].find((s) => (s * visW()) / span > 40) ?? 300;
      for (let t = Math.ceil(t0 / step) * step; t < t1; t += step) {
        const x = Math.round(xOf(t));
        c.fillRect(x, L.ruler.y + 8, 1, 7);
        text(c, fmtTime(t), x + 2, L.ruler.y + 5);
      }
    }
    if (r) {
      c.fillStyle = colors.sel;
      const xa = xOf(r.start), xb = xOf(r.end);
      c.fillRect(xa, L.ruler.y, xb - xa, 3);
    }
    for (const m of p.markers) {
      const x = Math.round(xOf(m.time));
      if (x < HEAD || x > w) continue;
      c.fillStyle = colors.act;
      c.beginPath();
      c.moveTo(x - 3, L.ruler.y);
      c.lineTo(x + 3, L.ruler.y);
      c.lineTo(x, L.ruler.y + 6);
      c.fill();
    }

    // waveform
    const pk = app.peaks;
    if (pk) {
      const mid = L.audio.y + L.audio.hh / 2;
      const amp = L.audio.hh / 2 - 2;
      c.fillStyle = colors.ink;
      for (let x = HEAD; x < w; x++) {
        const ta = tOf(x), tb2 = tOf(x + 1);
        const ia = Math.max(0, Math.floor(ta * app.peakRate)), ib = Math.min(pk.length, Math.ceil(tb2 * app.peakRate));
        let m = 0;
        for (let i = ia; i < ib; i++) if (pk[i]! > m) m = pk[i]!;
        if (ib <= ia && ia < pk.length) m = pk[ia]!;
        const hh = Math.max(m > 0.003 ? 1 : 0, Math.round(Math.sqrt(m) * amp));
        if (hh) c.fillRect(x, mid - hh, 1, hh * 2);
      }
      // drops and builds from the analysis
      const an = app.analysis;
      if (an) {
        c.fillStyle = colors.act;
        for (const d of an.drops) {
          const x = Math.round(xOf(d.time));
          if (x >= HEAD && x < w) {
            c.fillRect(x - 1, L.audio.y, 3, 3);
            text(c, 'DROP', x + 3, L.audio.y + 4);
          }
        }
      }
    } else {
      c.fillStyle = colors.ink;
      text(c, app.busy ? app.busy.label.toUpperCase() : 'DROP A SONG HERE (WAV MP3 FLAC AAC OGG)', HEAD + 8, L.audio.y + L.audio.hh / 2);
    }

    // sections
    p.sections.forEach((s, i) => {
      const xa = Math.max(HEAD, xOf(s.start)), xb = Math.min(w, xOf(s.end));
      if (xb <= xa) return;
      const y = L.structure.y + 1, hh = L.structure.hh - 2;
      c.fillStyle = colors.paper;
      c.fillRect(xa, y, xb - xa, hh);
      c.strokeStyle = colors.ink;
      c.lineWidth = 1;
      c.strokeRect(Math.round(xa) + 0.5, y + 0.5, Math.round(xb - xa) - 1, hh - 1);
      // energy as a dithered bar along the bottom
      c.fillStyle = pats.grey;
      c.fillRect(xa + 1, y + hh - 4, Math.max(0, (xb - xa - 2) * s.energy), 3);
      c.fillStyle = colors.ink;
      const conf = s.confidence >= 0.45 ? '' : '?';
      text(c, `${s.label}${conf}`, xa + 3, y + hh / 2 - 1, xb - xa - 6);
      void i;
    });

    // scenes
    for (const sc of p.scenes) {
      const xa = Math.max(HEAD, xOf(sc.start)), xb = Math.min(w, xOf(sc.end));
      if (xb <= xa) continue;
      const y = L.scenes.y + 1, hh = L.scenes.hh - 2;
      const sel = app.selection.scenes.has(sc.id);
      c.fillStyle = sel ? colors.sel : colors.paper;
      c.fillRect(xa, y, xb - xa, hh);
      c.strokeStyle = colors.ink;
      c.strokeRect(Math.round(xa) + 0.5, y + 0.5, Math.round(xb - xa) - 1, hh - 1);
      c.fillStyle = sel ? colors.paper : colors.ink;
      const sec = p.sections.find((s) => s.id === sc.sectionId);
      const ing = sc.look.ingredients.slice(0, 3).join(' ').toUpperCase();
      text(c, `${sc.locked ? '[L] ' : ''}${sec?.label ?? ''}${sc.take ? ' T' + sc.take : ''}${sc.adjust ? (sc.adjust > 0 ? ' +' : ' -') : ''}  ${ing}`, xa + 3, y + hh / 2, xb - xa - 6);
    }

    // shots
    const sy = L.shots.y + 1, sh = L.shots.hh - 2;
    for (const ts of tl.shots) {
      const s = ts.shot;
      const xa = xOf(s.start), xb = xOf(s.end);
      if (xb < HEAD || xa > w) continue;
      const a = Math.max(HEAD, xa), bb = Math.min(w, xb);
      const sel = app.selection.shots.has(ts.baseId);
      c.fillStyle = sel ? colors.sel : s.source.kind === 'media' ? pats.light : s.source.kind === 'synth' ? pats.dots : s.source.kind === 'text' ? colors.paper : s.source.kind === 'feed' ? pats.hatch : colors.paper;
      c.fillRect(a, sy, bb - a, sh);
      // transition into the shot: a ramp from the previous shot
      const trd = ts.index > 0 ? s.transition.duration : 0;
      if (trd > 0) {
        const xt = xOf(s.start - trd);
        c.fillStyle = sel ? colors.paper : colors.ink;
        c.beginPath();
        c.moveTo(Math.max(HEAD, xt), sy + sh);
        c.lineTo(xa, sy);
        c.lineTo(xa, sy + sh);
        c.closePath();
        c.save();
        c.globalAlpha = 0.35;
        c.fill();
        c.restore();
      }
      c.strokeStyle = colors.ink;
      c.lineWidth = 1;
      c.strokeRect(Math.round(a) + 0.5, sy + 0.5, Math.max(1, Math.round(bb - a) - 1), sh - 1);
      if (xb - xa > 18) {
        const lab = shotLabel(ts);
        c.fillStyle = sel ? colors.paper : colors.ink;
        const tw = xb - xa - 6;
        // a label box so the text reads over the dither
        if (!sel) {
          c.fillStyle = colors.paper;
          c.font = '8px Silkscreen, monospace';
          const mw = Math.min(tw, c.measureText(lab.top).width + 2);
          c.fillRect(a + 2, sy + 2, mw, 9);
          c.fillStyle = colors.ink;
        }
        text(c, lab.top, a + 3, sy + 7, tw);
        if (sh > 24 && xb - xa > 30) {
          if (!sel) {
            c.fillStyle = colors.paper;
            const mw = Math.min(tw, c.measureText(lab.bottom).width + 2);
            c.fillRect(a + 2, sy + 13, mw, 9);
            c.fillStyle = colors.ink;
          }
          text(c, lab.bottom, a + 3, sy + 18, tw);
        }
      }
      if (s.locked || s.edited) {
        c.fillStyle = sel ? colors.paper : colors.ink;
        c.fillRect(Math.min(bb, xb) - 7, sy + sh - 7, 5, 5);
        if (s.edited && !s.locked) {
          c.fillStyle = sel ? colors.sel : colors.paper;
          c.fillRect(Math.min(bb, xb) - 6, sy + sh - 6, 3, 3);
        }
      }
    }

    // holds: a bar along the top of the shots they carry across
    for (const hd of app.controls.holds) {
      const xa = Math.max(HEAD, xOf(hd.start)), xb = Math.min(w, xOf(hd.end));
      if (xb <= xa) continue;
      c.fillStyle = colors.ink;
      c.fillRect(xa, sy, xb - xa, 4);
      c.fillStyle = colors.paper;
      c.fillRect(xa + 1, sy + 1, Math.max(0, xb - xa - 2), 2);
      c.fillStyle = colors.ink;
      for (let x = Math.ceil(xa) + 1; x < xb - 1; x += 3) c.fillRect(x, sy + 1, 1, 2);
      const lab = `HOLD ${hd.behaviour === 'fixed' ? 'FIXED' : hd.behaviour.toUpperCase()}${hd.protect ? '' : ' (UNPROTECTED)'}`;
      if (xb - xa > 40) {
        c.fillStyle = colors.paper;
        c.font = '8px Silkscreen, monospace';
        c.fillRect(xb - Math.min(xb - xa - 4, c.measureText(lab).width + 4) - 2, sy + sh - 11, Math.min(xb - xa - 4, c.measureText(lab).width + 4), 9);
        c.fillStyle = colors.ink;
        text(c, lab, xb - Math.min(xb - xa - 4, c.measureText(lab).width + 4), sy + sh - 6, xb - xa - 6);
      }
    }

    // colour: treatments (shot: dots, scene: grey, region: hatch) and the lane's keys
    {
      const col = app.controls.colour;
      const y = L.colour.y + 1, hh = L.colour.hh - 2;
      const band = (a0: number, b0: number, fill: CanvasPattern | string, y0: number, h0: number) => {
        const xa = Math.max(HEAD, xOf(a0)), xb = Math.min(w, xOf(b0));
        if (xb <= xa) return;
        c.fillStyle = fill;
        c.fillRect(xa, y0, xb - xa, h0);
        c.strokeStyle = colors.ink;
        c.strokeRect(Math.round(xa) + 0.5, y0 + 0.5, Math.max(1, Math.round(xb - xa) - 1), h0 - 1);
      };
      if (col.master) band(0, duration(), pats.light, y, hh);
      for (const sc of p.scenes) if (col.scenes[sc.id]) band(sc.start, sc.end, pats.grey, y, hh);
      for (const ts of tl.shots) if (col.shots[ts.baseId]) band(ts.shot.start, ts.shot.end, pats.dots, y + 2, hh - 4);
      for (const r of col.regions) band(r.start, r.end, pats.hatch, y + 3, hh - 6);
      if (col.lane?.enabled) {
        c.fillStyle = colors.ink;
        for (const k of col.lane.keys) {
          const x = Math.round(xOf(k.time));
          if (x < HEAD || x > w) continue;
          c.beginPath();
          c.moveTo(x, y);
          c.lineTo(x + 4, y + hh / 2);
          c.lineTo(x, y + hh);
          c.lineTo(x - 4, y + hh / 2);
          c.closePath();
          c.fillStyle = k.curve === 'step' ? colors.ink : colors.paper;
          c.fill();
          c.strokeStyle = colors.ink;
          c.stroke();
        }
      }
      if (col.bypass) {
        c.fillStyle = colors.paper;
        c.fillRect(HEAD + 2, y + 1, 52, hh - 2);
        c.fillStyle = colors.ink;
        text(c, 'BYPASSED', HEAD + 4, y + hh / 2);
      }
    }

    // titles
    for (const t of p.titles) {
      const xa = Math.max(HEAD, xOf(t.start)), xb = Math.min(w, xOf(t.end));
      if (xb <= xa) continue;
      const y = L.titles.y + 1, hh = L.titles.hh - 2;
      c.fillStyle = colors.paper;
      c.fillRect(xa, y, xb - xa, hh);
      c.strokeStyle = colors.ink;
      c.strokeRect(Math.round(xa) + 0.5, y + 0.5, Math.round(xb - xa) - 1, hh - 1);
      c.fillStyle = colors.ink;
      const words = String(t.text.body ?? '').replace(/\n/g, ' ');
      text(c, words.toUpperCase(), xa + 3, y + hh / 2, xb - xa - 6);
    }

    // events
    for (const e of tl.events) {
      const x = Math.round(xOf(e.time));
      if (x < HEAD || x > w) continue;
      const y = L.events.y + 2, hh = L.events.hh - 4;
      c.fillStyle = colors.ink;
      const ew = Math.max(1, Math.round(e.duration * st.pps));
      if (e.kind === 'strobe' || e.kind === 'stutter' || e.kind === 'bend') {
        c.fillStyle = pats.grey;
        c.fillRect(x, y, ew, hh);
        c.fillStyle = colors.ink;
      }
      c.fillRect(x, y, 1, hh);
      if (st.pps > 30) text(c, e.kind[0]!.toUpperCase(), x + 2, y + hh / 2);
    }

    // automation of the selected shot (or the one under the playhead)
    const selId = [...app.selection.shots][0];
    const ts = selId ? tl.shots.find((x) => x.baseId === selId) : null;
    const ay = L.auto.y + 2, ah = L.auto.hh - 4;
    if (ts && ts.shot.automation.length) {
      const lanes = ts.shot.automation.filter((a) => a.enabled).slice(0, 3);
      const xa = Math.max(HEAD, xOf(ts.shot.start)), xb = Math.min(w, xOf(ts.shot.end));
      lanes.forEach((lane, li) => {
        c.strokeStyle = li === 0 ? colors.ink : li === 1 ? colors.act : colors.dim;
        c.beginPath();
        for (let x = Math.floor(xa); x <= xb; x += 1) {
          const v = Math.pow(Math.max(0, Math.min(1, sourceValue(tl, lane, tOf(x), ts.shot))), lane.curve || 1);
          const y = ay + ah - v * ah;
          if (x === Math.floor(xa)) c.moveTo(x + 0.5, y);
          else c.lineTo(x + 0.5, y);
        }
        c.stroke();
      });
      c.fillStyle = colors.ink;
      text(c, lanes.map((l) => `${l.target.replace(/^ch\./, '').replace(/^M\./, 'OUT ')} <- ${l.source}`).join('  ').toUpperCase(), xa + 3, ay + 4, xb - xa - 6);
    } else if (app.analysis) {
      // the song's loudness, for orientation
      const f = app.analysis.features;
      c.fillStyle = pats.light;
      for (let x = HEAD; x < w; x += 1) {
        const i = Math.floor(tOf(x) * f.rate);
        if (i < 0 || i >= f.loudness.length) continue;
        const v = Math.max(0, Math.min(1, f.loudness[i]!));
        c.fillRect(x, ay + ah - v * ah, 1, v * ah);
      }
      c.fillStyle = colors.ink;
      text(c, ts ? 'NO AUTOMATION ON THIS SHOT' : 'LOUDNESS (SELECT A SHOT TO SEE ITS AUTOMATION)', HEAD + 4, ay + 4);
    }

    // lane separators and header
    c.fillStyle = colors.paper;
    c.fillRect(0, 0, HEAD, h);
    for (const l of st.lanes) {
      c.fillStyle = colors.ink;
      c.fillRect(0, l.y + l.hh - 1, w, 1);
      // the ruler's head shows the tempo instead of its name when there is one
      if (l.id === 'ruler' && !tl.tempo.free && p.song) text(c, `${tl.tempo.bpmAt(t0).toFixed(1)} BPM`, 4, l.y + Math.min(8, l.hh / 2), HEAD - 6);
      else text(c, l.name, 4, l.y + Math.min(8, l.hh / 2));
    }
    c.fillRect(HEAD - 1, 0, 1, bottom);

    // scrollbar
    const d = duration();
    const sbY = h - SCROLL;
    c.fillStyle = pats.grey;
    c.fillRect(HEAD, sbY, w - HEAD, SCROLL);
    const thumbA = HEAD + (st.t0 / d) * (w - HEAD), thumbW = Math.max(12, ((visW() / st.pps) / d) * (w - HEAD));
    c.fillStyle = colors.paper;
    c.fillRect(thumbA, sbY + 1, thumbW, SCROLL - 2);
    c.strokeStyle = colors.ink;
    c.strokeRect(Math.round(thumbA) + 0.5, sbY + 0.5, Math.round(thumbW) - 1, SCROLL - 1);
    c.fillStyle = colors.ink;
    c.fillRect(0, sbY, w, 1);
  }

  function shotLabel(ts: TimelineShot): { top: string; bottom: string } {
    const s = ts.shot;
    const src = s.source;
    let top = '';
    switch (src.kind) {
      case 'pattern': top = src.pattern.toUpperCase(); break;
      case 'synth': top = `SYNTH ${['SCAN', 'RADIAL', 'SPIRAL', 'PLASMA', 'LISSA', 'RINGS', 'STAR', 'GRID', 'TUNNEL', 'CELLS', 'INTERF', 'POLY'][src.shape] ?? src.shape}`; break;
      case 'media': top = (app.project.media.find((m) => m.id === src.mediaId)?.name ?? 'MISSING').toUpperCase(); break;
      case 'text': top = 'TEXT'; break;
      case 'feed': top = 'FEED ' + src.feed.toUpperCase(); break;
      case 'glsl': top = 'GLSL'; break;
    }
    const tr = s.transition.kind === 'cut' ? '' : s.transition.kind.toUpperCase() + ' ';
    return { top, bottom: `${tr}${s.patch ? 'PATCH ' : ''}${s.look.ingredients.join(' ').toUpperCase()}` };
  }

  function paint(): void {
    if (!st.w) return;
    if (dirty) {
      drawLayer();
      dirty = false;
    }
    const { k, w, h } = st;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layer, 0, 0);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const t = app.preview.time;
    const x = Math.round(xOf(t));
    if (x >= HEAD && x < w) {
      ctx.fillStyle = colors.sel;
      ctx.fillRect(x, 0, 1, h - SCROLL);
      ctx.beginPath();
      ctx.moveTo(x - 4, 0);
      ctx.lineTo(x + 5, 0);
      ctx.lineTo(x + 0.5, 6);
      ctx.fill();
    }
    if (st.hover >= HEAD) {
      ctx.fillStyle = colors.ink;
      ctx.globalAlpha = 0.4;
      ctx.fillRect(st.hover, 0, 1, h - SCROLL);
      ctx.globalAlpha = 1;
    }
  }

  // ------------------------------------------------------------------ interaction

  function shotAt(t: number): TimelineShot | null {
    return app.timeline.shots.find((s) => t >= s.shot.start && t < s.shot.end) ?? null;
  }

  function cutNear(x: number): TimelineShot | null {
    for (const ts of app.timeline.shots) {
      const scene = ts.scene;
      if (scene.shots[0]?.id === ts.shot.id) continue; // scene boundaries move with sections
      if (ts.baseId !== ts.shot.id || ts.hold) continue; // a held stretch is not a cut
      if (Math.abs(xOf(ts.shot.start) - x) <= 3) return ts;
    }
    return null;
  }

  function boundaryNear(x: number): number {
    const secs = app.project.sections;
    for (let i = 0; i < secs.length - 1; i++) if (Math.abs(xOf(secs[i]!.end) - x) <= 3) return i;
    return -1;
  }

  function scrub(ev: PointerEvent): void {
    const p = localPoint(canvas, ev);
    const t = Math.max(0, Math.min(duration(), tOf(p.x)));
    app.preview.seek(t);
  }

  canvas.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    canvas.focus();
    const p = localPoint(canvas, ev);
    if (p.y >= st.h - SCROLL) {
      // scrollbar: drag the view
      const t00 = st.t0;
      const d = duration();
      trackDrag(ev, canvas, ({ dx }) => {
        st.t0 = t00 + (dx / view.scale / (st.w - HEAD)) * d;
        clampView();
        dirty = true;
        paint();
      });
      return;
    }
    if (p.x < HEAD) return;
    const lane = laneOf(p.y);
    const t = tOf(p.x);
    if (!lane) return;
    if (lane.id === 'ruler' || lane.id === 'audio') {
      if (ev.shiftKey && lane.id === 'ruler') {
        const a = snapT(t, ev);
        trackDrag(ev, canvas, ({ ev: e }) => {
          const tb2 = snapT(tOf(localPoint(canvas, e).x), e);
          app.setRegion({ start: Math.max(0, Math.min(a, tb2)), end: Math.min(duration(), Math.max(a, tb2)) });
        });
        return;
      }
      if (app.preview.playing) app.preview.pause();
      scrub(ev);
      trackDrag(ev, canvas, ({ ev: e }) => scrub(e));
      return;
    }
    if (lane.id === 'structure') {
      const bi = boundaryNear(p.x);
      if (bi >= 0) {
        const before = app.project;
        app.beginGesture('move section boundary');
        trackDrag(
          ev,
          canvas,
          ({ ev: e }) => {
            const tt = snapT(tOf(localPoint(canvas, e).x), e);
            app.commit(moveSectionBoundary(before, bi, tt), null);
          },
          ({ moved }) => {
            app.endGesture();
            if (moved) app.say('Section boundary moved. Those two scenes need DIRECT (DIRECT REGION or RESHOOT) to be regenerated.');
          },
        );
        return;
      }
      const sec = app.project.sections.find((s) => t >= s.start && t < s.end);
      const sc = sec && app.project.scenes.find((x) => x.sectionId === sec.id);
      if (sc) app.selectScene(sc.id, ev.shiftKey);
      else if (sec) app.setRegion({ start: sec.start, end: sec.end });
      return;
    }
    if (lane.id === 'scenes') {
      const sc = app.project.scenes.find((s) => t >= s.start && t < s.end);
      app.selectScene(sc?.id ?? null, ev.shiftKey);
      return;
    }
    if (lane.id === 'shots') {
      const cut = cutNear(p.x);
      if (cut && !ev.shiftKey) {
        const before = app.project;
        const id = cut.shot.id;
        app.beginGesture('move cut');
        trackDrag(
          ev,
          canvas,
          ({ ev: e }) => {
            const tt = snapT(tOf(localPoint(canvas, e).x), e);
            app.commit(moveCut(before, id, tt), null);
          },
          () => app.endGesture(),
        );
        return;
      }
      const ts = shotAt(t);
      app.selectShot(ts?.baseId ?? null, ev.shiftKey);
      if (ev.detail >= 2 && ts) {
        app.preview.seek(ts.shot.start);
        hooks.openInspector();
      }
      return;
    }
    if (lane.id === 'titles' || lane.id === 'events' || lane.id === 'auto' || lane.id === 'colour') {
      if (app.preview.playing) app.preview.pause();
      scrub(ev);
    }
  });

  canvas.addEventListener('pointermove', (ev) => {
    const p = localPoint(canvas, ev);
    const lane = laneOf(p.y);
    let cursor = 'default';
    if (lane?.id === 'shots' && cutNear(p.x)) cursor = 'ew-resize';
    else if (lane?.id === 'structure' && boundaryNear(p.x) >= 0) cursor = 'ew-resize';
    canvas.style.cursor = cursor;
    st.hover = p.x;
    const t = tOf(p.x);
    let s = p.x >= HEAD ? fmtTime(t, app.project.output.fps) : '';
    if (lane?.id === 'shots') {
      const ts = shotAt(t);
      if (ts) s += `  SHOT ${ts.index + 1}  ${(ts.shot.end - ts.shot.start).toFixed(2)}S  CH ${ts.channel}  TAKE ${ts.shot.take}${ts.shot.locked ? '  LOCKED' : ''}`;
    } else if (lane?.id === 'structure') {
      const sec = app.project.sections.find((x) => t >= x.start && t < x.end);
      if (sec) s += `  ${sec.label}  ${sec.kind.toUpperCase()}  GROUP ${sec.group}  CONFIDENCE ${Math.round(sec.confidence * 100)}%  ENERGY ${Math.round(sec.energy * 100)}%`;
    }
    info.textContent = s || selectionText();
    paint();
  });
  canvas.addEventListener('pointerleave', () => {
    st.hover = -1;
    info.textContent = selectionText();
    paint();
  });
  canvas.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault();
      const p = localPoint(canvas, ev);
      if (ev.shiftKey || Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) {
        st.t0 += ((ev.deltaX || ev.deltaY) / st.pps) * 0.5;
        clampView();
        dirty = true;
        paint();
      } else zoom(ev.deltaY < 0 ? 1.15 : 1 / 1.15, tOf(p.x));
    },
    { passive: false },
  );
  // things dragged from other windows (the Fridge) onto a shot
  canvas.addEventListener('dragover', (ev) => {
    if (!hooks.dropType || !ev.dataTransfer?.types.includes(hooks.dropType)) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
    st.hover = localPoint(canvas, ev).x;
    paint();
  });
  canvas.addEventListener('drop', (ev) => {
    if (!hooks.dropItem || !ev.dataTransfer || !hooks.dropType || !ev.dataTransfer.types.includes(hooks.dropType)) return;
    ev.preventDefault();
    ev.stopPropagation();
    const p = localPoint(canvas, ev);
    const t = Math.max(0, Math.min(duration(), tOf(p.x)));
    const ts = shotAt(t);
    hooks.dropItem(ev.dataTransfer, t, ts?.baseId ?? null);
  });
  canvas.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    if (!hooks.contextItems) return;
    const p = localPoint(canvas, ev);
    if (p.x < HEAD) return;
    const lane = laneOf(p.y);
    const t = Math.max(0, Math.min(duration(), tOf(p.x)));
    let target: TimelineTarget = { kind: 'time', t };
    const r = app.selection.region;
    if (lane?.id === 'shots' || lane?.id === 'auto' || lane?.id === 'colour') {
      const ts = shotAt(t);
      if (ts) {
        if (!app.selection.shots.has(ts.baseId)) app.selectShot(ts.baseId);
        target = { kind: 'shot', id: ts.baseId };
      }
    } else if (lane?.id === 'scenes' || lane?.id === 'structure') {
      const sc = app.project.scenes.find((s) => t >= s.start && t < s.end);
      if (sc) {
        if (!app.selection.scenes.has(sc.id)) app.selectScene(sc.id);
        target = { kind: 'scene', id: sc.id };
      }
    } else if (r && t >= r.start && t <= r.end) target = { kind: 'region' };
    contextMenu(ws.screen, ev, hooks.contextItems(target, t));
  });
  canvas.addEventListener('dblclick', (ev) => {
    const p = localPoint(canvas, ev);
    if (laneOf(p.y)?.id === 'ruler') app.setRegion(null);
  });

  function selectionText(): string {
    const s = app.selection;
    const parts: string[] = [];
    if (s.shots.size) parts.push(`${s.shots.size} SHOT${s.shots.size > 1 ? 'S' : ''} SELECTED`);
    if (s.scenes.size) parts.push(`${s.scenes.size} SCENE${s.scenes.size > 1 ? 'S' : ''} SELECTED`);
    if (s.region) parts.push(`REGION ${fmtTime(s.region.start)}-${fmtTime(s.region.end)}`);
    return parts.join('  ') || 'CLICK: SEEK OR SELECT.  SHIFT-DRAG THE RULER: REGION.  DRAG A CUT TO MOVE IT.  WHEEL: ZOOM.';
  }

  function followPlayhead(): void {
    if (!st.follow || !app.preview.playing) return;
    const t = app.preview.time;
    const span = visW() / st.pps;
    if (t > st.t0 + span * 0.95 || t < st.t0) {
      st.t0 = t - span * 0.05;
      clampView();
      dirty = true;
    }
  }

  app.on((c) => {
    if (c.has('song') || c.has('analysis')) st.fitted = false;
    if (c.has('project') || c.has('selection') || c.has('song') || c.has('analysis') || c.has('busy')) {
      if (!st.fitted && st.w) fit();
      dirty = true;
      info.textContent = selectionText();
    }
    if (c.has('transport')) followPlayhead();
    paint();
  });

  layout();
  info.textContent = selectionText();
  return {
    win,
    zoom,
    fit,
    repaint: () => {
      colors = readColors();
      pats = patterns(lctx, colors.ink, colors.paper);
      dirty = true;
      paint();
    },
  };
}
