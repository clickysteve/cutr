/**
 * CUTR's side of BENDR's interchange format. BENDR owns the format (vendor/bendr/
 * bendr-interchange.mjs, the same file BENDR builds itself from); this module only says how CUTR's
 * own ideas map onto it:
 *
 *   COLOUR LAB      a composed treatment  <->  BENDR GRADE (30 master controls + a palette)
 *   FRAME CONTROL   frame settings        <->  BENDR FRAME GUARD
 *   SOURCES         a shot's source       <->  a BENDR source spec (media by content hash)
 *   MIXER           CUTR's engine globals <->  BENDR take switches
 *
 * The colour mapping is exact: BI.gradeUniforms on the mapped controls gives the same uniforms as
 * CUTR's toFinish (test/interchange.test.ts proves it for every correction and damage).
 */
import BI from '../../vendor/bendr/bendr-interchange.mjs';
import type { GuardSettings, MediaRef, SourceSpec } from '../../vendor/bendr/bendr-interchange.mjs';
import { corr, dmg, scaled, type Finish } from '../control/colour';
import type { ColourTreatment, DitherKind, FrameSettings, PaletteMethod } from '../control/types';
import type { MediaItem, Project, ShotSource } from '../project/schema';
import type { EngineGlobals, ParamMap } from './types';

export { BI };
export type { GuardSettings, MediaRef, SourceSpec };

const METHOD: Record<PaletteMethod, number> = { guide: 1, map: 2, restrict: 3, dither: 4, tint: 5 };
const METHOD_OF: PaletteMethod[] = ['guide', 'guide', 'map', 'restrict', 'dither', 'tint'];
const DITHER: Record<DitherKind, number> = { bayer2: 0, bayer4: 1, bayer8: 2, noise: 3 };
const DITHER_OF: DitherKind[] = ['bayer2', 'bayer4', 'bayer8', 'noise'];

/** Wrap a hue in turns into -0.5..0.5 (the GRADE hue control's range). */
export const wrapHue = (h: number) => h - Math.round(h);

/** Every GRADE control (neutral where the treatment does nothing). */
export interface GradeState {
  master: ParamMap;
  palette: string[];
}

export function neutralGrade(): GradeState {
  return { master: { ...BI.GRADE_NEUTRAL }, palette: [] };
}

/**
 * A composed Colour Lab treatment as BENDR GRADE controls. Its amount is folded in (gradeMix 1)
 * and a hue cycle's offset at this moment is added to the hue, so the controls describe exactly
 * this frame's grade.
 */
export function treatmentToGrade(t: ColourTreatment | null | undefined, hueOffset = 0): GradeState {
  const g = neutralGrade();
  if (!t) {
    if (hueOffset) g.master.gradeHue = wrapHue(hueOffset);
    return g;
  }
  const s = scaled(t);
  const m = g.master;
  m.gradeMix = 1;
  m.gradeExposure = corr(s, 'exposure');
  m.gradeBlack = corr(s, 'black');
  m.gradeWhite = corr(s, 'white');
  m.gradeContrast = corr(s, 'contrast');
  m.gradeBright = corr(s, 'brightness');
  m.gradeGamma = corr(s, 'gamma');
  m.gradeSat = corr(s, 'saturation');
  m.gradeVib = corr(s, 'vibrance');
  m.gradeHue = wrapHue(corr(s, 'hue') + hueOffset);
  m.gradeR = corr(s, 'rGain');
  m.gradeG = corr(s, 'gGain');
  m.gradeB = corr(s, 'bGain');
  m.gradeWarmth = corr(s, 'warmth');
  m.gradeTint = corr(s, 'tint');
  m.gradeSwapOrder = s.swap ?? 0;
  m.gradeSwap = s.swap ? dmg(s, 'channelSwap') : 0;
  m.gradeIsoCh = s.isolate ?? 0;
  m.gradeIso = dmg(s, 'channelIsolate');
  m.gradeFalse = dmg(s, 'falseColour');
  m.gradeThresh = dmg(s, 'threshold');
  m.gradeSpot = s.spot ?? 0;
  m.gradeGradMap = dmg(s, 'gradientMap');
  m.gradeRestrict = dmg(s, 'paletteRestrict');
  m.gradeDither = dmg(s, 'dither');
  const pl = s.palette && s.palette.colours.length && s.palette.strength > 0 ? s.palette : null;
  if (pl) {
    m.gradePal = Math.min(1, pl.strength);
    m.gradePalMethod = METHOD[pl.method];
    m.gradePalSmooth = pl.smooth;
    m.gradeDitherKind = DITHER[pl.dither];
    g.palette = pl.colours.slice(0, 32).map((c) => c.toLowerCase());
  }
  // a swap order with nothing swapped is neutral either way; keep the default for tidiness
  if (!m.gradeSwap) m.gradeSwapOrder = BI.GRADE_NEUTRAL.gradeSwapOrder ?? 1;
  return g;
}

/** BENDR GRADE controls back to a Colour Lab treatment (for a treatment returned from BENDR). */
export function gradeToTreatment(master: ParamMap, palette: string[]): ColourTreatment | null {
  const N = BI.GRADE_NEUTRAL;
  const v = (id: string) => (typeof master[id] === 'number' ? master[id]! : N[id] ?? 0);
  const mix = Math.max(0, Math.min(1, v('gradeMix')));
  if (mix <= 0) return null;
  const t: ColourTreatment = { correct: {}, damage: {}, amount: mix };
  const c = (id: keyof ColourTreatment['correct'], g: string) => { if (Math.abs(v(g) - N[g]!) > 1e-9) t.correct[id] = v(g); };
  const d = (id: keyof ColourTreatment['damage'], g: string) => { if (v(g) > 1e-9) t.damage[id] = v(g); };
  c('exposure', 'gradeExposure'); c('black', 'gradeBlack'); c('white', 'gradeWhite'); c('contrast', 'gradeContrast');
  c('brightness', 'gradeBright'); c('gamma', 'gradeGamma'); c('saturation', 'gradeSat'); c('vibrance', 'gradeVib');
  c('hue', 'gradeHue'); c('rGain', 'gradeR'); c('gGain', 'gradeG'); c('bGain', 'gradeB'); c('warmth', 'gradeWarmth'); c('tint', 'gradeTint');
  d('channelSwap', 'gradeSwap'); d('channelIsolate', 'gradeIso'); d('falseColour', 'gradeFalse'); d('threshold', 'gradeThresh');
  d('gradientMap', 'gradeGradMap'); d('paletteRestrict', 'gradeRestrict'); d('dither', 'gradeDither');
  if (t.damage.channelSwap) t.swap = Math.round(v('gradeSwapOrder'));
  if (t.damage.channelIsolate) t.isolate = Math.round(v('gradeIsoCh'));
  if (Math.abs(v('gradeSpot')) > 1e-9) t.spot = v('gradeSpot');
  const cycle = v('gradeCycle');
  if (Math.abs(cycle) > 1e-9) t.damage.hueCycle = Math.abs(cycle);
  if (palette.length && v('gradePal') > 0) {
    t.palette = {
      colours: palette.slice(0, 32),
      strength: v('gradePal'),
      method: METHOD_OF[Math.max(1, Math.min(5, Math.round(v('gradePalMethod'))))]!,
      smooth: v('gradePalSmooth'),
      dither: DITHER_OF[Math.max(0, Math.min(3, Math.round(v('gradeDitherKind'))))]!,
    };
  }
  return t;
}

/** The finishing-pass uniforms for GRADE controls (BENDR's own function; same shape as Finish). */
export function gradeFinish(master: ParamMap, palette: string[]): Finish | null {
  return BI.gradeUniforms((id) => master[id], palette, 0) as Finish | null;
}

/** CUTR frame settings as a BENDR frame guard (the same features, the same names). */
export function frameToGuard(fs: FrameSettings | null | undefined): GuardSettings {
  if (!fs) return BI.guardDefault('free');
  return BI.guardNormalize({ mode: fs.mode, allow: fs.allow, edgeFill: fs.edgeFill });
}

export function guardToFrame(g: GuardSettings): FrameSettings {
  const edge = (['overscan', 'mirror', 'wrap', 'clamp', 'black'] as const).find((e) => e === g.edge) ?? 'black';
  return { mode: g.mode, allow: { ...g.allow } as FrameSettings['allow'], edgeFill: edge };
}

/** A project media item as a BENDR media reference (by content hash). */
export function mediaRef(m: Pick<MediaItem, 'hash' | 'name' | 'mime' | 'bytes' | 'kind'> & { animated?: boolean }): MediaRef {
  const kind = m.kind === 'video' || m.kind === 'image' ? m.kind : (m.mime.startsWith('audio/') ? 'audio' : 'other');
  const r: MediaRef = { id: m.hash, name: m.name, hash: m.hash, mime: m.mime, bytes: m.bytes, kind };
  if (m.animated) r.animated = true;
  return r;
}

/**
 * A shot's source as a BENDR source spec. `clock` is the generated source's clock when it
 * arrives; `local` how far into the shot the source is when it arrives (for footage).
 */
export function sourceSpec(project: Project, src: ShotSource, clock: number, local = 0): SourceSpec {
  switch (src.kind) {
    case 'pattern': return { kind: 'pattern', pattern: src.pattern, clock };
    case 'synth': return { kind: 'synth', gen: { shape: src.shape, wave: src.wave, col: src.col }, clock };
    case 'text': return { kind: 'text', text: { ...src.text }, clock };
    case 'feed': return { kind: 'feed', feed: src.feed, clock };
    case 'glsl': return { kind: 'glsl', code: src.code, clock };
    case 'media': {
      const m = project.media.find((x) => x.id === src.mediaId);
      if (!m) return { kind: 'none' };
      if (m.kind === 'image') return { kind: 'file', media: m.hash, still: true, in: 0, speed: 0, ...(m.animated ? { animated: true } : {}) };
      const speed = src.freeze ? 0 : Math.abs(src.speed || 1);
      return { kind: 'file', media: m.hash, in: Math.max(0, src.in + local * (src.reverse ? -speed : speed)), speed: src.reverse ? 0 : speed };
    }
  }
}

/** A BENDR source spec back to a CUTR shot source (media found by content hash), or null. */
export function specToSource(project: Project, spec: SourceSpec): ShotSource | null {
  switch (spec.kind) {
    case 'pattern': return { kind: 'pattern', pattern: String(spec.pattern ?? 'bars') };
    case 'synth': {
      const g = (spec.gen ?? {}) as { shape?: number; wave?: number; col?: number };
      return { kind: 'synth', shape: g.shape ?? 0, wave: g.wave ?? 0, col: g.col ?? 1, gen: {} };
    }
    case 'text': return { kind: 'text', text: { ...(spec.text as object) } };
    case 'feed': return { kind: 'feed', feed: String(spec.feed ?? 'PGM') };
    case 'glsl': return { kind: 'glsl', code: String(spec.code ?? '') };
    case 'file': {
      const m = project.media.find((x) => x.hash === spec.media || x.id === spec.media);
      if (!m) return null;
      const speed = typeof spec.speed === 'number' ? spec.speed : 1;
      return { kind: 'media', mediaId: m.id, in: typeof spec.in === 'number' ? spec.in : 0, speed: speed || 1, reverse: false, freeze: speed === 0 && m.kind === 'video' };
    }
    default: return null;
  }
}

/** BENDR take switch names (BI.SWITCHES) that are CUTR engine globals. */
const GLOBAL_SWITCHES: Record<string, keyof EngineGlobals> = {
  mix: 'mixMode', mix2: 'mixMode2', mixM: 'mixModeM', mixB: 'mixBlend', mixB2: 'mixBlend2', mixBM: 'mixBlendM',
  mixK: 'mixKey', mixK2: 'mixKey2', mixKM: 'mixKeyM', inv: 'wipeInv', inv2: 'wipeInv2', invM: 'wipeInvM',
  meltMd: 'meltMode', meltMd2: 'meltMode2', meltMdM: 'meltModeM', wrap: 'fbWrap', mir: 'fbMirror', blend: 'fbBlend',
  nl: 'fbNL', fbinv: 'fbInvert', flip: 'fbFlip', model: 'outModel', osd: 'osdMode', il: 'ilMode', ff: 'flowField',
  fe: 'flowEdge', kc: 'keyChroma', edge: 'edgeMode',
};
const BOOL_GLOBALS = new Set<keyof EngineGlobals>(['wipeInv', 'wipeInv2', 'wipeInvM', 'fbInvert', 'keyChroma']);

/** Put a take switch's value on CUTR's globals; false if it is not one CUTR drives. */
export function switchToGlobal(g: EngineGlobals, name: string, v: number | string): boolean {
  const k = GLOBAL_SWITCHES[name];
  if (!k) return false;
  (g as Record<string, unknown>)[k] = BOOL_GLOBALS.has(k) ? !!v : Number(v) | 0;
  return true;
}
