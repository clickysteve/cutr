/**
 * COLOUR CHOREOGRAPHY: the COLOUR lane. Keyframed treatments (smooth or stepped), continuous hue
 * movement and audio-reactive saturation, all evaluated statelessly from the time, so any frame
 * is the same however it is reached (scrubbing, preview, offline render).
 *
 * Flashing: every change is spread over at least SMOOTH_MIN seconds, audio reaction is a
 * smoothed envelope limited to half a stop, and with reduced flashing on, the smoothing never
 * drops below a quarter of a second.
 */
import type { SongAnalysis } from '../analysis/model';
import { featureMean } from '../analysis/model';
import type { Section } from '../project/schema';
import type { Tempo } from '../timing/tempo';
import { clamp, newId } from '../util/rng';
import { blendTreatments, cloneTreatment, compose, neutralTreatment, personalityTreatment, UTILITY_LOOKS, type ColourPersonality } from './colour';
import type { ColourKey, ColourLane, ColourTreatment } from './types';

export const SMOOTH_MIN = 0.08;

export function newLane(): ColourLane {
  return { enabled: true, template: null, keys: [], strength: 1, speed: 0.5, smoothing: 1, sync: 'bar', hueCycle: 0, reactive: 'none', reactiveAmount: 0.5 };
}

export interface LaneContext {
  tempo: Tempo;
  analysis: SongAnalysis | null;
  sections: Section[];
  duration: number;
  reducedFlashing: boolean;
  custom?: ColourPersonality[];
}

function keyTreatment(k: ColourKey, custom?: ColourPersonality[]): ColourTreatment {
  if (k.treatment) return k.treatment;
  return (k.preset && personalityTreatment(k.preset, custom)) || neutralTreatment();
}

/** The lane's treatment at t (amount = lane strength), and the hue offset it adds. */
export function evaluateLane(lane: ColourLane, t: number, cx: LaneContext): { treatment: ColourTreatment | null; hue: number; satMul: number; expAdd: number } {
  const out = { treatment: null as ColourTreatment | null, hue: 0, satMul: 1, expAdd: 0 };
  if (!lane.enabled || lane.strength <= 0) return out;
  const keys = lane.keys;
  const smooth = Math.max(lane.smoothing, cx.reducedFlashing ? 0.25 : SMOOTH_MIN);
  if (keys.length) {
    let i = -1;
    for (let k = 0; k < keys.length; k++) if (keys[k]!.time <= t) i = k;
    if (i < 0) {
      out.treatment = keyTreatment(keys[0]!, cx.custom);
    } else {
      const cur = keys[i]!;
      const prev = keys[i - 1];
      const tc = keyTreatment(cur, cx.custom);
      if (prev && cur.curve === 'smooth') {
        const k = clamp((t - cur.time) / smooth);
        const e = k * k * (3 - 2 * k);
        out.treatment = blendTreatments(keyTreatment(prev, cx.custom), tc, e);
      } else if (prev && cur.curve === 'step') {
        // a step still takes the minimum smoothing, so nothing flashes
        const k = clamp((t - cur.time) / (cx.reducedFlashing ? 0.25 : SMOOTH_MIN));
        out.treatment = blendTreatments(keyTreatment(prev, cx.custom), tc, k);
      } else out.treatment = cloneTreatment(tc);
    }
    out.treatment = { ...out.treatment, amount: clamp(lane.strength) };
  }
  if (lane.hueCycle) {
    const bars = cx.tempo.free ? t / 2 : cx.tempo.barAt(t);
    out.hue = (bars * lane.hueCycle * lane.strength) % 1;
  }
  if (lane.reactive !== 'none' && cx.analysis) {
    const feat = lane.reactive === 'drums' || lane.reactive === 'kick' || lane.reactive === 'onset' ? 'flux' : lane.reactive === 'vocals' ? 'mid' : lane.reactive;
    const win = Math.max(smooth, 0.1);
    const v = clamp(featureMean(cx.analysis.features, feat as 'bass', t - win, t + 1e-3));
    const amt = lane.reactiveAmount * lane.strength;
    out.satMul = 1 + amt * (v - 0.35) * 1.6;
    out.expAdd = Math.max(-0.5, Math.min(0.5, amt * (v - 0.35) * 0.8));
  }
  return out;
}

/** Apply the lane's continuous parts to a composed treatment. */
export function withLane(base: ColourTreatment, lane: ReturnType<typeof evaluateLane>): ColourTreatment {
  const parts: ColourTreatment[] = [base];
  if (lane.treatment) parts.push(lane.treatment);
  const extra: ColourTreatment = { correct: {}, damage: {}, amount: 1, palette: null };
  if (lane.satMul !== 1) extra.correct.saturation = Math.max(0, lane.satMul);
  if (lane.expAdd) extra.correct.exposure = lane.expAdd;
  if (lane.hue) extra.correct.hue = lane.hue;
  parts.push(extra);
  return compose(parts);
}

export interface Template {
  id: string;
  name: string;
  tip: string;
  make(cx: LaneContext, opts: { strength: number; speed: number; smoothing: number }): Partial<ColourLane>;
}

const key = (time: number, preset: string, curve: 'smooth' | 'step' = 'smooth'): ColourKey => ({ id: newId('k'), time: Math.round(time * 1000) / 1000, preset, curve });
const tkey = (time: number, treatment: ColourTreatment, curve: 'smooth' | 'step' = 'smooth'): ColourKey => ({ id: newId('k'), time: Math.round(time * 1000) / 1000, treatment, curve });

const HOT = new Set(['chorus', 'drop', 'build']);

/**
 * A slow change across the song, as evenly spaced keys stepping from one treatment to the other.
 * Each key blends from the one before it over the lane's smoothing, which applyTemplate sets to
 * the shortest gap between keys, so the change is continuous and complete by 95% of the song.
 */
function ramp(cx: LaneContext, from: ColourTreatment, to: ColourTreatment): Partial<ColourLane> {
  const span = cx.duration * 0.95;
  const n = Math.max(2, Math.ceil(span / 12) - 1);
  const g = span / (n + 1);
  const keys = Array.from({ length: n + 1 }, (_, i) => tkey(i * g, i === 0 ? cloneTreatment(from) : i === n ? cloneTreatment(to) : blendTreatments(from, to, i / n)));
  return { keys, fitSmoothing: true } as Partial<ColourLane>;
}
const VIVID_SET = ['technicolor', 'acid-bath', 'ultraviolet', 'bubblegum', 'toxic', 'petrol', 'infrared', 'phosphor'];

export const TEMPLATES: Template[] = [
  {
    id: 'bloom', name: 'BLOOM', tip: 'Colour opens up across the song: grey at the start, full colour by the end.',
    make: (cx) => ramp(cx, UTILITY_LOOKS.desat!, UTILITY_LOOKS.vivid!),
  },
  {
    id: 'chorus-colour', name: 'CHORUS COLOUR', tip: 'Muted verses, vivid choruses and drops.',
    make: (cx) => ({ keys: cx.sections.map((s) => tkey(s.start, HOT.has(s.kind) ? UTILITY_LOOKS.vivid! : UTILITY_LOOKS.muted!)) }),
  },
  {
    id: 'drain', name: 'DRAIN', tip: 'Colour drains away over the song until it is monochrome.',
    make: (cx) => ramp(cx, UTILITY_LOOKS.neutral!, UTILITY_LOOKS.mono!),
  },
  {
    id: 'spectrum', name: 'SPECTRUM', tip: 'The hue travels round the wheel with the bars, rich colour throughout.',
    make: (_cx, o) => ({ keys: [tkey(0, UTILITY_LOOKS.vivid!)], hueCycle: 0.02 + o.speed * 0.1 }),
  },
  {
    id: 'section-palettes', name: 'SECTION PALETTES', tip: 'Each kind of section gets its own colour personality, recalled whenever that section returns.',
    make: (cx) => {
      const byGroup = new Map<string, string>();
      let n = 0;
      const keys = cx.sections.map((s) => {
        if (!byGroup.has(s.group)) byGroup.set(s.group, VIVID_SET[n++ % VIVID_SET.length]!);
        return key(s.start, byGroup.get(s.group)!);
      });
      return { keys };
    },
  },
  {
    id: 'bass-colour', name: 'BASS COLOUR', tip: 'The bass swells the saturation and lifts the light, smoothed so it never flashes.',
    make: () => ({ keys: [], reactive: 'bass', reactiveAmount: 0.8 }),
  },
  {
    id: 'chromatic-drift', name: 'CHROMATIC DRIFT', tip: 'A slow hue drift with a little colour separation.',
    make: (_cx, o) => ({ keys: [tkey(0, { correct: { saturation: 1.2 }, damage: { rgbSplit: 0.15 }, amount: 1, palette: null })], hueCycle: 0.01 + o.speed * 0.03 }),
  },
];
export const TEMPLATE_BY_ID: Record<string, Template> = Object.fromEntries(TEMPLATES.map((x) => [x.id, x]));

/** A lane built from a template, keeping the lane's strength/speed/smoothing/sync. */
export function applyTemplate(lane: ColourLane, id: string, cx: LaneContext): ColourLane {
  const tp = TEMPLATE_BY_ID[id];
  if (!tp) return lane;
  const made = tp.make(cx, { strength: lane.strength, speed: lane.speed, smoothing: lane.smoothing }) as Partial<ColourLane> & { fitSmoothing?: boolean };
  const { fitSmoothing, ...rest } = made;
  const keys = dedupeKeys((rest.keys ?? []).map((k) => ({ ...k, time: snapKey(k.time, lane, cx) })));
  // a template that does not choose its own smoothing starts near the default rather than
  // keeping a ramp's long one
  let smoothing = rest.smoothing ?? Math.min(lane.smoothing, newLane().smoothing * 4);
  if (fitSmoothing && keys.length > 1) smoothing = Math.min(...keys.slice(1).map((k, i) => k.time - keys[i]!.time));
  return { ...lane, hueCycle: 0, reactive: 'none', ...rest, smoothing, keys, template: id };
}

export function snapKey(t: number, lane: ColourLane, cx: LaneContext): number {
  if (lane.sync === 'free' || cx.tempo.free) return t;
  if (lane.sync === 'section') {
    let best = t, bd = Infinity;
    for (const s of cx.sections) if (Math.abs(s.start - t) < bd) { bd = Math.abs(s.start - t); best = s.start; }
    return best;
  }
  // the grid's nearest bar can fall before the song starts or after it ends
  return Math.max(0, Math.min(cx.duration, cx.tempo.snap(t, lane.sync === 'bar' ? cx.tempo.beatsPerBar : 1)));
}

export function dedupeKeys(keys: ColourKey[]): ColourKey[] {
  const out: ColourKey[] = [];
  for (const k of keys.slice().sort((a, b) => a.time - b.time)) {
    if (out.length && Math.abs(out[out.length - 1]!.time - k.time) < 1e-3) out[out.length - 1] = k;
    else out.push(k);
  }
  return out;
}
