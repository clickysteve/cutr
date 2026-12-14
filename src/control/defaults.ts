/** Default, legacy and parsed creative-control settings (see src/control/types.ts). */
import type { Project } from '../project/schema';
import { defaultFrame, FEATURE_BY_ID } from './frame';
import { anythingGoes, parseRules } from './rules';
import { CORRECT_BY_ID, DAMAGE_BY_ID } from './colour';
import { newLane } from './choreo';
import type { ColourLane, ColourTreatment, DirectorIngredient, EdgeFill, FrameMode, FrameOverride, FrameSettings, Hold, Palette, PaletteApply, ProjectControls } from './types';

export function newControls(mode: FrameMode = 'protected'): ProjectControls {
  return {
    frame: defaultFrame(mode),
    frameScenes: {},
    frameShots: {},
    frameBypass: false,
    colour: { master: null, scenes: {}, shots: {}, regions: [], blend: 0.5, bypass: false, lane: null },
    palettes: [],
    rules: anythingGoes(),
    rulesExisting: false,
    rulesGenerate: true,
    holds: [],
    seeds: { colour: 0, fx: 0, cut: 0, source: 0, breed: 0 },
    fridgeRefs: [],
    ingredients: [],
  };
}

/** What a version-1 project means: FREE framing and nothing else, so it looks exactly as it did. */
export function legacyControls(): ProjectControls {
  return newControls('free');
}

/** The rules the director generates with (ANYTHING GOES when generation is set to ignore them). */
export function generationRules(p: Project) {
  const c = controlsOf(p);
  return c.rulesGenerate === false ? anythingGoes() : c.rules;
}

/** The project's controls (projects that predate them evaluate as FREE). */
export function controlsOf(p: Project): ProjectControls {
  return p.controls ?? LEGACY;
}
const LEGACY = legacyControls();

const MODES: FrameMode[] = ['free', 'protected', 'strict'];
const FILLS: EdgeFill[] = ['black', 'overscan', 'mirror', 'wrap', 'clamp'];
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function parseOverride(raw: unknown): FrameOverride {
  const o = obj(raw);
  const out: FrameOverride = {};
  if (MODES.includes(o.mode as FrameMode)) out.mode = o.mode as FrameMode;
  if (FILLS.includes(o.edgeFill as EdgeFill)) out.edgeFill = o.edgeFill as EdgeFill;
  const a = obj(o.allow);
  const allow: FrameOverride['allow'] = {};
  for (const k of Object.keys(a)) if (FEATURE_BY_ID[k] && typeof a[k] === 'boolean') allow[k as keyof typeof allow] = a[k] as boolean;
  if (Object.keys(allow).length) out.allow = allow;
  return out;
}

function parseFrame(raw: unknown, fallback: FrameSettings): FrameSettings {
  const o = parseOverride(raw);
  return { mode: o.mode ?? fallback.mode, allow: o.allow ?? {}, edgeFill: o.edgeFill ?? fallback.edgeFill };
}

const isHex = (h: unknown): h is string => typeof h === 'string' && /^#[0-9a-f]{6}$/i.test(h);

export function parsePaletteApply(raw: unknown): PaletteApply | null {
  const o = obj(raw);
  const colours = Array.isArray(o.colours) ? o.colours.filter(isHex).slice(0, 32) : [];
  if (!colours.length) return null;
  const methods = ['guide', 'map', 'restrict', 'dither', 'tint'];
  const dithers = ['bayer2', 'bayer4', 'bayer8', 'noise'];
  return {
    colours,
    paletteId: typeof o.paletteId === 'string' ? o.paletteId : undefined,
    method: (methods.includes(o.method as string) ? o.method : 'guide') as PaletteApply['method'],
    strength: Math.max(0, Math.min(1, num(o.strength, 1))),
    dither: (dithers.includes(o.dither as string) ? o.dither : 'bayer4') as PaletteApply['dither'],
    smooth: Math.max(0, Math.min(1, num(o.smooth, 1))),
  };
}

export function parseTreatment(raw: unknown): ColourTreatment | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = obj(raw);
  const t: ColourTreatment = { correct: {}, damage: {}, amount: Math.max(0, Math.min(1, num(o.amount, 1))), palette: parsePaletteApply(o.palette) };
  const c = obj(o.correct), d = obj(o.damage);
  for (const k of Object.keys(c)) {
    const def = CORRECT_BY_ID[k as keyof typeof CORRECT_BY_ID];
    if (def && typeof c[k] === 'number') t.correct[def.id] = Math.max(def.min, Math.min(def.max, c[k] as number));
  }
  for (const k of Object.keys(d)) if (DAMAGE_BY_ID[k as keyof typeof DAMAGE_BY_ID] && typeof d[k] === 'number') t.damage[k as keyof typeof t.damage] = Math.max(0, Math.min(1, d[k] as number));
  if (typeof o.swap === 'number') t.swap = Math.max(0, Math.min(5, Math.round(o.swap)));
  if (typeof o.isolate === 'number') t.isolate = Math.max(0, Math.min(2, Math.round(o.isolate)));
  if (typeof o.spot === 'number') t.spot = ((o.spot % 1) + 1) % 1;
  if (typeof o.personality === 'string') t.personality = o.personality;
  return t;
}

function parseRecord<T>(raw: unknown, f: (v: unknown) => T | null): Record<string, T> {
  const out: Record<string, T> = {};
  const o = obj(raw);
  for (const k of Object.keys(o)) {
    const v = f(o[k]);
    if (v) out[k] = v;
  }
  return out;
}

function parseLane(raw: unknown): ColourLane | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = obj(raw);
  const base = newLane();
  const keys = (Array.isArray(o.keys) ? o.keys : []).map((k) => {
    const x = obj(k);
    return {
      id: typeof x.id === 'string' ? x.id : 'k' + Math.random().toString(36).slice(2, 8),
      time: Math.max(0, num(x.time, 0)),
      preset: typeof x.preset === 'string' ? x.preset : undefined,
      treatment: parseTreatment(x.treatment) ?? undefined,
      curve: x.curve === 'step' ? ('step' as const) : ('smooth' as const),
    };
  }).sort((a, b) => a.time - b.time);
  return {
    ...base,
    enabled: o.enabled !== false,
    template: typeof o.template === 'string' ? o.template : null,
    keys,
    strength: Math.max(0, Math.min(1, num(o.strength, 1))),
    speed: Math.max(0, Math.min(1, num(o.speed, 0.5))),
    smoothing: Math.max(0, Math.min(60, num(o.smoothing, 1))),
    sync: (['free', 'beat', 'bar', 'section'].includes(o.sync as string) ? o.sync : 'bar') as ColourLane['sync'],
    hueCycle: Math.max(-1, Math.min(1, num(o.hueCycle, 0))),
    reactive: (['none', 'bass', 'mid', 'high', 'rms', 'onset', 'kick', 'drums', 'vocals'].includes(o.reactive as string) ? o.reactive : 'none') as ColourLane['reactive'],
    reactiveAmount: Math.max(0, Math.min(1, num(o.reactiveAmount, 0.5))),
  };
}

export function parsePalette(raw: unknown): Palette | null {
  const o = obj(raw);
  const colours = Array.isArray(o.colours) ? o.colours.filter(isHex).slice(0, 32) : [];
  if (!colours.length) return null;
  return {
    id: typeof o.id === 'string' ? o.id : 'pal' + Math.random().toString(36).slice(2, 8),
    name: typeof o.name === 'string' ? o.name.slice(0, 40) : 'PALETTE',
    colours,
    locked: Array.isArray(o.locked) ? colours.map((_, i) => !!(o.locked as unknown[])[i]) : undefined,
    from: typeof o.from === 'string' ? o.from : undefined,
  };
}

function parseHold(raw: unknown): Hold | null {
  const o = obj(raw);
  if (typeof o.shotId !== 'string') return null;
  const start = num(o.start, NaN), end = num(o.end, NaN);
  if (!(end > start)) return null;
  return {
    id: typeof o.id === 'string' ? o.id : 'h' + Math.random().toString(36).slice(2, 8),
    shotId: o.shotId,
    start, end,
    behaviour: (['continue', 'loop', 'evolve', 'fixed'].includes(o.behaviour as string) ? o.behaviour : 'continue') as Hold['behaviour'],
    runout: (['loop', 'pingpong', 'last', 'other'].includes(o.runout as string) ? o.runout : 'loop') as Hold['runout'],
    protect: o.protect !== false,
    label: typeof o.label === 'string' ? o.label : undefined,
  };
}

/** Sanitise stored controls (unknown or broken values fall back to defaults, never throw). */
export function parseControls(raw: unknown, fallbackMode: FrameMode): ProjectControls {
  const base = newControls(fallbackMode);
  if (!raw || typeof raw !== 'object') return base;
  const o = obj(raw);
  const col = obj(o.colour);
  const seeds = obj(o.seeds);
  return {
    frame: parseFrame(o.frame, base.frame),
    frameScenes: parseRecord(o.frameScenes, (v) => parseOverride(v)),
    frameShots: parseRecord(o.frameShots, (v) => parseOverride(v)),
    frameBypass: o.frameBypass === true,
    colour: {
      master: parseTreatment(col.master),
      scenes: parseRecord(col.scenes, parseTreatment),
      shots: parseRecord(col.shots, parseTreatment),
      regions: (Array.isArray(col.regions) ? col.regions : []).flatMap((r) => {
        const x = obj(r);
        const t = parseTreatment(x.treatment);
        const start = num(x.start, NaN), end = num(x.end, NaN);
        return t && end > start ? [{ id: typeof x.id === 'string' ? x.id : 'r' + start, start, end, treatment: t }] : [];
      }),
      blend: Math.max(0, Math.min(8, num(col.blend, 0.5))),
      bypass: col.bypass === true,
      lane: parseLane(col.lane),
    },
    palettes: (Array.isArray(o.palettes) ? o.palettes : []).map(parsePalette).filter((x): x is Palette => !!x),
    rules: o.rules ? parseRules(o.rules) : base.rules,
    rulesExisting: o.rulesExisting === true,
    rulesGenerate: o.rulesGenerate !== false,
    holds: (Array.isArray(o.holds) ? o.holds : []).map(parseHold).filter((x): x is Hold => !!x),
    seeds: { colour: num(seeds.colour, 0), fx: num(seeds.fx, 0), cut: num(seeds.cut, 0), source: num(seeds.source, 0), breed: num(seeds.breed, 0) },
    fridgeRefs: Array.isArray(o.fridgeRefs) ? o.fridgeRefs.filter((x): x is string => typeof x === 'string') : [],
    ingredients: Array.isArray(o.ingredients)
      ? o.ingredients.flatMap((x) => {
          const r = obj(x);
          const look = obj(r.look);
          return typeof r.id === 'string' && Array.isArray(look.ingredients) && look.params && typeof look.params === 'object'
            ? [{ id: r.id, name: typeof r.name === 'string' ? r.name : 'INGREDIENT', look: look as unknown as DirectorIngredient['look'], weight: num(r.weight, 1) }]
            : [];
        })
      : [],
  };
}
