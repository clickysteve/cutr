/**
 * SEND TO BENDR…: choose what to hand to standalone BENDR, see what BENDR cannot reproduce, and
 * save the file. Patches are checked by loading them into a second copy of the pinned BENDR
 * before they are saved. See src/bendr/handoff.ts.
 */
import type { App } from '../app/app';
import { buildPackage, buildShotZip, captureLook, capturePerformance, disclosures, fidelity, verifyPatch, type Span } from '../bendr/handoff';
import type { BendrLink } from '../bendr/link';
import { captureShotPatch, shotAtTime } from '../bendr/shotPatch';
import type { BendrPatch } from '../bendr/types';
import type { Fridge, FridgeItem } from '../fridge/fridge';
import { trialProject } from '../fridge/grab';
import { formatBytes } from '../media/store';
import { projectFileName } from '../project/io';
import { outputSize } from '../project/schema';
import { planCodecs, renderStill } from '../render/exporter';
import { buildTimeline, type Timeline } from '../timeline/evaluate';
import { alertDialog, openDialog } from './dialogs';
import { el, esc } from './dom';
import { saveFile } from './files';
import { runExport } from './renderDialog';

export type SendKind = 'live' | 'scene' | 'look' | 'shot' | 'region' | 'clip' | 'still' | 'package';

const KINDS: { id: SendKind; label: string; tip: string }[] = [
  { id: 'live', label: 'OPEN IN BENDR (LIVE LINK)', tip: 'The selected region (or shot) as an editable BENDR performance, opened in BENDR in its own window. Edit there, press RETURN in BENDR, and choose here what to keep. Footage goes straight to that window, once, by content hash; nothing is uploaded.' },
  { id: 'scene', label: 'SCENE AS PATCH (SHOT AT PLAYHEAD)', tip: 'The shot under the playhead on its own, on channel A, as a patch BENDR\'s LOAD opens. A shot with footage is saved as a .zip with the file.' },
  { id: 'look', label: 'CURRENT LOOK (EDITABLE PATCH)', tip: 'BENDR\'s whole state at the playhead, as a patch BENDR\'s LOAD opens.' },
  { id: 'shot', label: 'SHOT AS PERFORMANCE', tip: 'The selected shot as a patch with a BENDR performance take (every control at 24 Hz).' },
  { id: 'region', label: 'REGION AS PERFORMANCE', tip: 'The selected region as a patch with a performance take.' },
  { id: 'clip', label: 'RENDERED CLIP (VIDEO)', tip: 'The shot or region rendered as video, to use as footage in BENDR.' },
  { id: 'still', label: 'STILL (PNG)', tip: 'The frame at the playhead at output size.' },
  { id: 'package', label: 'PORTABLE PACKAGE (.ZIP)', tip: 'Patch with performance, the media it uses, a thumbnail and CUTR\'s notes.' },
];

const safe = (s: string) => s.replace(/[^\w.\- ]+/g, '_').slice(0, 60) || 'cutr';

export async function sendDialog(screen: HTMLElement, app: App, opts: { kind?: SendKind; item?: FridgeItem | null; fridge?: Fridge; version: string; shotId?: string; link?: BendrLink | null } = { version: '' }): Promise<void> {
  if (!app.driver || !app.engine) return void alertDialog(screen, app.engineError ?? 'BENDR is not running yet.');
  const item = opts.item ?? null;
  // a Fridge item plays in place of the current shot on a trial timeline (never committed)
  let tl: Timeline = app.timeline;
  let itemSpan: Span | null = null;
  if (item) {
    if (item.kind === 'patch' && item.patch) return void savePatch(screen, app, item.patch, safe(item.name), []);
    if (item.kind === 'still' && item.still && opts.fridge) {
      const b = await opts.fridge.getBlob(item.still);
      if (b) await saveFile(`${safe(item.name)}.png`, b, 'PNG image');
      return;
    }
    const tr = item.shots ? trialProject(app, item.shots.slice(0, 1), item.treatment) : null;
    if (!tr) return void alertDialog(screen, 'Put the playhead on a shot first: the item is played in its place to make the files.');
    tl = buildTimeline(tr.project, app.analysis);
    const host = tl.shots.find((s) => tr.t >= s.shot.start && tr.t < s.shot.end)!;
    itemSpan = { start: host.shot.start, end: host.shot.end };
  }
  let kind: SendKind = opts.kind ?? (app.selection.region && !item ? 'region' : 'scene');
  let withAudio = true;
  let info: HTMLDivElement;
  const spanOf = (k: SendKind): Span | null => {
    if (itemSpan && k === 'scene') return itemSpan;
    if (itemSpan) return k === 'look' || k === 'still' ? { start: (itemSpan.start + itemSpan.end) / 2, end: (itemSpan.start + itemSpan.end) / 2 } : itemSpan;
    const t = app.preview.time;
    if (k === 'look' || k === 'still') return { start: t, end: t };
    if (k === 'scene') {
      const ts = (opts.shotId ? tl.shots.find((x) => x.shot.id === opts.shotId) : null) ?? shotAtTime(tl, t);
      return ts ? { start: ts.shot.start, end: ts.shot.end } : null;
    }
    if (k === 'region') return app.selection.region;
    if (k === 'live' && app.selection.region) return app.selection.region;
    const id = [...app.selection.shots][0] ?? app.shotAt(t);
    const sh = app.project.scenes.flatMap((s) => s.shots).find((s) => s.id === id);
    if (k === 'shot') return sh ? { start: sh.start, end: sh.end } : null;
    return app.selection.region ?? (sh ? { start: sh.start, end: sh.end } : null);
  };
  const isPerf = (k: SendKind) => k === 'shot' || k === 'region' || k === 'package' || k === 'live';
  const notes = (k: SendKind, sp: Span) => (k === 'scene' ? sceneNotes(app, sp, tl) : disclosures(app, sp, k === 'shot' || k === 'region' || k === 'live' ? 'performance' : k, tl));
  // the default button says what it does: opening BENDR, or saving a file
  const label = () => {
    const b = info?.closest('.mdialog')?.querySelector<HTMLElement>('.mbutton.default');
    if (b) b.textContent = kind === 'live' ? 'Open BENDR' : 'Save…';
  };
  const refresh = () => {
    label();
    const sp = spanOf(kind);
    if (!sp) {
      info.innerHTML = kind === 'region' ? 'Choose a region first: shift-drag on the timeline ruler.' : kind === 'scene' ? 'Put the playhead on a shot.' : 'Select a shot (or put the playhead on one).';
      return;
    }
    const where = sp.end > sp.start ? `${sp.start.toFixed(2)} to ${sp.end.toFixed(2)} s.` : `At ${sp.start.toFixed(2)} s.`;
    if (isPerf(kind) && sp.end > sp.start) {
      const fi = fidelity(app, sp, tl);
      info.innerHTML = `${where} <b>EDITABLE TRANSFER</b> · VISUALLY EXACT: ${fi.visuallyExact}<table class="fidelity">${fi.rows.map((r) => `<tr><td>${esc(r.area)}</td><td class="fs fs-${r.status.replace(/[^A-Z]/g, '')}">${esc(r.status)}</td><td>${esc(r.note)}</td></tr>`).join('')}</table>` +
        (kind === 'live' ? (opts.link ? `${opts.link.open ? 'BENDR is linked: this replaces what it is playing.' : 'BENDR opens in a new window, linked to CUTR.'} Nothing is uploaded.` : 'The live link is not available here.') : 'BENDR opens these with its own LOAD button. Nothing is uploaded.');
      return;
    }
    const d = notes(kind, sp);
    info.innerHTML = `${where}<br>${d.length ? '<b>NOT CARRIED OVER:</b><br>' + d.map((x) => '- ' + esc(x)).join('<br>') : 'Everything here is BENDR\'s own: nothing is left out.'}<br><br>BENDR opens these with its own LOAD button. Nothing is uploaded.`;
  };
  const go = await openDialog<boolean>(screen, `<b>SEND TO BENDR</b>${item ? ` · ${esc(item.name)}` : ''}`, [{ label: 'Cancel', value: false }, { label: 'Save…', value: true, isDefault: true }], false, (box) => {
    for (const k of KINDS) {
      if (item && (k.id === 'region' || k.id === 'live')) continue;
      if (k.id === 'live' && !opts.link) continue;
      const row = el('label', 'drow', box);
      const r = el('input', '', row) as HTMLInputElement;
      r.type = 'radio';
      r.name = 'sendkind';
      r.checked = k.id === kind;
      r.addEventListener('change', () => { kind = k.id; refresh(); });
      el('span', '', row, undefined, ' ' + k.label).title = k.tip;
    }
    const ar = el('label', 'drow', box);
    const a = el('input', '', ar) as HTMLInputElement;
    a.type = 'checkbox';
    a.checked = true;
    a.addEventListener('change', () => (withAudio = a.checked));
    el('span', '', ar, undefined, ' CLIP WITH THE SONG');
    info = el('div', 'dinfo', box);
    refresh();
    setTimeout(label, 0);
  }, 620);
  if (!go) return;
  const sp = spanOf(kind);
  if (!sp) return app.say(kind === 'region' ? 'Choose a region first.' : kind === 'scene' ? 'Put the playhead on a shot first.' : 'Select a shot first.');
  if (kind === 'live' && opts.link) {
    // open the window now, while the click still counts as the user's (pop-up rules)
    try {
      if (!opts.link.connect()) return;
    } catch (e) {
      return void alertDialog(screen, esc(e instanceof Error ? e.message : String(e)));
    }
  }
  const base = safe(item?.name ?? projectFileName(app.project, '').replace(/\.cutr$/, ''));
  const d = notes(kind, sp);
  try {
    if (kind === 'scene') {
      const ts = shotAtTime(tl, sp.start);
      if (!ts) return app.say('Put the playhead on a shot first.');
      app.setBusy({ label: 'Capturing the shot', fraction: 0.4 });
      const { patch } = await captureShotPatch(app, tl, ts);
      app.setBusy(null);
      const name = `${base}-shot${ts.index + 1}`;
      const src = ts.shot.patch ? null : ts.shot.source;
      if (src?.kind === 'media') {
        app.setBusy({ label: 'Checking the patch in BENDR', fraction: 0.6 });
        const v = await verifyPatch(patch);
        if (!v.ok) {
          app.setBusy(null);
          return void alertDialog(screen, `BENDR could not read this patch back: ${esc(v.problem ?? 'unknown')}. It was not saved.`);
        }
        const { bytes, file } = await buildShotZip(app, name, patch, src.mediaId, d, tl);
        app.setBusy(null);
        const ok = await saveFile(`${name}.bendr.zip`, new Blob([bytes as BlobPart], { type: 'application/zip' }), 'BENDR patch with footage');
        if (ok) app.say(file ? `Saved ${name}.bendr.zip: LOAD ${name}.json in BENDR, then drop ${file} on channel A.` : `Saved ${name}.bendr.zip. The footage was missing from the library, so only the patch is inside.`);
      } else await savePatch(screen, app, patch, name, d);
    } else if (kind === 'look') {
      app.setBusy({ label: 'Capturing the look', fraction: 0.5 });
      const patch = await captureLook(app, sp.start, tl);
      app.setBusy(null);
      await savePatch(screen, app, patch, `${base}-look`, d);
    } else if (kind === 'shot' || kind === 'region' || kind === 'package' || kind === 'live') {
      const ac = new AbortController();
      const perf = await capturePerformance(app, sp, (f) => app.setBusy({ label: 'Recording the BENDR performance', fraction: f }), ac.signal, tl, { cutrVersion: opts.version });
      app.setBusy(null);
      if (kind === 'live' && opts.link) {
        app.setBusy({ label: 'Sending to BENDR', fraction: 0.9 });
        const r = await opts.link.send(perf.patch, `${base} ${sp.start.toFixed(1)}-${sp.end.toFixed(1)} s`);
        app.setBusy(null);
        app.say(`In BENDR: ${perf.frames} keyframes over ${perf.len.toFixed(2)} s${perf.preroll ? ` (+${perf.preroll.toFixed(2)} s pre-roll)` : ''}. ${r.sent ? `Sent ${r.sent} file${r.sent === 1 ? '' : 's'}. ` : ''}${r.skipped ? `${r.skipped} BENDR already had. ` : ''}${r.missing.length ? `Not here to send: ${r.missing.join(', ')}. ` : ''}Press RETURN in BENDR to bring your edit back.`);
        return;
      }
      if (kind === 'package') {
        app.setBusy({ label: 'Packing', fraction: 0.8 });
        const thumb = await (async () => {
          await app.claimEngine();
          try {
            return await renderStill(app.driver!, tl, (sp.start + sp.end) / 2, app.project.output.fps, 320, 180, 1);
          } finally {
            app.releaseEngine();
          }
        })();
        const v = await verifyPatch(perf.patch);
        const { bytes, missing } = await buildPackage(app, { name: base, span: sp, patch: perf.patch, performance: true, thumb, disclosures: d, cutrVersion: opts.version }, tl);
        app.setBusy(null);
        const ok = await saveFile(`${base}.bendr-package.zip`, new Blob([bytes as BlobPart], { type: 'application/zip' }), 'BENDR package');
        if (ok) app.say(`Saved a BENDR package (${formatBytes(bytes.byteLength)}): ${perf.frames} performance keyframes over ${perf.len.toFixed(2)} s.${v.ok ? ' Checked in BENDR: it loads.' : ` BENDR check failed: ${v.problem}.`}${missing.length ? ` Not included (missing): ${missing.join(', ')}.` : ''}`);
      } else await savePatch(screen, app, perf.patch, `${base}-performance`, d, perf.frames);
    } else if (kind === 'still') {
      await app.claimEngine();
      let png: Blob;
      try {
        const { w, h } = outputSize(app.project.output);
        png = await renderStill(app.driver, tl, sp.start, app.project.output.fps, w, h);
      } finally {
        app.releaseEngine();
      }
      await saveFile(`${base}-${sp.start.toFixed(2)}s.png`, png, 'PNG image');
    } else if (kind === 'clip') {
      if (!app.audio) return void alertDialog(screen, 'Load a song first.');
      if (typeof VideoEncoder === 'undefined') return void alertDialog(screen, 'This browser cannot encode video (no WebCodecs).');
      const o = app.project.output;
      const { w, h } = outputSize(o);
      const plan = await planCodecs({ width: w, height: h, fps: o.fps, quality: o.quality, container: 'mp4' }, app.audio.sampleRate, app.audio.numberOfChannels);
      if (!plan) return void alertDialog(screen, 'This browser cannot encode this video.');
      if (item) return void alertDialog(screen, 'To render a Fridge item as a clip, APPLY it to a shot first, then SEND TO BENDR > RENDERED CLIP.');
      await runExport(screen, app, { width: w, height: h, fps: o.fps, quality: o.quality, start: sp.start, end: sp.end, container: plan.container, audio: withAudio }, plan, null, `${base}-clip.${plan.container}`);
    }
  } catch (e) {
    app.setBusy(null);
    if (e instanceof DOMException && e.name === 'AbortError') return;
    void alertDialog(screen, `Could not make the file: ${esc(e instanceof Error ? e.message : String(e))}`);
  }
}

async function savePatch(screen: HTMLElement, app: App, patch: BendrPatch, name: string, notes: string[], frames = 0): Promise<void> {
  app.setBusy({ label: 'Checking the patch in BENDR', fraction: 0.6 });
  const v = await verifyPatch(patch);
  app.setBusy(null);
  if (!v.ok) {
    void alertDialog(screen, `BENDR could not read this patch back: ${esc(v.problem ?? 'unknown')}. It was not saved.`);
    return;
  }
  const ok = await saveFile(`${name}.json`, new Blob([JSON.stringify(patch)], { type: 'application/json' }), 'BENDR patch');
  if (ok) app.say(`Saved ${name}.json${frames ? ` with a ${frames}-keyframe performance` : ''}. Checked in BENDR: it loads.${notes.length ? ` Not carried over: ${notes.length} thing${notes.length > 1 ? 's' : ''} (listed in the dialog).` : ''}`);
}

/** What a single-shot patch leaves out. */
function sceneNotes(app: App, sp: Span, tl: Timeline): string[] {
  const ts = shotAtTime(tl, sp.start);
  if (!ts) return [];
  const out = disclosures(app, sp, 'look', tl).filter((x) => !x.startsWith('Footage and stills'));
  if (!ts.shot.patch && ts.shot.source.kind === 'media') out.unshift('Footage and stills: a BENDR patch can name a file but not hold it. The file is saved beside the patch in the .zip: drop it on BENDR\'s channel A.');
  if (ts.shot.automation.some((l) => l.enabled) || tl.events.some((e) => e.time < sp.end && e.time + e.duration > sp.start)) out.push('The look is the shot at its start. Movement over the shot (automation, flashes, strobes and other events) is not part of a patch.');
  return out;
}
