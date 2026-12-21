/**
 * One shot, on its own, as a BENDR patch.
 *
 * The shot goes on BENDR's channel A with its source, its channel parameters at its start and
 * the output section, and nothing else: no transition, no events (flash, strobe, still…), no
 * title, and the bus 1 fader fully on A. EDIT IN BENDR loads a shot this way, and SEND TO BENDR >
 * SCENE AS PATCH saves the same thing as a file, so both show the shot exactly the same.
 *
 * A shot with hand edits (a BENDR patch applied to it) loads that patch as it is.
 */
import type { App } from '../app/app';
import { evaluate, type Timeline, type TimelineShot } from '../timeline/evaluate';
import { BendrEngine } from './adapter';
import type { BendrBridge, BendrPatch, EngineSource } from './types';

/** The timeline shot playing at `t`, or null. */
export function shotAtTime(tl: Timeline, t: number): TimelineShot | null {
  return tl.shots.find((s) => t >= s.shot.start && t < s.shot.end) ?? null;
}

/** The time a shot's look is read at: its start, inside the shot. */
export function lookTime(ts: TimelineShot): number {
  return Math.min(ts.shot.end - 1e-3, ts.shot.start + 1e-3);
}

/**
 * Load a shot, cleanly, into channel A of an engine that has just been reset. Returns the name
 * of a media file that could not be loaded, if any.
 */
export async function loadShotClean(b: BendrBridge, app: App, tl: Timeline, ts: TimelineShot): Promise<{ missing?: string }> {
  b.resetAll();
  const { shot } = ts;
  if (shot.patch) {
    b.applyPatch(shot.patch);
    return {};
  }
  // the shot as the director made it, at its start, with no events or titles laid over it
  const f = evaluate({ ...tl, events: [], titles: [] }, lookTime(ts));
  const st = f.live.find((l) => l.key === shot.id);
  let missing: string | undefined;
  if (st) {
    const src = st.source;
    let es: EngineSource | null = null;
    if (src.kind === 'media') {
      const url = await app.library.url(src.mediaId);
      const kind = app.library.kind(src.mediaId);
      if (url && kind) es = kind === 'video' ? { kind: 'video', url } : { kind: 'image', url, animated: app.library.animated(src.mediaId) };
      else missing = tl.project.media.find((m) => m.id === src.mediaId)?.name ?? 'a media file';
    } else if (src.kind === 'pattern') es = { kind: 'pattern', pattern: src.pattern };
    else if (src.kind === 'synth') es = { kind: 'synth', genMode: { shape: src.shape, wave: src.wave, col: src.col } };
    else if (src.kind === 'text') es = { kind: 'text', text: src.text };
    else if (src.kind === 'feed') es = { kind: 'feed', feed: src.feed };
    else if (src.kind === 'glsl') es = { kind: 'glsl', code: src.code };
    if (es) await b.setSource('A', es);
    b.setChannelParams('A', st.params);
  }
  // only channel A on air: bus 1 fader on A, bus 2 (titles) off
  b.setMasterParams({ ...f.master, abMix: 0, cdMix: 0, busMix: 0 });
  b.setGlobals({ ...f.globals, bus1: ['A', 'B'], bus2: ['C', 'D'] });
  return { missing };
}

/** The shot as a BENDR patch, made in a hidden copy of BENDR so the preview is not disturbed. */
export async function captureShotPatch(app: App, tl: Timeline, ts: TimelineShot): Promise<{ patch: BendrPatch; missing?: string }> {
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', left: '-10000px', top: '0', width: '320px', height: '180px', visibility: 'hidden' });
  document.body.append(host);
  let e: BendrEngine | null = null;
  try {
    e = await BendrEngine.create({ host, mode: 'editor' });
    const { missing } = await loadShotClean(e.bridge, app, tl, ts);
    const patch = e.bridge.capturePatch();
    patch.cutrChannel = 'A';
    patch.perfTake = [];
    patch.perfLen = 0;
    return { patch, missing };
  } finally {
    e?.bridge.pauseVideos();
    e?.dispose();
    host.remove();
  }
}
