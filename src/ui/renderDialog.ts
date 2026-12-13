/**
 * RENDER: export settings, the size estimate, what this browser can encode, then the offline
 * render with progress, the current frame, ETA and cancel.
 */
import type { App } from '../app/app';
import { fmtTime } from '../app/app';
import { formatBytes } from '../media/store';
import { projectFileName } from '../project/io';
import { ASPECTS, outputSize, type OutputSettings } from '../project/schema';
import { estimateBytes, exportVideo, planCodecs, renderStill, type CodecPlan, type Container } from '../render/exporter';
import { alertDialog, openDialog } from './dialogs';
import { el, esc } from './dom';
import { download, saveFile } from './files';
import { GemSelect } from './gemSelect';
import { Button } from './widgets';

type RangeKind = 'all' | 'region' | 'test';

interface PickerWindow {
  showSaveFilePicker?: (o: { suggestedName?: string; types?: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>;
}

export let rendering = false;

export async function renderDialog(screen: HTMLElement, app: App, preset?: RangeKind): Promise<void> {
  if (!app.audio || !app.project.song) return void alertDialog(screen, 'Load a song first.');
  if (!app.project.scenes.length) return void alertDialog(screen, 'Nothing to render yet: press DIRECT first.');
  if (!app.driver) return void alertDialog(screen, app.engineError ?? 'BENDR is not running.');
  if (typeof VideoEncoder === 'undefined') return void alertDialog(screen, 'This browser cannot encode video (no WebCodecs). Use a recent Chrome or Edge to export. CUTR will not substitute a real-time screen recording.');
  const out = { ...app.project.output };
  let container: Container = 'mp4';
  let range: RangeKind = preset ?? (app.selection.region ? 'region' : 'all');
  let plan: CodecPlan | null = null;
  let info: HTMLDivElement;
  const spanOf = (): { start: number; end: number } => {
    const d = app.project.song!.duration;
    if (range === 'region' && app.selection.region) return app.selection.region;
    if (range === 'test') {
      const s = Math.min(app.preview.time, Math.max(0, d - 10));
      return { start: s, end: Math.min(d, s + 10) };
    }
    return { start: 0, end: d };
  };
  const refresh = async () => {
    const { w, h } = outputSize(out);
    const sp = spanOf();
    const est = estimateBytes({ width: w, height: h, fps: out.fps, quality: out.quality, start: sp.start, end: sp.end });
    info.innerHTML = `${w}x${h} at ${out.fps} fps. ${fmtTime(sp.start)} to ${fmtTime(sp.end)} (${Math.round((sp.end - sp.start) * out.fps)} frames). About ${formatBytes(est)}.<br>Checking what this browser can encode…`;
    plan = await planCodecs({ width: w, height: h, fps: out.fps, quality: out.quality, container }, app.audio!.sampleRate, app.audio!.numberOfChannels);
    const codecs = plan ? `${plan.container.toUpperCase()}: ${plan.video.startsWith('avc') ? 'H.264' : plan.video.startsWith('vp09') ? 'VP9' : 'VP8'} video, ${plan.audio === 'opus' ? 'Opus' : 'AAC'} audio${plan.container !== container ? ` (this browser cannot encode ${container.toUpperCase()}; using ${plan.container.toUpperCase()})` : ''}.` : `This browser cannot encode ${w}x${h} video with audio. Try a lower resolution, or Chrome.`;
    const disk = (window as unknown as PickerWindow).showSaveFilePicker ? 'Written straight to disk as it renders.' : 'This browser cannot write to disk directly: the file is built in memory and downloaded at the end.';
    info.innerHTML = `${w}x${h} at ${out.fps} fps. ${fmtTime(sp.start)} to ${fmtTime(sp.end)} (${Math.round((sp.end - sp.start) * out.fps)} frames). About ${formatBytes(est)}.<br>${esc(codecs)}<br>${disk}${out.height === 2160 ? '<br>4K renders are slow and need a capable GPU.' : ''}`;
  };
  const sel = (box: HTMLElement, label: string, opts: { value: string; label: string; disabled?: boolean }[], value: string, on: (v: string) => void) => {
    const row = el('div', 'drow', box);
    el('span', 'dlabel', row, undefined, label);
    new GemSelect(row, null, { label, options: opts, value, onChange: (v) => { on(v); void refresh(); } }).el.style.width = '150px';
  };
  const go = await openDialog<string>(
    screen,
    '<b>RENDER</b><br>Every frame is rendered offline through BENDR at the output resolution, with the original song as the soundtrack.',
    [
      { label: 'Cancel', value: 'cancel' },
      { label: 'Still (PNG)', value: 'still' },
      { label: 'Render', value: 'render', isDefault: true },
    ],
    'cancel',
    (box) => {
      sel(box, 'FORMAT', [{ value: 'mp4', label: 'MP4 (H.264 + AAC)' }, { value: 'webm', label: 'WEBM (VP9 + OPUS)' }], container, (v) => (container = v as Container));
      sel(box, 'RESOLUTION', [{ value: '720', label: '720p' }, { value: '1080', label: '1080p' }, { value: '2160', label: '4K (2160p)' }], String(out.height), (v) => (out.height = Number(v) as OutputSettings['height']));
      sel(box, 'FRAME RATE', [24, 25, 30, 50, 60].map((f) => ({ value: String(f), label: f + ' fps' })), String(out.fps), (v) => (out.fps = Number(v) as OutputSettings['fps']));
      sel(box, 'ASPECT', Object.keys(ASPECTS).map((a) => ({ value: a, label: a })), out.aspect, (v) => (out.aspect = v as OutputSettings['aspect']));
      sel(box, 'QUALITY', [{ value: '0.35', label: 'SMALL' }, { value: '0.6', label: 'GOOD' }, { value: '0.7', label: 'HIGH' }, { value: '1', label: 'MAXIMUM' }], String(out.quality), (v) => (out.quality = Number(v)));
      sel(box, 'RANGE', [{ value: 'all', label: 'WHOLE SONG' }, { value: 'region', label: 'REGION', disabled: !app.selection.region }, { value: 'test', label: 'TEST (10 S AT PLAYHEAD)' }], range, (v) => (range = v as RangeKind));
      info = el('div', 'dinfo', box);
      void refresh();
    },
    380,
  );
  if (go === 'cancel') return;
  // the output settings are part of the project (they set the preview shape too)
  if (JSON.stringify(out) !== JSON.stringify(app.project.output)) {
    app.commit({ ...app.project, output: out }, 'output settings');
    app.applyPreviewRaster();
  }
  const { w, h } = outputSize(out);
  if (go === 'still') {
    await exportStill(screen, app, w, h);
    return;
  }
  // ask for the file first, while the click still counts as a user gesture
  const ext = (plan as CodecPlan | null)?.container === 'webm' || (!plan && (container as Container) === 'webm') ? '.webm' : '.mp4';
  const name = projectFileName(app.project, (range === 'test' ? '-test' : range === 'region' ? '-region' : '') + ext);
  let stream: FileSystemWritableFileStream | null = null;
  const picker = (window as unknown as PickerWindow).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker({ suggestedName: name, types: [{ description: 'Video', accept: { [ext === '.mp4' ? 'video/mp4' : 'video/webm']: [ext] } }] });
      stream = await handle.createWritable();
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      stream = null;
    }
  }
  plan ??= await planCodecs({ width: w, height: h, fps: out.fps, quality: out.quality, container }, app.audio.sampleRate, app.audio.numberOfChannels);
  if (!plan) {
    await stream?.abort();
    return void alertDialog(screen, `This browser cannot encode ${w}x${h} video with audio.`);
  }
  const span = spanOf();
  await runExport(screen, app, { width: w, height: h, fps: out.fps, quality: out.quality, start: span.start, end: span.end, container: plan.container }, plan, stream, name);
}

async function runExport(screen: HTMLElement, app: App, o: Parameters<typeof exportVideo>[3], plan: CodecPlan, stream: FileSystemWritableFileStream | null, name: string): Promise<void> {
  await app.claimEngine();
  app.preview.stop();
  rendering = true;
  const ctrl = new AbortController();
  const box = el('div', 'mdialog progressbox', screen, [screen.offsetWidth / 2 - 200, 200, 400]);
  box.setAttribute('role', 'dialog');
  el('div', '', box).innerHTML = `<b>RENDERING</b> ${esc(name)}`;
  const preview = el('canvas', 'render-preview', box);
  preview.width = 160;
  preview.height = Math.round(160 / (o.width / o.height));
  const pctx = preview.getContext('2d')!;
  const bar = el('div', 'progress', box);
  const fill = el('div', 'fill fill-grey', bar);
  const line = el('div', 'dinfo', box);
  const row = el('div', 'drow', box);
  new Button(row, [0, 0, 80, 18], 'CANCEL', { tip: 'Stop the render (the partial file is discarded).', onPress: () => ctrl.abort() });
  row.style.height = '20px';
  row.style.position = 'relative';
  app.say(`Rendering ${name}…`);
  try {
    const res = await exportVideo(app.driver!, app.timeline, app.audio!, o, plan, stream, (p) => {
      fill.style.width = `${Math.round((p.frame / p.total) * 100)}%`;
      line.textContent = p.stage === 'preroll' ? `Pre-roll (settling feedback before the region)… ${p.preroll} frames` : p.stage === 'finish' ? 'Finishing the file…' : `Frame ${p.frame} / ${p.total}   ${p.fps.toFixed(1)} frames/s   ${fmtTime(p.elapsed)} elapsed   ${fmtTime(p.eta)} left`;
      try {
        pctx.drawImage(app.engine!.canvas, 0, 0, preview.width, preview.height);
      } catch {
        /* the engine canvas is mid-resize */
      }
    }, ctrl.signal);
    box.remove();
    if (res.blob) download(name, res.blob);
    app.say(`Rendered ${name}: ${res.frames} frames, ${fmtTime(res.duration)}, ${formatBytes(res.bytes)}, ${plan.container.toUpperCase()} in ${fmtTime(res.seconds)}.`);
  } catch (e) {
    box.remove();
    if (e instanceof DOMException && e.name === 'AbortError') app.say('Render cancelled.');
    else {
      app.say(`Render failed: ${e instanceof Error ? e.message : String(e)}`);
      await alertDialog(screen, `The render failed: ${esc(e instanceof Error ? e.message : String(e))}`);
    }
  } finally {
    rendering = false;
    app.applyPreviewRaster();
    app.preview.refresh();
  }
}

async function exportStill(screen: HTMLElement, app: App, w: number, h: number): Promise<void> {
  await app.claimEngine();
  app.preview.stop();
  try {
    const png = await renderStill(app.driver!, app.timeline, app.preview.time, app.project.output.fps, w, h);
    const t = app.preview.time.toFixed(2).replace('.', 's');
    await saveFile(projectFileName(app.project, `-${t}.png`), png, 'PNG image');
    app.say(`Saved a ${w}x${h} still.`);
  } catch (e) {
    await alertDialog(screen, `The still could not be rendered: ${esc(e instanceof Error ? e.message : String(e))}`);
  } finally {
    app.applyPreviewRaster();
    app.preview.refresh();
  }
}
