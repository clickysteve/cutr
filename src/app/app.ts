/**
 * The CUTR application state: the project, the song (audio and analysis), undo history,
 * the selection, the BENDR engine and the preview. The UI reads from here and calls its
 * actions; every change to the project goes through `commit()` so undo, autosave and the
 * timeline stay in step.
 */
import { decodeSample, toAudioBuffer } from '@slopfactory/core/sampler';
import { sampleFromBytes, type SampleStore } from '@slopfactory/core/storage';
import { ANALYSIS_VERSION, type SongAnalysis } from '../analysis/model';
import { BendrEngine, EngineError } from '../bendr/adapter';
import { COMMANDS, runCommand, type CommandId, type Selection } from '../director/commands';
import { flashRisk } from '../director/controls';
import { BUILT_IN, findPersonality, parsePersonality, type Personality } from '../director/personalities';
import { MediaLibrary } from '../media/library';
import { blobStore, songStore } from '../media/store';
import { EngineDriver } from '../playback/driver';
import { Preview } from '../playback/preview';
import { applyAnalysis, newProject, touch } from '../project/create';
import { History } from '../project/history';
import { parseProject, serializeProject } from '../project/io';
import { KvStore } from '../project/kv';
import { ASPECTS, type ControlId, type Project } from '../project/schema';
import { buildTimeline, evaluate, frameOf, timeOf, type FrameState, type Timeline } from '../timeline/evaluate';
import { FAULT_WORDS, judgeShot, measurePicture, probeTimes, SAME_DISTANCE, thumbDistance, type PictureFault, type PictureStats } from '../director/sanity';
import type { AnalysisMessage, AnalysisRequest } from '../workers/analysis.worker';
import type { ViewBypass } from '../control/apply';
import { controlsOf } from '../control/defaults';
import type { ProjectControls } from '../control/types';

export type Change = 'project' | 'selection' | 'song' | 'analysis' | 'status' | 'transport' | 'engine' | 'busy';

export interface Busy {
  label: string;
  fraction: number;
}

/** Longest song CUTR will decode (the decoded audio is held in memory for playback and export). */
export const MAX_SONG_SECONDS = 30 * 60;
export const MAX_SONG_BYTES = 1024 * 1024 * 1024;

const LS_PERSONALITIES = 'cutr.personalities';
const AUTOSAVE_KEY = 'autosave';
const RECENT_KEY = 'recent';

export interface RecentEntry {
  id: string;
  name: string;
  modified: string;
  song: string | null;
}

/** raster height the picture check renders at */
const CHECK_HEIGHT = 180;

export class App {
  project: Project = newProject();
  analysis: SongAnalysis | null = null;
  audio: AudioBuffer | null = null;
  /** max |sample| per 1/100 s, for the waveform lane */
  peaks: Float32Array | null = null;
  readonly peakRate = 100;
  timeline: Timeline = buildTimeline(this.project, null);
  history = new History();
  selection: { shots: Set<string>; scenes: Set<string>; region: { start: number; end: number } | null } = { shots: new Set(), scenes: new Set(), region: null };
  status = 'LOAD A SONG (drop an audio file anywhere, or SONG > LOAD SONG). PRESS DIRECT. GET A MUSIC VIDEO.';
  busy: Busy | null = null;
  engine: BendrEngine | null = null;
  engineError: string | null = null;
  driver: EngineDriver | null = null;
  preview: Preview;
  readonly library = new MediaLibrary(blobStore());
  readonly songs: SampleStore = songStore();
  readonly kv = new KvStore('cutr');
  /** user personalities saved in this browser */
  saved: Personality[] = [];
  /** the director settings changed since the last generation */
  stale = false;
  /** last rendered frame (for the monitor overlay) */
  frame: FrameState | null = null;
  private listeners = new Set<(c: Set<Change>) => void>();
  private pending = new Set<Change>();
  private autosaveTimer = 0;
  private worker: Worker | null = null;
  private workerId = 0;
  dirty = false;

  constructor() {
    this.preview = new Preview(null);
    this.preview.onTick = () => this.emit('transport');
    this.preview.onEnd = () => this.emit('transport');
    this.preview.beforePlay = () => this.stopCheck();
    try {
      const raw = JSON.parse(localStorage.getItem(LS_PERSONALITIES) ?? '[]') as unknown[];
      this.saved = raw.flatMap((r) => {
        try {
          return [parsePersonality(r)];
        } catch {
          return [];
        }
      });
    } catch {
      this.saved = [];
    }
    this.syncPreview();
  }

  // ---------------------------------------------------------------- change notification

  on(fn: (c: Set<Change>) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(...c: Change[]): void {
    const first = this.pending.size === 0;
    for (const x of c) this.pending.add(x);
    if (!first) return;
    queueMicrotask(() => {
      const s = new Set(this.pending);
      this.pending.clear();
      for (const l of this.listeners) l(s);
    });
  }

  say(status: string): void {
    this.status = status;
    this.emit('status');
  }

  setBusy(b: Busy | null): void {
    this.busy = b;
    this.emit('busy');
  }

  // ---------------------------------------------------------------- engine

  async startEngine(host: HTMLElement): Promise<void> {
    try {
      this.engine = await BendrEngine.create({ host });
      this.engineError = null;
    } catch (e) {
      this.engine = null;
      this.engineError = e instanceof EngineError ? e.message : `BENDR could not start: ${e instanceof Error ? e.message : String(e)}`;
      this.say(this.engineError);
      this.emit('engine');
      return;
    }
    this.driver = new EngineDriver(this.engine, this.library, () => this.project.director.seed);
    this.preview.setDriver(this.driver);
    this.applyPreviewRaster();
    this.emit('engine');
    this.preview.refresh();
  }

  /** Preview raster: the project's aspect at the chosen preview height. */
  applyPreviewRaster(): void {
    if (!this.driver) return;
    const o = this.project.output;
    this.driver.setRaster(o.previewHeight, ASPECTS[o.aspect]);
    this.driver.invalidate();
  }

  // ---------------------------------------------------------------- project changes

  get custom(): Personality[] {
    const fromProject = this.project.personalities.flatMap((r) => {
      try {
        return [parsePersonality(r)];
      } catch {
        return [];
      }
    });
    const ids = new Set(fromProject.map((p) => p.id));
    return [...fromProject, ...this.saved.filter((p) => !ids.has(p.id))];
  }

  get personalities(): Personality[] {
    return [...BUILT_IN, ...this.custom];
  }

  get personality(): Personality {
    return findPersonality(this.project.director.personality, this.custom);
  }

  /**
   * Replace the project with a changed one. `label` names the undo step (null: no undo step,
   * e.g. a value being dragged, which is recorded once by beginGesture).
   */
  commit(next: Project, label: string | null, opts: { regenerated?: boolean } = {}): void {
    if (label !== null) this.history.push(this.project, label);
    this.project = touch(next);
    if (opts.regenerated) this.stale = false;
    this.dirty = true;
    this.pruneSelection();
    this.rebuild();
    this.scheduleAutosave();
    this.emit('project');
  }

  /** The project's timeline changed: rebuild the evaluator and refresh the picture. */
  rebuild(): void {
    this.timeline = buildTimeline(this.project, this.analysis, this.bypass);
    this.library.sync(this.project.media);
    this.syncPreview();
    this.preview.refresh();
  }

  private syncPreview(): void {
    this.preview.timeline = this.timeline;
    this.preview.fps = this.project.output.fps;
    this.preview.loop = this.selection.region && this.loopOn ? this.selection.region : null;
  }

  loopOn = false;

  setLoop(on: boolean): void {
    this.loopOn = on && !!this.selection.region;
    this.syncPreview();
    this.emit('transport');
  }

  private gestureBase: Project | null = null;
  private gestureLabel = '';
  /** Start a continuous change (a slider drag): one undo step for the whole gesture. */
  beginGesture(label: string): void {
    if (!this.gestureBase) {
      this.gestureBase = this.project;
      this.gestureLabel = label;
    }
  }
  endGesture(): void {
    if (this.gestureBase && this.gestureBase !== this.project) this.history.push(this.gestureBase, this.gestureLabel);
    this.gestureBase = null;
  }

  undo(): void {
    this.endGesture();
    const e = this.history.undo(this.project);
    if (!e) return this.say('Nothing to undo.');
    this.project = e.p;
    this.afterJump();
    this.say(`Undid ${e.label}.`);
  }

  redo(): void {
    const e = this.history.redo(this.project);
    if (!e) return this.say('Nothing to redo.');
    this.project = e.p;
    this.afterJump();
    this.say(`Redid ${e.label}.`);
  }

  private afterJump(): void {
    this.dirty = true;
    this.pruneSelection();
    if (this.driver) this.applyPreviewRaster();
    this.rebuild();
    this.scheduleAutosave();
    this.emit('project', 'selection');
  }

  private pruneSelection(): void {
    const shotIds = new Set(this.project.scenes.flatMap((s) => s.shots.map((x) => x.id)));
    const sceneIds = new Set(this.project.scenes.map((s) => s.id));
    for (const id of this.selection.shots) if (!shotIds.has(id)) this.selection.shots.delete(id);
    for (const id of this.selection.scenes) if (!sceneIds.has(id)) this.selection.scenes.delete(id);
  }

  // ---------------------------------------------------------------- creative controls

  /** Transient compare switches: evaluate without Frame Control, colour or rules (not saved). */
  bypass: ViewBypass = {};

  setBypass(k: keyof ViewBypass, on: boolean): void {
    if (!!this.bypass[k] === on) return;
    this.bypass = { ...this.bypass, [k]: on };
    this.rebuild();
    this.emit('project');
  }

  /** The project's creative controls (a version-1 project reads as FREE). */
  get controls(): ProjectControls {
    return controlsOf(this.project);
  }

  /** Change the creative controls (label null: part of a gesture, or no undo step). */
  setControls(next: ProjectControls, label: string | null): void {
    this.commit({ ...this.project, controls: next }, label);
  }

  /** The shot under a time, as a project shot id (holds and loops map back to their shot). */
  shotAt(t: number): string | null {
    const ts = this.timeline.shots.find((s) => t >= s.shot.start && t < s.shot.end);
    return ts?.baseId ?? null;
  }

  /** Ids of shots carried by holds that protect them from regeneration. */
  get heldShots(): Set<string> {
    return new Set(this.controls.holds.filter((h) => h.protect).map((h) => h.shotId));
  }

  // ---------------------------------------------------------------- selection

  selectShot(id: string | null, add = false): void {
    if (!add) {
      this.selection.shots.clear();
      this.selection.scenes.clear();
    }
    if (id) {
      if (add && this.selection.shots.has(id)) this.selection.shots.delete(id);
      else this.selection.shots.add(id);
    }
    this.emit('selection');
  }

  selectScene(id: string | null, add = false): void {
    if (!add) {
      this.selection.shots.clear();
      this.selection.scenes.clear();
    }
    if (id) {
      if (add && this.selection.scenes.has(id)) this.selection.scenes.delete(id);
      else this.selection.scenes.add(id);
    }
    this.emit('selection');
  }

  setRegion(r: { start: number; end: number } | null): void {
    this.selection.region = r && r.end - r.start > 0.05 ? r : null;
    if (!this.selection.region) this.loopOn = false;
    this.syncPreview();
    this.emit('selection', 'transport');
  }

  clearSelection(): void {
    this.selection.shots.clear();
    this.selection.scenes.clear();
    this.emit('selection');
  }

  get hasSelection(): boolean {
    return this.selection.shots.size > 0 || this.selection.scenes.size > 0 || !!this.selection.region;
  }

  // ---------------------------------------------------------------- director

  setControl(id: ControlId, v: number): void {
    const controls = { ...this.project.director.controls, [id]: Math.round(v * 1000) / 1000 };
    this.commit({ ...this.project, director: { ...this.project.director, controls } }, null);
    this.stale = this.project.scenes.length > 0;
  }

  setPersonality(id: string, keepControls = false): void {
    const p = findPersonality(id, this.custom);
    const controls = keepControls ? this.project.director.controls : { ...p.controls };
    this.commit({ ...this.project, director: { ...this.project.director, personality: p.id, controls } }, `personality ${p.name}`);
    this.stale = this.project.scenes.length > 0;
    this.say(`${p.name}: ${p.blurb}${this.project.scenes.length ? ' Press DIRECT to generate with it.' : ''}`);
  }

  setSeed(seed: number): void {
    const s = Math.max(1, Math.min(999_999, Math.floor(seed)));
    this.commit({ ...this.project, director: { ...this.project.director, seed: s } }, 'seed');
    this.stale = this.project.scenes.length > 0;
  }

  setReducedFlashing(on: boolean): void {
    this.commit({ ...this.project, director: { ...this.project.director, reducedFlashing: on } }, on ? 'reduced flashing on' : 'reduced flashing off');
    this.stale = this.project.scenes.length > 0;
  }

  /** Can the director work yet? It needs a song (its length and structure). */
  get canDirect(): boolean {
    return !!this.project.song && this.project.sections.length > 0;
  }

  command(id: CommandId): void {
    if (!this.canDirect) {
      this.say('Load a song first: the director needs its length and structure.');
      return;
    }
    if (id !== 'direct' && id !== 'redirect' && id !== 'surprise' && !this.project.scenes.length) id = 'direct';
    const sel: Selection = { shots: [...this.selection.shots], scenes: [...this.selection.scenes], region: this.selection.region };
    // DIRECT with a region regenerates only that region; without a selection, everything
    const t0 = performance.now();
    let next: Project;
    try {
      // held shots are protected from regeneration like locked ones, without touching their lock
      const held = this.heldShots;
      const lockHeld = (p: Project, on: boolean, orig?: Project): Project => ({
        ...p,
        scenes: p.scenes.map((sc) => ({ ...sc, shots: sc.shots.map((x) => (held.has(x.id) ? { ...x, locked: on ? true : !!orig?.scenes.flatMap((o) => o.shots).find((o) => o.id === x.id)?.locked } : x)) })),
      });
      const base = held.size ? lockHeld(this.project, true) : this.project;
      next = runCommand(id, base, this.analysis, sel, this.custom);
      if (held.size) next = lockHeld(next, false, this.project);
    } catch (e) {
      this.say(`${id.toUpperCase()} failed: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    const ms = Math.round(performance.now() - t0);
    const label = COMMANDS.find((c) => c.id === id)?.name ?? id.toUpperCase();
    const before = this.project;
    this.commit(next, label, { regenerated: ['direct', 'redirect', 'surprise', 'evolve'].includes(id) });
    const shots = next.scenes.reduce((n, s) => n + s.shots.length, 0);
    const warn = flashRisk(next.director.controls, next.director.reducedFlashing);
    const changedShots = id.startsWith('reroll') ? next.scenes.flatMap((sc) => sc.shots).filter((sh) => !before.scenes.some((sc) => sc.shots.includes(sh))).length : 0;
    const summary = id.startsWith('reroll') ? `${label}: ${changedShots} shot${changedShots === 1 ? '' : 's'} changed; everything else kept (seed ${next.controls?.seeds[id.slice(7) as 'fx'] ?? 0}). Undo puts it back.` : `${label}: ${next.scenes.length} scenes, ${shots} shots, ${next.titles.length} titles (${findPersonality(next.director.personality, this.custom).name}, seed ${next.director.seed}, ${ms} ms).${warn ? ' ' + warn : ''}`;
    this.say(summary);
    if (this.pictureCheck && id !== 'lock') {
      const old = new Set(before.scenes.flatMap((sc) => sc.shots));
      const changed = this.project.scenes.flatMap((sc) => sc.shots).filter((sh) => !old.has(sh)).map((sh) => sh.id);
      if (changed.length) void this.checkPicture(changed, summary);
    }
  }

  // ---------------------------------------------------------------- picture check

  /** Check new shots after a director command (OPTIONS > PICTURE CHECK). */
  pictureCheck = true;
  private check: { cancel: boolean; done: Promise<void> } | null = null;

  get checking(): boolean {
    return !!this.check;
  }

  /** Stop the picture check, if one is running, and wait until it has let go of the engine. */
  async stopCheck(): Promise<void> {
    const c = this.check;
    if (!c) return;
    c.cancel = true;
    await c.done;
  }

  /**
   * Take the engine for offline work (an export, a still): stop the picture check and the
   * preview and wait for any frame they are rendering. Give it back with releaseEngine().
   */
  async claimEngine(): Promise<void> {
    await this.stopCheck();
    await this.preview.hold();
  }

  releaseEngine(): void {
    this.preview.release();
    this.applyPreviewRaster();
    this.preview.refresh();
  }

  /**
   * Render the given shots from their onsets at preview resolution, look at two frames of
   * each, and retake the shots that come out black, blown out, featureless or the same as the
   * shot before (src/director/sanity.ts). Up to three rounds; locked and hand-edited shots are
   * reported, never changed. The retakes join the undo step of the command that made the
   * shots, and stop as soon as anything else changes the project or wants the engine.
   */
  async checkPicture(shotIds: string[], prefix = ''): Promise<{ checked: number; retaken: number; faults: { id: string; fault: PictureFault }[] } | null> {
    const driver = this.driver;
    if (!driver || !this.engine || !this.project.song) return null;
    // an export or still has the engine: leave it alone
    if (this.preview.held && !this.check) return null;
    await this.claimEngine();
    const token = { cancel: false, done: Promise.resolve() };
    let finish!: () => void;
    token.done = new Promise<void>((r) => (finish = r));
    this.check = token;
    const probe = document.createElement('canvas');
    probe.width = 64;
    probe.height = 36;
    const px = probe.getContext('2d', { willReadFrequently: true })!;
    const grab = (): PictureStats => {
      px.drawImage(driver.engine.canvas, 0, 0, probe.width, probe.height);
      return measurePicture(px.getImageData(0, 0, probe.width, probe.height).data, probe.width, probe.height);
    };
    const fps = this.project.output.fps;
    const counts: Partial<Record<PictureFault, number>> = {};
    let retaken = 0, checked = 0;
    let lastFaults: { id: string; fault: PictureFault }[] = [];
    let todo = new Set(shotIds);
    const stopped = (p: Project) => token.cancel || this.project !== p;
    try {
      // the check measures a 64 x 36 thumbnail: a small raster is plenty and several times
      // cheaper (the preview raster comes back in finally)
      const o = this.project.output;
      driver.setRaster(Math.min(CHECK_HEIGHT, o.previewHeight), ASPECTS[o.aspect]);
      driver.invalidate();
      for (let round = 0; round < 3 && todo.size; round++) {
        const project = this.project;
        const tl = this.timeline;
        const list = tl.shots.filter((s) => todo.has(s.shot.id));
        const seen = new Map<string, PictureStats[]>();
        let n = 0;
        for (const ts of list) {
          if (stopped(project)) return null;
          this.setBusy({ label: round ? `Checking the picture again (round ${round + 1})` : 'Checking the picture', fraction: n++ / list.length });
          const next = tl.shots[tl.shots.indexOf(ts) + 1];
          const times = probeTimes(ts.shot, fps, next?.onset);
          if (!times.length) continue;
          const want = new Set(times.map((t) => frameOf(t, fps)));
          const last = Math.max(...want);
          const stats: PictureStats[] = [];
          for (let k = frameOf(ts.onset, fps); k <= last; k++) {
            if (stopped(project)) return null;
            const f = evaluate(tl, timeOf(k, fps));
            await driver.prepare(f);
            await driver.render(f, k, 1 / fps, { exact: true });
            if (want.has(k)) stats.push(grab());
          }
          seen.set(ts.shot.id, stats);
          checked++;
          await new Promise((r) => setTimeout(r, 0));
        }
        // what is wrong with each shot: itself, or the cut into it shows nothing
        const faults: { id: string; fault: PictureFault }[] = [];
        for (let i = 0; i < tl.shots.length; i++) {
          const ts = tl.shots[i]!;
          const st = seen.get(ts.shot.id);
          if (!st?.length) continue;
          const own = judgeShot(st);
          if (own) { faults.push({ id: ts.shot.id, fault: own }); continue; }
          const prev = i > 0 ? seen.get(tl.shots[i - 1]!.shot.id) : undefined;
          if (prev?.length && thumbDistance(prev.at(-1)!.thumb, st[0]!.thumb) < SAME_DISTANCE) faults.push({ id: ts.shot.id, fault: 'same' });
        }
        lastFaults = faults;
        const fixable = faults.filter((f) => {
          const sh = tl.shots.find((s) => s.shot.id === f.id)?.shot;
          return sh && !sh.locked && !sh.edited;
        });
        if (!fixable.length || round === 2) break;
        for (const f of fixable) counts[f.fault] = (counts[f.fault] ?? 0) + 1;
        const next = runCommand('retake', project, this.analysis, { shots: fixable.map((f) => f.id) }, this.custom);
        retaken += fixable.length;
        // no undo step of its own: the retakes are part of what the command made
        this.commit(next, null);
        driver.invalidate();
        todo = new Set(fixable.map((f) => f.id));
      }
      const what = Object.entries(counts).map(([k, v]) => `${v} ${FAULT_WORDS[k as PictureFault]}`).join(', ');
      const left = lastFaults.length ? ` Still ${lastFaults.length === 1 ? 'one shot' : lastFaults.length + ' shots'} ${lastFaults.length === 1 ? 'is' : 'are'} ${[...new Set(lastFaults.map((f) => FAULT_WORDS[f.fault]))].join(' / ')} (locked, edited, or three takes did not fix it).` : '';
      this.say(`${prefix ? prefix + ' ' : ''}Picture check: ${checked} shots looked at${retaken ? `, ${retaken} retaken (${what})` : ', all fine'}.${left}`);
      return { checked, retaken, faults: lastFaults };
    } finally {
      this.setBusy(null);
      this.preview.release();
      this.applyPreviewRaster();
      this.check = null;
      finish();
      if (!token.cancel) this.preview.refresh();
    }
  }

  savePersonality(p: Personality): void {
    this.saved = [...this.saved.filter((x) => x.id !== p.id), p];
    localStorage.setItem(LS_PERSONALITIES, JSON.stringify(this.saved));
    // the project carries its custom personality so it opens elsewhere
    const others = this.project.personalities.filter((r) => (r as { id?: string }).id !== p.id);
    this.commit({ ...this.project, personalities: [...others, p] }, `save personality ${p.name}`);
  }

  // ---------------------------------------------------------------- song

  /** Load a song file: store it, decode it, analyse it, set up the project's timing. */
  async loadSong(file: File | { name: string; type: string; bytes: ArrayBuffer }): Promise<boolean> {
    const name = file.name;
    this.preview.stop();
    this.setBusy({ label: `Reading ${name}`, fraction: 0 });
    try {
      const bytes = file instanceof Blob ? await file.arrayBuffer() : file.bytes;
      if (bytes.byteLength > MAX_SONG_BYTES) throw new Error(`${name} is larger than 1 GB.`);
      const stored = await sampleFromBytes(bytes.slice(0), name, file.type);
      try {
        await this.songs.put(stored);
      } catch (e) {
        // the song still plays; it just cannot be restored after a reload
        this.say(`The song could not be kept in this browser's storage (${e instanceof Error ? e.message : String(e)}). It will play, but reopening the project will ask for the file.`);
      }
      this.setBusy({ label: `Decoding ${name}`, fraction: 0.05 });
      const decoded = await decodeSample(bytes, name, { maxBytes: MAX_SONG_BYTES, maxSeconds: MAX_SONG_SECONDS });
      const buffer = toAudioBuffer(decoded);
      this.audio = buffer;
      this.preview.setAudio(buffer);
      this.peaks = computePeaks(decoded.channels, decoded.sampleRate, this.peakRate);
      const p0 = this.project.song?.hash === stored.id ? this.project : { ...this.project, scenes: [], titles: this.project.titles.filter((t) => t.origin === 'user') };
      const song = { mediaId: 'song', name, hash: stored.id, duration: decoded.duration, sampleRate: decoded.sampleRate, channels: decoded.channels.length, bytes: bytes.byteLength };
      const named = p0.name === 'UNTITLED' ? name.replace(/\.[a-z0-9]+$/i, '').toUpperCase().slice(0, 40) : p0.name;
      const sameSong = this.project.song?.hash === stored.id;
      this.emit('song');
      const analysis = await this.analyseSong(decoded.channels, decoded.sampleRate, stored.id);
      this.analysis = analysis;
      let next: Project = { ...p0, song, name: named };
      // re-loading the same song keeps the user's tempo and structure edits
      if (!sameSong || !next.sections.length) next = applyAnalysis(next, analysis);
      this.commit(next, sameSong ? 'reload song' : 'load song');
      this.emit('analysis');
      const t = analysis.tempo;
      const tempoNote = t.confidence >= 0.3 ? `${t.bpm.toFixed(1)} BPM${t.steady ? '' : ' (tempo drifts: following the beats)'}` : 'no steady pulse (free time)';
      this.say(`${name}: ${fmtTime(decoded.duration)}, ${tempoNote}, ${next.sections.length} sections. Press DIRECT.${decoded.warnings.length ? ' ' + decoded.warnings.join(' ') : ''}`);
      return true;
    } catch (e) {
      this.say(`Could not load ${name}: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    } finally {
      this.setBusy(null);
    }
  }

  /** Analyse in a worker; cached by content hash and analysis version. */
  async analyseSong(channels: Float32Array[], sampleRate: number, hash: string, force = false): Promise<SongAnalysis> {
    const bpb = this.project.tempo.beatsPerBar || 4;
    const key = `analysis:${ANALYSIS_VERSION}:${bpb}:${hash}`;
    if (!force) {
      const cached = await this.kv.get<SongAnalysis>(key).catch(() => null);
      if (cached && cached.version === ANALYSIS_VERSION) return cached;
    }
    this.worker ??= new Worker(new URL('../workers/analysis.worker.ts', import.meta.url), { type: 'module' });
    const id = ++this.workerId;
    const w = this.worker;
    const analysis = await new Promise<SongAnalysis>((res, rej) => {
      const onMsg = (ev: MessageEvent<AnalysisMessage>) => {
        const m = ev.data;
        if (m.id !== id) return;
        if (m.type === 'progress') this.setBusy({ label: `Analysing: ${m.stage}`, fraction: 0.1 + m.fraction * 0.9 });
        else {
          w.removeEventListener('message', onMsg);
          if (m.type === 'done') res(m.analysis);
          else rej(new Error(m.message));
        }
      };
      w.addEventListener('message', onMsg);
      w.addEventListener('error', (e) => rej(new Error(e.message || 'The analysis worker failed.')), { once: true });
      // copies: the decoded channels stay here for the waveform and export
      const req: AnalysisRequest = { id, channels: channels.map((c) => c.slice()), sampleRate, beatsPerBar: bpb };
      w.postMessage(req, req.channels.map((c) => c.buffer as ArrayBuffer));
    });
    void this.kv.set(key, analysis).catch(() => {});
    return analysis;
  }

  /** Run the analysis again (after changing beats per bar), keeping or replacing the structure. */
  async reanalyse(replaceStructure: boolean): Promise<void> {
    if (!this.audio || !this.project.song) return;
    const ch = Array.from({ length: this.audio.numberOfChannels }, (_, i) => this.audio!.getChannelData(i));
    this.setBusy({ label: 'Analysing', fraction: 0 });
    try {
      this.analysis = await this.analyseSong(ch, this.audio.sampleRate, this.project.song.hash, true);
      const next = replaceStructure ? applyAnalysis(this.project, this.analysis) : this.project;
      this.commit(next, 're-analyse');
      this.emit('analysis');
      this.say(`Re-analysed: ${this.analysis.tempo.bpm.toFixed(1)} BPM, ${this.analysis.sections.length} sections.`);
    } finally {
      this.setBusy(null);
    }
  }

  /** Bring back a project's song from this browser's storage (after open or crash recovery). */
  async restoreSong(): Promise<boolean> {
    const s = this.project.song;
    if (!s) return false;
    const rec = await this.songs.get(s.hash).catch(() => null);
    if (!rec) return false;
    this.setBusy({ label: `Decoding ${s.name}`, fraction: 0.05 });
    try {
      const decoded = await decodeSample(rec.bytes, s.name, { maxBytes: MAX_SONG_BYTES, maxSeconds: MAX_SONG_SECONDS });
      this.audio = toAudioBuffer(decoded);
      this.preview.setAudio(this.audio);
      this.peaks = computePeaks(decoded.channels, decoded.sampleRate, this.peakRate);
      this.analysis = await this.analyseSong(decoded.channels, decoded.sampleRate, s.hash);
      this.rebuild();
      this.emit('song', 'analysis', 'project');
      return true;
    } finally {
      this.setBusy(null);
    }
  }

  // ---------------------------------------------------------------- projects

  /** Open a parsed project (from a file, the autosave or a bundle). */
  async openProject(p: Project, warnings: string[] = []): Promise<void> {
    this.preview.stop();
    this.project = p;
    this.history.clear();
    this.selection = { shots: new Set(), scenes: new Set(), region: null };
    this.loopOn = false;
    this.audio = null;
    this.peaks = null;
    this.analysis = null;
    this.preview.setAudio(null);
    this.applyPreviewRaster();
    this.rebuild();
    this.emit('project', 'song', 'analysis', 'selection');
    const missing = await this.library.checkMissing(p.media);
    const songOk = p.song ? await this.restoreSong().catch(() => false) : true;
    this.dirty = false;
    const notes = [...warnings];
    if (!songOk) notes.push(`The song (${p.song?.name}) is not in this browser: use SONG > RELINK SONG to point at the file.`);
    if (missing.length) notes.push(`${missing.length} media file${missing.length > 1 ? 's are' : ' is'} missing: MEDIA > RELINK MISSING.`);
    this.say(`Opened ${p.name}.${notes.length ? ' ' + notes.join(' ') : ''}`);
    this.emit('project', 'song', 'analysis');
    void this.addRecent();
  }

  newProject(): void {
    const p = newProject('UNTITLED', this.project.director.personality);
    p.output = { ...this.project.output };
    void this.openProject(p);
    this.say('New project. Load a song.');
  }

  async parseAndOpen(text: string): Promise<void> {
    const { project, warnings } = parseProject(text);
    await this.openProject(project, warnings);
  }

  private scheduleAutosave(): void {
    window.clearTimeout(this.autosaveTimer);
    this.autosaveTimer = window.setTimeout(() => void this.autosave(), 1500);
  }

  async autosave(): Promise<void> {
    try {
      await this.kv.set(AUTOSAVE_KEY, { text: serializeProject(this.project), at: Date.now() });
      await this.kv.set('project:' + this.project.id, serializeProject(this.project));
      await this.addRecent();
    } catch {
      /* storage full or unavailable: the status bar shows storage use */
    }
  }

  async loadAutosave(): Promise<{ text: string; at: number } | null> {
    return this.kv.get<{ text: string; at: number }>(AUTOSAVE_KEY);
  }

  async clearAutosave(): Promise<void> {
    await this.kv.delete(AUTOSAVE_KEY);
  }

  async recent(): Promise<RecentEntry[]> {
    return (await this.kv.get<RecentEntry[]>(RECENT_KEY)) ?? [];
  }

  private async addRecent(): Promise<void> {
    const p = this.project;
    if (!p.song && !p.scenes.length) return;
    const list = (await this.recent()).filter((r) => r.id !== p.id);
    list.unshift({ id: p.id, name: p.name, modified: p.modified, song: p.song?.name ?? null });
    await this.kv.set(RECENT_KEY, list.slice(0, 12));
  }

  async openRecent(id: string): Promise<boolean> {
    const text = await this.kv.get<string>('project:' + id);
    if (!text) return false;
    await this.parseAndOpen(text);
    return true;
  }

  rename(name: string): void {
    this.commit({ ...this.project, name: name.trim().slice(0, 60) || 'UNTITLED' }, 'rename');
  }

  dispose(): void {
    this.preview.dispose();
    this.engine?.dispose();
    this.library.release();
    this.worker?.terminate();
  }
}

export function computePeaks(channels: Float32Array[], sampleRate: number, rate: number): Float32Array {
  const len = channels[0]?.length ?? 0;
  const hop = sampleRate / rate;
  const n = Math.ceil(len / hop);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * hop), b = Math.min(len, Math.floor((i + 1) * hop));
    let m = 0;
    for (const c of channels) for (let j = a; j < b; j++) {
      const v = Math.abs(c[j]!);
      if (v > m) m = v;
    }
    out[i] = m;
  }
  return out;
}

export function fmtTime(t: number, frames?: number): string {
  if (!Number.isFinite(t)) t = 0;
  const neg = t < 0;
  t = Math.abs(t);
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  let out = `${neg ? '-' : ''}${m}:${String(s).padStart(2, '0')}`;
  if (frames) out += ':' + String(Math.floor((t % 1) * frames + 1e-6)).padStart(2, '0');
  return out;
}
