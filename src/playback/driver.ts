/**
 * The engine driver: applies evaluated frames (src/timeline/evaluate.ts) to BENDR and renders.
 * Preview and export both go through here, so they cannot disagree about what a frame is.
 *
 * Determinism: every frame resets BENDR's Math.random to a seed made from the project seed and
 * the frame number, sets every channel's parameters in full, sets clocks explicitly, and resets
 * a channel's temporal state (feedback buffers, frame rings, flow fields) at its shot's onset.
 * Exact output therefore depends only on rendering frames in order from each shot's onset,
 * which the exporter does; the preview pre-rolls a bounded stretch when it jumps.
 */
import type { BendrEngine } from '../bendr/adapter';
import type { Channel, EngineSource } from '../bendr/types';
import type { ShotSource } from '../project/schema';
import { hash32 } from '../util/rng';
import type { ChannelState, FrameState } from '../timeline/evaluate';

/** Resolves media ids to URLs the engine window can load (object URLs). */
export interface MediaResolver {
  url(mediaId: string): Promise<string | null>;
  kind(mediaId: string): 'video' | 'image' | null;
  animated?(mediaId: string): boolean;
}

interface Loaded {
  key: string;
  /** source identity (what was loaded), so a split shot reusing a source does not reload */
  sig: string;
  onset: number;
  ok: boolean;
}

export interface DriverOptions {
  /** true: wait for videos to seek to the exact frame (export); false: let them play (preview) */
  exact: boolean;
}

export function sourceSig(s: ShotSource): string {
  switch (s.kind) {
    case 'media': return 'media:' + s.mediaId;
    case 'pattern': return 'pattern:' + s.pattern;
    case 'synth': return `synth:${s.shape}.${s.wave}.${s.col}`;
    case 'text': return 'text:' + JSON.stringify(s.text);
    case 'feed': return 'feed:' + s.feed;
    case 'glsl': return 'glsl:' + s.code.length + ':' + hash32(s.code);
  }
}

export class EngineDriver {
  private loaded = new Map<Channel, Loaded>();
  private pending = new Map<Channel, Promise<boolean>>();
  /** the latest load started on each channel (an older one finishing late must not win) */
  private loadGen = new Map<Channel, number>();
  private loads = 0;
  private lastFrame = -1;
  /** frames rendered since the last reset (for stats) */
  rendered = 0;
  missing = new Set<string>();

  constructor(
    readonly engine: BendrEngine,
    private media: MediaResolver,
    private seed: () => number,
  ) {}

  get bridge() {
    return this.engine.bridge;
  }

  setRaster(height: number, aspect: number): { w: number; h: number } | null {
    return this.bridge.setRaster(height, aspect);
  }

  /** Forget what is loaded (after the project changes substantially, or a new engine). */
  invalidate(): void {
    this.loaded.clear();
    this.pending.clear();
    this.loadGen.clear();
    this.lastFrame = -1;
  }

  private async toEngineSource(s: ShotSource): Promise<EngineSource | null> {
    switch (s.kind) {
      case 'pattern': return { kind: 'pattern', pattern: s.pattern };
      case 'synth': return { kind: 'synth', genMode: { shape: s.shape, wave: s.wave, col: s.col } };
      case 'text': return { kind: 'text', text: s.text };
      case 'feed': return { kind: 'feed', feed: s.feed };
      case 'glsl': return { kind: 'glsl', code: s.code };
      case 'media': {
        const url = await this.media.url(s.mediaId);
        const kind = this.media.kind(s.mediaId);
        if (!url || !kind) {
          this.missing.add(s.mediaId);
          return null;
        }
        return kind === 'video' ? { kind: 'video', url } : { kind: 'image', url, animated: this.media.animated?.(s.mediaId) ?? false };
      }
    }
  }

  /** Load a channel's source if it is not the one already there. Resolves when ready. */
  load(st: ChannelState): Promise<boolean> {
    const sig = sourceSig(st.source);
    const cur = this.loaded.get(st.ch);
    if (cur && cur.sig === sig && cur.key === st.key) return Promise.resolve(cur.ok);
    const pend = this.pending.get(st.ch);
    if (pend && cur?.key === st.key) return pend;
    const gen = ++this.loads;
    this.loadGen.set(st.ch, gen);
    const p = (async () => {
      let ok = false;
      if (cur && cur.sig === sig) ok = cur.ok;
      else {
        const es = await this.toEngineSource(st.source);
        try {
          ok = es ? await this.bridge.setSource(st.ch, es) : false;
        } catch (e) {
          console.warn(`CUTR: channel ${st.ch} could not load its source:`, e);
          ok = false;
        }
        // a missing or undecodable file shows BENDR's static rather than a stale picture
        if (!ok && this.loadGen.get(st.ch) === gen) await this.bridge.setSource(st.ch, { kind: 'pattern', pattern: 'static' });
      }
      // a newer load on this channel (another shot) took over while this one ran: leave it be
      if (this.loadGen.get(st.ch) !== gen) return ok;
      this.loaded.set(st.ch, { key: st.key, sig, onset: Number.NaN, ok });
      this.pending.delete(st.ch);
      return ok;
    })();
    this.loaded.set(st.ch, { key: st.key, sig: cur?.sig === sig ? sig : '?', onset: Number.NaN, ok: false });
    this.pending.set(st.ch, p);
    return p;
  }

  /** Is this channel's source loaded for this shot? */
  ready(st: ChannelState): boolean {
    const cur = this.loaded.get(st.ch);
    return !!cur && cur.key === st.key && cur.sig === sourceSig(st.source) && !this.pending.has(st.ch);
  }

  /** Load everything a frame needs (await before rendering it, in export). */
  async prepare(f: FrameState): Promise<void> {
    await Promise.all(f.live.map((st) => this.load(st)));
  }

  /**
   * Start loading upcoming frames' sources on channels that are not on screen now (preview
   * look-ahead: with three shot channels the next-but-one shot loads while this one plays).
   */
  preload(now: FrameState, next: FrameState[]): void {
    const busy = new Set(now.live.map((s) => s.ch));
    for (const f of next) for (const st of f.live) {
      if (busy.has(st.ch)) continue;
      const cur = this.loaded.get(st.ch);
      if (cur?.key === st.key) continue;
      void this.load(st);
      busy.add(st.ch);
    }
  }

  /**
   * Apply a frame and render it. `frame` is the frame number at the project rate; `dt` the
   * time since the previously rendered frame. Returns false if the engine lost its context.
   */
  async render(f: FrameState, frame: number, dt: number, opts: DriverOptions): Promise<boolean> {
    const b = this.bridge;
    for (const st of f.live) {
      if (!this.ready(st)) {
        if (opts.exact) await this.load(st);
        else void this.load(st);
      }
      const cur = this.loaded.get(st.ch);
      // the shot's channel starts clean at its onset (feedback, frame history, flow)
      if (cur && cur.key === st.key && cur.onset !== st.onset) {
        b.resetChannel(st.ch, st.clock);
        cur.onset = st.onset;
      }
      b.setChannelParams(st.ch, st.params);
      b.setClock(st.ch, st.clock);
      b.setStill(st.ch, st.still);
      if (st.video) {
        if (opts.exact) await b.seekVideo(st.ch, st.video.time);
        else b.driveVideo(st.ch, st.video.time, st.video.rate, true);
      }
    }
    b.setGlobals({ ...f.globals, bus1: f.bus1, bus2: f.bus2 });
    b.setMasterParams(f.master);
    b.setFinish(f.finish);
    b.setAudio(f.audio);
    b.setTempo(f.tempo.bpm, f.tempo.phase);
    if (f.bends) b.setBends(f.bends.held, f.bends.ch);
    else b.setBends({}, f.live[0]?.ch ?? 'A');
    b.seed(hash32(this.seed(), 'frame', frame));
    const ok = b.render(f.time, dt, frame);
    b.unseed();
    this.lastFrame = frame;
    this.rendered++;
    return ok;
  }

  get last(): number {
    return this.lastFrame;
  }

  pauseVideos(): void {
    this.bridge.pauseVideos();
  }
}
