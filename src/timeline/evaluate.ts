/**
 * The timeline evaluator: what BENDR should be doing at time t. A pure function of the
 * project, the analysis and t, so preview, scrubbing and the offline renderer agree, and so
 * it can be tested without a browser.
 *
 * Channel plan
 *   A, B, C   shots in rotation (shot k on SHOT_CHANNELS[k % 3]); bus 1 carries the current
 *             shot and the next, and its fader is the transition. The rotation of three gives
 *             the player one shot of look-ahead to load the next source before it is needed.
 *   D         the title layer (BENDR text source) on bus 2, laid over bus 1 by the master
 *             transition with a luma key.
 *
 * Automation and events are evaluated statelessly (decay envelopes are computed from the
 * onset and beat times directly), so any frame can be evaluated without the ones before it.
 * BENDR's own feedback and temporal effects do depend on history: the player resets a
 * channel at the shot's onset and pre-rolls from there when it seeks.
 */
import type { SongAnalysis } from '../analysis/model';
import { featureMean } from '../analysis/model';
import { clampParam, defaultOf, PARAM } from '../bendr/params';
import type { BendrPatch, Channel, EngineGlobals, ParamMap } from '../bendr/types';
import type { AutomationLane, MediaItem, Project, Scene, Shot, ShotEvent, ShotSource, Title } from '../project/schema';
import { Tempo } from '../timing/tempo';
import { clamp } from '../util/rng';
import { applyControls, rulesActive, type ViewBypass } from '../control/apply';
import type { Finish } from '../control/colour';
import { controlsOf } from '../control/defaults';
import { applyHolds } from '../control/hold';
import { applyPerformances } from './performance';
import { eventFactor } from '../control/rules';
import type { ColourTreatment, FrameSettings, Hold } from '../control/types';

export const SHOT_CHANNELS: Channel[] = ['A', 'B', 'C'];
export const TITLE_CHANNEL: Channel = 'D';

export interface TimelineShot {
  shot: Shot;
  scene: Scene;
  index: number;
  channel: Channel;
  /** when the shot's channel starts (start minus the transition into it) */
  onset: number;
  /** the project shot this plays (a held loop's repeats have ids of their own) */
  baseId: string;
  /** the hold this shot plays for, if any */
  hold?: Hold;
}

export interface Timeline {
  project: Project;
  analysis: SongAnalysis | null;
  tempo: Tempo;
  shots: TimelineShot[];
  events: ShotEvent[];
  titles: Title[];
  duration: number;
  /** onset times sorted, with strengths, for envelope lookups */
  onsets: { t: Float64Array; s: Float32Array; low: Float32Array; high: Float32Array };
  /** shots by id (the channel key) */
  byKey: Map<string, TimelineShot>;
  /** transient compare switches (FRAME / COLOUR / RULES bypass) */
  bypass?: ViewBypass;
}

export interface ChannelState {
  ch: Channel;
  /** shot id, or 'title:<id>' */
  key: string;
  source: ShotSource;
  params: ParamMap;
  /** seconds since the channel's onset (reset point) */
  local: number;
  /** pattern clock for BENDR's generators */
  clock: number;
  onset: number;
  still: boolean;
  /** media sources: where the video should be, and how fast it runs */
  video?: { time: number; rate: number };
}

export interface FrameState {
  time: number;
  shot: TimelineShot | null;
  live: ChannelState[];
  bus1: [Channel, Channel];
  bus2: [Channel, Channel];
  master: ParamMap;
  globals: EngineGlobals;
  bends: { held: Record<string, boolean>; ch: Channel } | null;
  audio: { bass: number; mid: number; high: number };
  tempo: { bpm: number; phase: number };
  title: Title | null;
  /** CUTR's finishing pass (Colour Lab grade), null when it would change nothing */
  finish: Finish | null;
  /** the composed Colour Lab treatment behind `finish`, and the hue cycle's offset (for BENDR GRADE) */
  grade?: { treatment: ColourTreatment | null; hue: number };
  /** the frame settings in force: for the picture, and for each shot channel (for BENDR FRAME GUARD) */
  frame?: { master: FrameSettings; ch: Partial<Record<Channel, FrameSettings>> };
  /** BENDR performances returned into the project that shaped this frame (ids) */
  performances?: string[];
}

export function buildTimeline(project: Project, analysis: SongAnalysis | null, bypass?: ViewBypass): Timeline {
  const tempo = new Tempo(project.tempo);
  const shots: TimelineShot[] = [];
  const flat = project.scenes.flatMap((scene) => scene.shots.map((shot) => ({ shot, scene })));
  for (const e of applyHolds(project, flat, controlsOf(project).holds)) {
    const index = shots.length;
    const shot = e.shot;
    shots.push({ shot, scene: e.scene, index, channel: SHOT_CHANNELS[index % SHOT_CHANNELS.length]!, onset: Math.max(0, shot.start - (index > 0 ? shot.transition.duration : 0)), baseId: e.baseId, hold: e.hold });
  }
  const events = project.scenes.flatMap((s) => s.events).sort((a, b) => a.time - b.time);
  const on = analysis?.onsets ?? [];
  const duration = project.song?.duration ?? analysis?.duration ?? (shots.length ? shots[shots.length - 1]!.shot.end : 0);
  return {
    project, analysis, tempo, shots, events,
    titles: project.titles.slice().sort((a, b) => a.start - b.start),
    duration,
    onsets: { t: Float64Array.from(on.map((o) => o.time)), s: Float32Array.from(on.map((o) => o.strength)), low: Float32Array.from(on.map((o) => o.low)), high: Float32Array.from(on.map((o) => o.high)) },
    byKey: new Map(shots.map((s) => [s.shot.id, s])),
    bypass,
  };
}

/** Index of the shot playing at t (binary search), or -1. */
export function shotIndexAt(tl: Timeline, t: number): number {
  const s = tl.shots;
  if (!s.length || t < s[0]!.shot.start) return s.length ? 0 : -1;
  let lo = 0, hi = s.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (s[m]!.shot.start <= t) lo = m;
    else hi = m - 1;
  }
  return lo;
}

function upperBound(a: Float64Array, t: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m]! <= t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** Decaying envelope of the onsets before t (stateless attack/release). */
function onsetEnvelope(tl: Timeline, t: number, attack: number, release: number, filter: 'all' | 'kick' | 'hat'): number {
  const { t: times, s, low, high } = tl.onsets;
  let i = upperBound(times, t) - 1;
  let best = 0;
  const horizon = release * 6 + attack;
  for (; i >= 0; i--) {
    const dt = t - times[i]!;
    if (dt > horizon) break;
    if (filter === 'kick' && low[i]! < 0.45) continue;
    if (filter === 'hat' && (high[i]! < 0.45 || low[i]! > 0.5)) continue;
    const a = attack > 0 ? Math.min(1, dt / attack) : 1;
    const v = s[i]! * a * Math.exp(-Math.max(0, dt - attack) / Math.max(0.005, release));
    if (v > best) best = v;
  }
  return best;
}

function gridEnvelope(tl: Timeline, t: number, step: number, release: number): number {
  if (tl.tempo.free) return 0;
  const b = tl.tempo.beatAt(t) / step;
  const k = Math.floor(b);
  const tb = tl.tempo.beatTime(k * step);
  const accent = step === 1 && ((k % tl.tempo.beatsPerBar) + tl.tempo.beatsPerBar) % tl.tempo.beatsPerBar === 0 ? 1 : step === 1 ? 0.7 : 1;
  return accent * Math.exp(-(t - tb) / Math.max(0.01, release));
}

/** The 0..1 value of an automation source at t (before the lane's curve and amount). */
export function sourceValue(tl: Timeline, lane: AutomationLane, t: number, shot: Shot): number {
  const a = tl.analysis;
  const win = Math.max(0.02, lane.attack + lane.release * 0.5);
  const feat = (name: 'bass' | 'mid' | 'high' | 'rms' | 'loudness' | 'centroid' | 'flux' | 'density') => (a ? clamp(featureMean(a.features, name, t - win, t + 1e-3)) : 0);
  switch (lane.source) {
    case 'bass': case 'mid': case 'high': case 'rms': case 'loudness': case 'centroid': case 'flux': case 'density':
      return feat(lane.source);
    case 'onset': return clamp(onsetEnvelope(tl, t, lane.attack, lane.release, 'all'));
    case 'kick': return clamp(onsetEnvelope(tl, t, lane.attack, lane.release, 'kick'));
    case 'hat': return clamp(onsetEnvelope(tl, t, lane.attack, lane.release, 'hat'));
    case 'beat': return gridEnvelope(tl, t, 1, lane.release);
    case 'bar': return gridEnvelope(tl, t, tl.tempo.beatsPerBar, lane.release * 2);
    case 'ramp': return clamp((t - shot.start) / Math.max(1e-3, shot.end - shot.start));
    case 'lfo': {
      const beats = tl.tempo.free ? t * 2 : tl.tempo.beatAt(t);
      return 0.5 + 0.5 * Math.sin((2 * Math.PI * beats) / Math.max(0.25, lane.rate));
    }
    case 'section': {
      const sec = tl.project.sections.find((s) => t >= s.start && t < s.end);
      return sec ? sec.energy : 0;
    }
  }
}

function baseParams(shot: Shot, project: Project): ParamMap {
  const out: ParamMap = {};
  const pch = patchChannel(shot.patch);
  Object.assign(out, pch ?? shot.look.params);
  if (shot.source.kind === 'synth') Object.assign(out, shot.source.gen);
  if (shot.source.kind === 'media') {
    const src = shot.source;
    const m = project.media.find((x) => x.id === src.mediaId);
    if (m) applyFraming(out, m);
  }
  return out;
}

/**
 * A media item's framing (size, position, rotation) through BENDR's own frame transform
 * (srcZoom, srcX, srcY, srcRot), added to whatever the look does with them, so a drift or a
 * zoom in the look still moves the footage as framed.
 */
export function applyFraming(out: ParamMap, m: Pick<MediaItem, 'scale' | 'x' | 'y' | 'rotation'>): void {
  const scale = m.scale > 0 ? m.scale : 1;
  // BENDR magnifies by 8^srcZoom and moves by 1.5 x srcX of the frame
  if (scale !== 1) out.srcZoom = clampParam('srcZoom', (out.srcZoom ?? 0) + Math.log(scale) / Math.log(8));
  if (m.x) out.srcX = clampParam('srcX', (out.srcX ?? 0) + m.x / 1.5);
  if (m.y) out.srcY = clampParam('srcY', (out.srcY ?? 0) + m.y / 1.5);
  if (m.rotation) out.srcRot = clampParam('srcRot', (out.srcRot ?? 0) + m.rotation / 180);
}

/** The channel parameters an applied BENDR patch carries for the shot (the edited channel). */
export function patchChannel(patch: BendrPatch | undefined): ParamMap | null {
  if (!patch?.chan) return null;
  const ch = (typeof patch.cutrChannel === 'string' ? patch.cutrChannel : 'A') as Channel;
  return patch.chan[ch] ?? null;
}

/** Shot parameters at t: look (or applied patch) + source generator settings + automation. */
export function shotParams(tl: Timeline, ts: TimelineShot, t: number): ParamMap {
  const shot = ts.shot;
  const params = baseParams(shot, tl.project);
  for (const lane of shot.automation) {
    if (!lane.enabled || !lane.target.startsWith('ch.')) continue;
    const id = lane.target.slice(3);
    if (!PARAM[id] || PARAM[id]!.master) continue;
    const v = Math.pow(clamp(sourceValue(tl, lane, t, shot)), lane.curve || 1);
    params[id] = clampParam(id, (params[id] ?? defaultOf(id)) + lane.amount * v);
  }
  return params;
}

function masterAutomation(tl: Timeline, ts: TimelineShot, t: number, master: ParamMap): void {
  for (const lane of ts.shot.automation) {
    if (!lane.enabled || !lane.target.startsWith('M.')) continue;
    const id = lane.target.slice(2);
    if (!PARAM[id]?.master) continue;
    const v = Math.pow(clamp(sourceValue(tl, lane, t, ts.shot)), lane.curve || 1);
    master[id] = clampParam(id, (master[id] ?? defaultOf(id)) + lane.amount * v);
  }
}

function shapeCurve(p: number, curve: number): number {
  p = clamp(p);
  if (curve > 0) return Math.pow(p, 1 + curve * 2);
  if (curve < 0) return 1 - Math.pow(1 - p, 1 - curve * 2);
  return p;
}

function videoTime(tl: Timeline, src: Extract<ShotSource, { kind: 'media' }>, local: number): { time: number; rate: number } {
  const m = tl.project.media.find((x) => x.id === src.mediaId);
  if (!m || m.kind !== 'video') return { time: 0, rate: 0 };
  if (src.freeze) return { time: src.in, rate: 0 };
  const lo = m.in;
  const hi = Math.max(lo + 0.05, (m.out ?? m.duration ?? lo + 1) - 0.04);
  const span = hi - lo;
  const speed = Math.abs(src.speed || 1);
  // loop inside the item's in/out, so a shot longer than its footage never runs off the end
  let pos = src.in - lo + local * speed;
  let rate = src.reverse ? 0 : speed;
  if (src.runout === 'last' && pos >= span) {
    pos = span;
    rate = 0;
  } else if (src.runout === 'pingpong') {
    const q = ((pos % (2 * span)) + 2 * span) % (2 * span);
    if (q > span) rate = 0; // backwards: stepped by seeking, as BENDR cannot play video in reverse
    pos = q > span ? 2 * span - q : q;
  } else pos = ((pos % span) + span) % span;
  const time = src.reverse ? hi - pos : lo + pos;
  return { time, rate };
}

function channelState(tl: Timeline, ts: TimelineShot, t: number): ChannelState {
  const local = Math.max(0, t - ts.onset);
  const st: ChannelState = {
    ch: ts.channel,
    key: ts.shot.id,
    source: ts.shot.source,
    params: shotParams(tl, ts, t),
    local,
    clock: ts.shot.clock + local,
    onset: ts.onset,
    still: false,
  };
  if (ts.shot.source.kind === 'media') st.video = videoTime(tl, ts.shot.source, local);
  return st;
}

export function evaluate(tl: Timeline, t: number): FrameState {
  const proj = tl.project;
  const master: ParamMap = {};
  const globals: EngineGlobals = { mixMode: 0, mixBlend: 0, mixKey: 0, wipeInv: false, meltMode: 0, mixModeM: 0, mixBlendM: 0, mixKeyM: 0, wipeInvM: false, meltModeM: 0 };
  const live: ChannelState[] = [];
  const i = shotIndexAt(tl, t);
  const cur = i >= 0 ? tl.shots[i]! : null;
  const next = i >= 0 ? tl.shots[i + 1] ?? null : null;
  let bus1: [Channel, Channel] = ['A', 'B'];
  let abMix = 0;
  if (cur) {
    Object.assign(master, cur.scene.master, cur.shot.look.master);
    if (cur.shot.patch?.master) Object.assign(master, cur.shot.patch.master as ParamMap);
    Object.assign(globals, cur.shot.look.globals);
    live.push(channelState(tl, cur, t));
    masterAutomation(tl, cur, t, master);
    bus1 = [cur.channel, next ? next.channel : SHOT_CHANNELS[(cur.index + 1) % SHOT_CHANNELS.length]!];
    if (next && t >= next.onset && next.shot.transition.duration > 0) {
      const tr = next.shot.transition;
      abMix = shapeCurve((t - next.onset) / tr.duration, tr.curve);
      live.push(channelState(tl, next, t));
      Object.assign(globals, { mixMode: tr.mixMode, mixBlend: tr.mixBlend, mixKey: tr.mixKey, wipeInv: tr.wipeInv, meltMode: tr.meltMode });
      Object.assign(master, tr.params);
    }
  }
  master.abMix = abMix;
  master.cdMix = 0;
  // events on the shot that is showing (the incoming one once it is past halfway)
  const showing = abMix > 0.5 && live[1] ? live[1] : live[0];
  let bends: FrameState['bends'] = null;
  const ctl = controlsOf(proj);
  const ruleEvents = rulesActive(ctl, tl.bypass);
  if (showing) {
    for (const e of activeEvents(tl, t)) if (!ruleEvents || eventFactor(ctl.rules, e.kind) > 0) applyEvent(e, t, showing, proj.director.reducedFlashing, (held) => (bends = { held, ch: showing.ch }));
  }
  // title layer
  const title = tl.titles.find((x) => t >= x.start && t < x.end) ?? null;
  let busMix = 0;
  if (title) {
    const fade = Math.max(0.001, title.fade);
    busMix = title.level * clamp(Math.min((t - title.start) / fade, (title.end - t) / fade));
    globals.mixModeM = title.mixModeM;
    globals.mixBlendM = title.mixBlendM;
    globals.mixKeyM = title.mixKeyM;
    live.push({ ch: TITLE_CHANNEL, key: 'title:' + title.id, source: { kind: 'text', text: title.text }, params: { ...title.params }, local: t - title.start, clock: t - title.start, onset: title.start, still: false });
  }
  master.busMix = busMix;
  const a = tl.analysis;
  const audio = a
    ? { bass: clamp(featureMean(a.features, 'bass', t - 0.05, t + 0.01)), mid: clamp(featureMean(a.features, 'mid', t - 0.05, t + 0.01)), high: clamp(featureMean(a.features, 'high', t - 0.05, t + 0.01)) }
    : { bass: 0, mid: 0, high: 0 };
  const f: FrameState = {
    time: t,
    shot: cur,
    live,
    bus1,
    bus2: [TITLE_CHANNEL, 'A'],
    master,
    globals,
    bends,
    audio,
    tempo: { bpm: tl.tempo.bpmAt(t), phase: tl.tempo.free ? 0 : tl.tempo.beatPhase(t) },
    title,
    finish: null,
  };
  f.finish = applyControls(tl, f, tl.byKey, abMix);
  if (!tl.bypass?.performances) applyPerformances(tl, f);
  return f;
}

function activeEvents(tl: Timeline, t: number): ShotEvent[] {
  const out: ShotEvent[] = [];
  for (const e of tl.events) {
    if (e.time > t) break;
    if (t < e.time + e.duration) out.push(e);
  }
  return out;
}

function applyEvent(e: ShotEvent, t: number, ch: ChannelState, reduced: boolean, setBends: (held: Record<string, boolean>) => void): void {
  const p = ch.params;
  const prog = clamp((t - e.time) / Math.max(1e-3, e.duration));
  const decay = 1 - prog;
  const add = (id: string, v: number) => (p[id] = clampParam(id, (p[id] ?? defaultOf(id)) + v));
  switch (e.kind) {
    case 'flash':
      // a lift towards white that decays: softer under reduced flashing
      add('brightness', e.amount * (reduced ? 0.25 : 0.55) * decay * decay);
      break;
    case 'invert':
      if (reduced) add('contrast', -0.3 * e.amount * decay);
      else p.negative = 1;
      break;
    case 'strobe':
      if (!reduced) p.strobe = clamp(e.amount);
      break;
    case 'stutter':
      p.stutter = Math.max(p.stutter ?? 0, clamp(0.4 + 0.5 * e.amount));
      break;
    case 'still':
      ch.still = true;
      break;
    case 'shake':
      p.shake = Math.max(p.shake ?? 0, clamp(0.3 + 0.5 * e.amount));
      break;
    case 'punch':
      add('srcZoom', 0.25 * e.amount * decay * decay);
      break;
    case 'bend':
      if (e.bend) setBends({ [e.bend]: true });
      break;
  }
}

/** Frame index for a time at an fps (the frame whose start is at or before t). */
export const frameOf = (t: number, fps: number) => Math.floor(t * fps + 1e-6);
export const timeOf = (frame: number, fps: number) => frame / fps;
