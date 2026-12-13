/**
 * MONITOR: the video preview (in full colour, whatever the palette) and the transport. The
 * picture is a copy of BENDR's canvas after each rendered frame. The transport follows the
 * audio clock (src/playback/preview.ts).
 */
import type { App } from '../app/app';
import { fmtTime } from '../app/app';
import { ASPECTS } from '../project/schema';
import { el, setTip } from './dom';
import { GemSelect } from './gemSelect';
import { Button } from './widgets';
import type { Workspace } from './workspace';

const BAR_H = 18;

export function monitorWindow(ws: Workspace, app: App) {
  const win = ws.add({ id: 'monitor', title: 'MONITOR', x: 258, y: 20, w: 644, h: 400, resizable: true, minW: 320, minH: 220 });
  const body = win.body;
  const stage = el('div', 'monitor-stage', body);
  const canvas = el('canvas', 'monitor-canvas', stage);
  canvas.setAttribute('aria-label', 'Video preview');
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const overlay = el('div', 'monitor-overlay', stage);
  const bar = el('div', 'transport', body);

  const home = new Button(bar, [2, 2, 22, 14], '|<', { tip: 'To the start (HOME)', onPress: () => app.preview.seek(0) });
  const back = new Button(bar, [26, 2, 22, 14], '<', { tip: 'Back one frame (LEFT; SHIFT+LEFT: one beat)', onPress: () => stepFrames(app, -1) });
  const play = new Button(bar, [50, 2, 40, 14], 'PLAY', { tip: 'Play / pause (SPACE)', onPress: () => void togglePlay(app) });
  const fwd = new Button(bar, [92, 2, 22, 14], '>', { tip: 'Forward one frame (RIGHT; SHIFT+RIGHT: one beat)', onPress: () => stepFrames(app, 1) });
  const loop = new Button(bar, [116, 2, 34, 14], 'LOOP', { tip: 'Loop the selected region (L). Shift-drag on the timeline ruler to choose a region.', onPress: () => app.setLoop(!app.loopOn) });
  const timeEl = el('div', 'tc', bar, [154, 3, 150, 12]);
  setTip(timeEl, 'Time (minutes:seconds:frames) / song length, and the position in bars and beats');
  const quality = new GemSelect(bar, [0, 2, 62, 14], {
    label: 'Preview quality',
    tip: 'Preview resolution. Lower is smoother on slow machines. Export always renders at the output resolution.',
    options: [
      { value: '180', label: '180p' },
      { value: '270', label: '270p' },
      { value: '360', label: '360p' },
      { value: '540', label: '540p' },
    ],
    value: String(app.project.output.previewHeight),
    onChange: (v) => {
      app.commit({ ...app.project, output: { ...app.project.output, previewHeight: Number(v) as 180 | 270 | 360 | 540 } }, 'preview quality');
      app.applyPreviewRaster();
      app.preview.refresh();
    },
  });
  const stats = el('div', 'stats', bar);
  setTip(stats, 'Preview frames per second / frames dropped since play / render time per frame');
  void home; void back; void fwd;

  function layout(): void {
    const bw = win.o.w - 2, bh = win.o.h - 18 - BAR_H;
    const a = ASPECTS[app.project.output.aspect];
    let w = bw - 4, h = Math.round(w / a);
    if (h > bh - 4) {
      h = bh - 4;
      w = Math.round(h * a);
    }
    Object.assign(stage.style, { left: '0px', top: '0px', width: bw + 'px', height: bh + 'px' });
    const rect = { left: Math.round((bw - w) / 2) + 'px', top: Math.round((bh - h) / 2) + 'px', width: w + 'px', height: h + 'px' };
    Object.assign(canvas.style, rect);
    Object.assign(overlay.style, rect);
    Object.assign(bar.style, { top: bh + 'px', width: bw + 'px' });
    quality.el.style.left = bw - 64 + 'px';
    stats.style.left = bw - 64 - 132 + 'px';
  }
  ws.onResize('monitor', layout);

  function draw(): void {
    const src = app.engine?.canvas;
    if (!src || !src.width) return;
    if (canvas.width !== src.width || canvas.height !== src.height) {
      canvas.width = src.width;
      canvas.height = src.height;
    }
    ctx.drawImage(src, 0, 0);
  }

  function blank(): void {
    canvas.width = 16;
    canvas.height = 9;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 16, 9);
  }
  blank();

  app.preview.onFrame = (f) => {
    app.frame = f;
    draw();
    overlay.hidden = true;
  };

  function updateOverlay(): void {
    let msg = '';
    if (app.engineError) msg = app.engineError;
    else if (!app.engine) msg = 'STARTING BENDR…';
    else if (!app.project.song) msg = 'LOAD SONG';
    else if (!app.project.scenes.length) msg = 'PRESS DIRECT';
    overlay.textContent = msg;
    overlay.hidden = !msg;
    if (msg) blank();
  }

  function updateTransport(): void {
    const t = app.preview.time;
    const fps = app.project.output.fps;
    const tl = app.timeline;
    let pos = '';
    if (app.project.song && app.project.tempo.mode !== 'free') {
      const beat = tl.tempo.beatAt(t);
      const bpb = app.project.tempo.beatsPerBar || 4;
      const bar = Math.floor(beat / bpb) + 1;
      const b = Math.floor(((beat % bpb) + bpb) % bpb) + 1;
      pos = `  ${bar}.${b}`;
    }
    timeEl.textContent = `${fmtTime(t, fps)} / ${fmtTime(app.preview.duration)}${pos}`;
    play.text = app.preview.playing ? 'PAUSE' : 'PLAY';
    play.on = app.preview.playing;
    loop.on = app.loopOn;
    loop.disabled = !app.selection.region;
    const s = app.preview.stats;
    stats.textContent = app.preview.playing ? `${s.fps} FPS  ${s.dropped} DROP  ${Math.round(s.renderMs)} MS` : `${Math.round(s.renderMs)} MS/FRAME`;
  }

  app.on((c) => {
    if (c.has('transport') || c.has('project') || c.has('selection')) updateTransport();
    if (c.has('project') || c.has('engine') || c.has('song')) {
      updateOverlay();
      quality.value = String(app.project.output.previewHeight);
      layout();
    }
  });
  layout();
  updateOverlay();
  updateTransport();
  return { win, draw, layout };
}

export async function togglePlay(app: App): Promise<void> {
  if (!app.audio) {
    app.say('Load a song first.');
    return;
  }
  if (app.preview.playing) app.preview.pause();
  else await app.preview.play();
  app.emit('transport');
}

export function stepFrames(app: App, n: number): void {
  app.preview.pause();
  const fps = app.project.output.fps;
  const f = Math.floor(app.preview.time * fps + 1e-6) + n;
  app.preview.seek(Math.max(0, f / fps));
}

export function stepBeats(app: App, n: number): void {
  app.preview.pause();
  const tl = app.timeline;
  const t = app.preview.time;
  if (app.project.tempo.mode === 'free') {
    app.preview.seek(Math.max(0, t + n * 0.5));
    return;
  }
  const beat = tl.tempo.beatAt(t);
  const target = n > 0 ? Math.floor(beat + 1e-3) + n : Math.ceil(beat - 1e-3) + n;
  app.preview.seek(Math.max(0, tl.tempo.beatTime(target)));
}
