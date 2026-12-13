/**
 * Preview playback. The audio clock is the master: the picture follows the AudioContext's
 * time, never the other way round, so the music never stutters to wait for a frame. Frames
 * are rendered at the project frame rate (only when the frame number changes), so feedback
 * and decays evolve at the same rate as in the export; when the browser cannot keep up,
 * frames are dropped (BENDR is told the real time step) and the counters say so.
 *
 * Seeking pre-rolls: BENDR's feedback and temporal effects need the frames before the one
 * shown, so after a jump the channel is reset at the shot's onset and up to `prerollSeconds`
 * of frames are rendered unseen. Exact pictures after a jump need the export's full pre-roll;
 * the preview's is bounded so scrubbing stays responsive (OPTIONS > SEEK ACCURACY).
 */
import { evaluate, frameOf, timeOf, type FrameState, type Timeline } from '../timeline/evaluate';
import type { EngineDriver } from './driver';

export interface PreviewStats {
  fps: number;
  dropped: number;
  renderMs: number;
}

export class Preview {
  readonly ctx: AudioContext;
  private buffer: AudioBuffer | null = null;
  private node: AudioBufferSourceNode | null = null;
  private gain: GainNode;
  private startedAt = 0;
  private offset = 0;
  private raf = 0;
  private busy = false;
  private lastRendered = -1;
  private pendingSeek: number | null = null;
  playing = false;
  loop: { start: number; end: number } | null = null;
  prerollSeconds = 1;
  fps = 30;
  timeline: Timeline | null = null;
  stats: PreviewStats = { fps: 0, dropped: 0, renderMs: 0 };
  private fpsWindow: number[] = [];
  /** called after each rendered frame (draw the monitor) and on every tick (playhead) */
  onFrame: (f: FrameState) => void = () => {};
  onTick: (t: number) => void = () => {};
  onEnd: () => void = () => {};
  /** something else is using the engine (picture check, export): render nothing until released */
  held = false;
  /** engine work under way (a pre-roll, a playback frame), so hold() can wait for it */
  private inflight = new Set<Promise<unknown>>();
  /** asked before playback starts, so whoever holds the engine can let go of it */
  beforePlay: () => Promise<void> = async () => {};

  constructor(private driver: EngineDriver | null) {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AC({ latencyHint: 'playback' });
    this.gain = this.ctx.createGain();
    this.gain.connect(this.ctx.destination);
  }

  setDriver(d: EngineDriver | null): void {
    this.driver = d;
    this.lastRendered = -1;
  }

  setAudio(buffer: AudioBuffer | null): void {
    this.stop();
    this.buffer = buffer;
    this.offset = 0;
  }

  get duration(): number {
    return this.buffer?.duration ?? this.timeline?.duration ?? 0;
  }

  /** Current song time in seconds. */
  get time(): number {
    if (!this.playing) return this.offset;
    const t = this.ctx.currentTime - this.startedAt;
    return Math.min(this.duration, t);
  }

  set volume(v: number) {
    this.gain.gain.value = v;
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p);
    const done = () => this.inflight.delete(p);
    p.then(done, done);
    return p;
  }

  /**
   * Stop using the engine and wait until no frame of ours is still being rendered, so another
   * user (an export, a still) starts from a quiet engine. Nothing renders until release().
   */
  async hold(): Promise<void> {
    this.pause();
    this.held = true;
    this.pendingSeek = null;
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }

  release(): void {
    this.held = false;
  }

  async play(from = this.offset): Promise<void> {
    if (!this.buffer) return;
    await this.beforePlay();
    // an export or still has the engine: playing now would render into it
    if (this.held) return;
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.stopNode();
    const t0 = Math.max(0, Math.min(from, this.duration - 0.01));
    await this.track(this.prerollTo(t0));
    const n = this.ctx.createBufferSource();
    n.buffer = this.buffer;
    n.connect(this.gain);
    // start a little ahead so the first frame and the sound line up
    const when = this.ctx.currentTime + 0.03;
    n.start(when, t0);
    this.startedAt = when - t0;
    this.node = n;
    this.playing = true;
    this.stats.dropped = 0;
    n.onended = () => {
      if (this.node !== n) return;
      this.playing = false;
      this.offset = this.duration;
      this.onEnd();
    };
    this.loopTick();
  }

  pause(): void {
    if (!this.playing) return;
    this.offset = this.time;
    this.stopNode();
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.driver?.pauseVideos();
  }

  stop(): void {
    this.pause();
    this.stopNode();
    this.playing = false;
  }

  toggle(): void {
    if (this.playing) this.pause();
    else void this.play();
  }

  private stopNode(): void {
    if (this.node) {
      const n = this.node;
      this.node = null;
      try { n.stop(); } catch { /* already stopped */ }
      n.disconnect();
    }
  }

  /** Jump (while playing or paused). Renders the frame at t with a bounded pre-roll. */
  seek(t: number): void {
    t = Math.max(0, Math.min(t, this.duration));
    if (this.playing) {
      void this.play(t);
      return;
    }
    this.offset = t;
    this.onTick(t);
    this.pendingSeek = t;
    void this.drainSeek();
  }

  private async drainSeek(): Promise<void> {
    if (this.busy) return;
    while (this.pendingSeek !== null) {
      const t = this.pendingSeek;
      this.pendingSeek = null;
      this.busy = true;
      try {
        await this.track(this.prerollTo(t));
      } finally {
        this.busy = false;
      }
    }
  }

  /** Render the frame at t, after rendering up to prerollSeconds of the frames leading to it. */
  async prerollTo(t: number): Promise<void> {
    const tl = this.timeline, d = this.driver;
    if (!tl || !d || this.held) return;
    const target = frameOf(t, this.fps);
    const f = evaluate(tl, timeOf(target, this.fps));
    await d.prepare(f);
    const onset = Math.min(...f.live.map((l) => l.onset), t);
    const from = Math.max(frameOf(onset, this.fps), target - Math.round(this.prerollSeconds * this.fps));
    const dt = 1 / this.fps;
    for (let k = from; k < target; k++) {
      if (this.pendingSeek !== null || this.held) return; // a newer seek arrived, or the engine was claimed
      const fk = evaluate(tl, timeOf(k, this.fps));
      await d.render(fk, k, dt, { exact: true });
    }
    if (this.held) return;
    await d.render(f, target, dt, { exact: true });
    this.lastRendered = target;
    this.onFrame(f);
  }

  /** Re-render the current frame (after an edit, while paused). */
  refresh(): void {
    if (!this.playing) this.seek(this.offset);
  }

  private loopTick = (): void => {
    if (!this.playing) return;
    this.raf = requestAnimationFrame(this.loopTick);
    let t = this.time;
    if (this.loop && t >= this.loop.end) {
      void this.play(this.loop.start);
      return;
    }
    this.onTick(t);
    if (this.busy || this.held || !this.timeline || !this.driver) return;
    const frame = frameOf(t, this.fps);
    if (frame === this.lastRendered) return;
    const skipped = this.lastRendered >= 0 ? frame - this.lastRendered - 1 : 0;
    if (skipped > 0) this.stats.dropped += skipped;
    const dt = this.lastRendered >= 0 && frame > this.lastRendered ? (frame - this.lastRendered) / this.fps : 1 / this.fps;
    t = timeOf(frame, this.fps);
    const f = evaluate(this.timeline, t);
    this.busy = true;
    const t0 = performance.now();
    void this.track(this.driver.render(f, frame, dt, { exact: false }))
      .then(() => {
        this.stats.renderMs = this.stats.renderMs * 0.9 + (performance.now() - t0) * 0.1;
        this.lastRendered = frame;
        const now = performance.now();
        this.fpsWindow.push(now);
        while (this.fpsWindow.length && now - this.fpsWindow[0]! > 1000) this.fpsWindow.shift();
        this.stats.fps = this.fpsWindow.length;
        this.onFrame(f);
        // look ahead: start loading the sources of the next shots on idle channels
        if (this.timeline && this.driver) this.driver.preload(f, [evaluate(this.timeline, t + 1.5), evaluate(this.timeline, t + 3)]);
      })
      .finally(() => (this.busy = false));
  };

  dispose(): void {
    this.stop();
    void this.ctx.close();
  }
}
