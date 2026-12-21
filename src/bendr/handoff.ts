/**
 * SEND TO BENDR: hand material to standalone BENDR as files (BENDR is a separate page with its
 * own storage, so the handoff is always a file the user opens with BENDR's own LOAD):
 *
 *   CURRENT LOOK     the engine's whole state at the playhead as a BENDR patch (.json)
 *   PERFORMANCE      a shot or region as a BENDR patch carrying a performance take: BENDR's own
 *                    recorder format (perfTake: keyframes of every control at 24 Hz, only what
 *                    changed), recorded by rendering the span through the engine frame by frame
 *   RENDERED CLIP    the span exported as video (with or without the song)
 *   STILL            one frame as PNG
 *   PACKAGE          a .zip with the patch (and performance), the media files it uses, a
 *                    thumbnail, and cutr.json describing where it came from and what BENDR
 *                    cannot reproduce
 *
 * What BENDR cannot hold is listed (disclosures()), never silently dropped. Every patch is
 * checked by loading it into a second, editor-mode copy of the pinned BENDR (verifyPatch).
 */
import { createZip } from '@slopfactory/core/export';
import type { App } from '../app/app';
import { controlsOf } from '../control/defaults';
import { evaluate, type Timeline } from '../timeline/evaluate';
import { frameOf } from '../timeline/evaluate';
import { BendrEngine } from './adapter';
import type { BendrPatch } from './types';

export const PERF_HZ = 24;

export interface Span {
  start: number;
  end: number;
}

export interface PerfResult {
  patch: BendrPatch;
  frames: number;
  keys: number;
  len: number;
}

/** Render the timeline exactly from the span's channel onsets up to `t` (the engine is claimed). */
async function renderTo(app: App, tl: Timeline, from: number, to: number, each?: (k: number, t: number) => void, signal?: AbortSignal): Promise<void> {
  const d = app.driver!;
  const fps = app.project.output.fps;
  d.invalidate();
  d.bridge.flushAll();
  const f0 = evaluate(tl, from);
  const onset = f0.live.length ? Math.min(...f0.live.map((l) => l.onset)) : from;
  const first = frameOf(Math.max(onset, from - 2), fps);
  const last = frameOf(to, fps);
  for (let k = first; k <= last; k++) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    const f = evaluate(tl, k / fps);
    await d.prepare(f);
    await d.render(f, k, 1 / fps, { exact: true });
    each?.(k, k / fps);
    if (k % 12 === 0) await new Promise((r) => setTimeout(r, 0));
  }
}

/** CURRENT LOOK: the engine's whole state at `t`, as BENDR's own SAVE writes it. */
export async function captureLook(app: App, t: number, tl: Timeline = app.timeline): Promise<BendrPatch> {
  if (!app.driver) throw new Error('BENDR is not running');
  await app.claimEngine();
  try {
    await renderTo(app, tl, t, t);
    const p = app.driver.bridge.capturePatch();
    p.perfTake = [];
    p.perfLen = 0;
    return p;
  } finally {
    app.releaseEngine();
  }
}

/**
 * PERFORMANCE: render the span and sample every control 24 times a second, as BENDR's recorder
 * does, keeping only what changed. The patch is the state at the span's start.
 */
export async function capturePerformance(app: App, span: Span, onProgress?: (f: number) => void, signal?: AbortSignal, tl: Timeline = app.timeline): Promise<PerfResult> {
  if (!app.driver) throw new Error('BENDR is not running');
  const b = app.driver.bridge;
  await app.claimEngine();
  try {
    await renderTo(app, tl, span.start, span.start, undefined, signal);
    const patch = b.capturePatch();
    const first = b.perfFlat();
    const data: { t: number; v: Record<string, number> }[] = [{ t: 0, v: { ...first } }];
    const last = { ...first };
    let next = 1 / PERF_HZ;
    const len = span.end - span.start;
    const fps = app.project.output.fps;
    const k0 = frameOf(span.start, fps);
    const total = Math.max(1, frameOf(span.end, fps) - k0);
    let keys = 0;
    for (let k = k0 + 1; k <= frameOf(span.end, fps); k++) {
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      const f = evaluate(tl, k / fps);
      await app.driver.prepare(f);
      await app.driver.render(f, k, 1 / fps, { exact: true });
      const t = k / fps - span.start;
      if (t + 1e-6 >= next) {
        next += 1 / PERF_HZ;
        const now = b.perfFlat();
        const d: Record<string, number> = {};
        let n = 0;
        for (const key in now) if (now[key] !== last[key]) { d[key] = now[key]!; last[key] = now[key]!; n++; }
        if (n) { data.push({ t: Math.round(t * 1e4) / 1e4, v: d }); keys += n; }
      }
      if (k % 12 === 0) {
        onProgress?.((k - k0) / total);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    patch.perfTake = data;
    patch.perfLen = Math.round(len * 1e4) / 1e4;
    return { patch, frames: data.length, keys, len };
  } finally {
    app.releaseEngine();
  }
}

/** What BENDR cannot reproduce of this span, in words. */
export function disclosures(app: App, span: Span, kind: 'look' | 'performance' | 'clip' | 'still' | 'package', tl: Timeline = app.timeline): string[] {
  const out: string[] = [];
  const c = controlsOf(tl.project);
  const shots = tl.shots.filter((s) => s.shot.end > span.start && s.shot.start < Math.max(span.end, span.start + 1e-3));
  if (kind === 'clip' || kind === 'still') return out;
  // Colour Lab's finishing pass has no BENDR counterpart
  const step = Math.max(1 / 12, (span.end - span.start) / 48);
  let finish = false;
  for (let t = span.start; t <= Math.max(span.start, span.end) + 1e-6 && !finish; t += step) finish = !!evaluate(tl, t).finish;
  if (finish && !c.colour.bypass) out.push('Colour Lab corrections, palettes and colour choreography are CUTR\'s own finishing pass after BENDR: the patch does not carry them (BENDR\'s own colour damage settings are included). RENDERED CLIP keeps them.');
  if (shots.some((s) => s.shot.source.kind === 'media')) out.push('Footage and stills: a BENDR patch cannot hold files. The package puts them in media/; load them into BENDR\'s channel source.');
  if (kind === 'performance' || kind === 'package') {
    const srcs = new Set(shots.map((s) => JSON.stringify(s.shot.source)));
    if (srcs.size > 1) out.push(`This span changes source ${srcs.size - 1} time${srcs.size > 2 ? 's' : ''}. BENDR performances record controls only: the sources are those at the start of the span.`);
    if (shots.length > 1) out.push(`CUTR plays shots on alternating channels with its own transitions. The performance records the mixer and every channel's controls, but source loads at each cut are not part of a BENDR take.`);
    if (tl.project.titles.some((t) => t.end > span.start && t.start < span.end)) out.push('Titles are recorded as the text channel\'s state at the start; their text changes are not part of a BENDR take.');
  }
  if (c.holds.some((h) => h.end > span.start && h.start < span.end && h.behaviour === 'evolve')) out.push('An EVOLVE hold drifts the look over time: the performance records the drift as control movement.');
  return out;
}

/** Load a patch into a second, editor-mode copy of the pinned BENDR and read it back. */
export async function verifyPatch(patch: BendrPatch): Promise<{ ok: boolean; frames: number; len: number; problem?: string }> {
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', left: '-10000px', top: '0', width: '320px', height: '180px', visibility: 'hidden' });
  document.body.append(host);
  let e: BendrEngine | null = null;
  try {
    e = await BendrEngine.create({ host, mode: 'editor' });
    e.bridge.applyPatch(JSON.parse(JSON.stringify(patch)) as BendrPatch);
    const info = e.bridge.perfInfo();
    const want = Array.isArray(patch.perfTake) ? (patch.perfTake as unknown[]).length : 0;
    const ok = info.frames === want;
    return { ok, frames: info.frames, len: info.len, problem: ok ? undefined : `BENDR read ${info.frames} of ${want} performance keyframes` };
  } catch (err) {
    return { ok: false, frames: 0, len: 0, problem: err instanceof Error ? err.message : String(err) };
  } finally {
    e?.dispose();
    host.remove();
  }
}

export interface PackageInput {
  name: string;
  span: Span;
  patch: BendrPatch;
  performance: boolean;
  thumb?: Blob | null;
  disclosures: string[];
  cutrVersion: string;
}

/** The PACKAGE zip: patch, media, thumbnail and cutr.json. */
export async function buildPackage(app: App, i: PackageInput, tl: Timeline = app.timeline): Promise<{ bytes: Uint8Array; missing: string[] }> {
  const enc = new TextEncoder();
  const shots = tl.shots.filter((s) => s.shot.end > i.span.start && s.shot.start < Math.max(i.span.end, i.span.start + 1e-3));
  const mediaIds = new Set(shots.flatMap((s) => (s.shot.source.kind === 'media' ? [s.shot.source.mediaId] : [])));
  const media = tl.project.media.filter((m) => mediaIds.has(m.id));
  const entries = [{ name: `${i.name}.bendr.json`, data: enc.encode(JSON.stringify(i.patch)) }];
  const missing: string[] = [];
  const files: { name: string; hash: string; mime: string; bytes: number }[] = [];
  for (const m of media) {
    const rec = await app.library.store.get(m.hash);
    if (!rec) { missing.push(m.name); continue; }
    const safe = m.name.replace(/[^\w.\- ]+/g, '_');
    entries.push({ name: `media/${safe}`, data: new Uint8Array(await rec.blob.arrayBuffer()) });
    files.push({ name: `media/${safe}`, hash: m.hash, mime: m.mime, bytes: m.bytes });
  }
  if (i.thumb) entries.push({ name: 'thumbnail.png', data: new Uint8Array(await i.thumb.arrayBuffer()) });
  const meta = {
    format: 'cutr-bendr-package',
    version: 1,
    cutr: i.cutrVersion,
    bendr: app.engine?.info.version ?? null,
    created: new Date().toISOString(),
    project: app.project.name,
    song: app.project.song?.name ?? null,
    span: i.span,
    performance: i.performance ? { frames: (i.patch.perfTake as unknown[] | undefined)?.length ?? 0, seconds: i.patch.perfLen ?? 0, rate: PERF_HZ } : null,
    shots: shots.map((s) => ({ start: s.shot.start, end: s.shot.end, source: s.shot.source.kind, ingredients: s.shot.look.ingredients })),
    media: files,
    missing,
    notSupportedByBendr: i.disclosures,
  };
  entries.push({ name: 'cutr.json', data: enc.encode(JSON.stringify(meta, null, 1)) });
  entries.push({
    name: 'README.txt',
    data: enc.encode(
      [
        `CUTR -> BENDR package: ${i.name}`,
        '',
        `1. Open BENDR and use its LOAD button on ${i.name}.bendr.json.`,
        i.performance ? '2. Press PLAY in BENDR\'s performance strip to play the take (it loops).' : '2. The patch is a single look.',
        files.length ? '3. Footage and stills are in media/: load them into the channel source in BENDR.' : '3. No media files are needed.',
        '',
        'Not carried over:',
        ...(i.disclosures.length ? i.disclosures.map((d) => ' - ' + d) : [' - nothing']),
        '',
      ].join('\n'),
    ),
  });
  return { bytes: createZip(entries), missing };
}

/**
 * SCENE AS PATCH with footage: the patch and the shot's media file in a .zip, since a BENDR patch
 * can name a file but not hold it.
 */
export async function buildShotZip(app: App, name: string, patch: BendrPatch, mediaId: string, notes: string[], tl: Timeline = app.timeline): Promise<{ bytes: Uint8Array; file: string | null }> {
  const enc = new TextEncoder();
  const entries = [{ name: `${name}.json`, data: enc.encode(JSON.stringify(patch)) }];
  const m = tl.project.media.find((x) => x.id === mediaId);
  const rec = m ? await app.library.store.get(m.hash) : null;
  let file: string | null = null;
  if (m && rec) {
    file = m.name.replace(/[^\w.\- ]+/g, '_');
    entries.push({ name: file, data: new Uint8Array(await rec.blob.arrayBuffer()) });
  }
  entries.push({
    name: 'README.txt',
    data: enc.encode(
      [
        `CUTR -> BENDR: ${name}`,
        '',
        `1. Open BENDR and use its LOAD button on ${name}.json.`,
        file ? `2. Drop ${file} on BENDR's channel A.` : '2. The footage file was missing from CUTR\'s library, so it is not included.',
        '',
        'Not carried over:',
        ...(notes.length ? notes.map((d) => ' - ' + d) : [' - nothing']),
        '',
      ].join('\n'),
    ),
  });
  return { bytes: createZip(entries), file };
}
