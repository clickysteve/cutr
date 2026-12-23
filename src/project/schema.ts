/**
 * The CUTR project format (version 3; see docs/PROJECT-FORMAT.md for the migration).
 *
 *   PROJECT
 *     SONG            the master audio (by content hash) and its editable timing
 *       TEMPO MAP     grid / detected beats / free time
 *       SECTIONS      user-editable structure (seeded from the analysis)
 *     MEDIA LIBRARY   imported footage, stills, patches, text (by content hash)
 *     DIRECTOR        personality, controls, seed, safety options
 *     SCENES          one per section
 *       SHOTS         a source, a look (BENDR parameters), a transition in, automation, events
 *     CONTROLS        non-destructive overrides: Frame Control, Colour Lab, palettes, Director
 *                     Rules, holds, reroll seeds (src/control/types.ts; version 2)
 *     PERFORMANCES    BENDR performances brought back from BENDR, laid over a span of the
 *                     arrangement without changing it (version 3, only when there are any)
 *
 * Media and the song are referenced by id and content hash, never embedded: the bytes live in
 * IndexedDB (and in .cutr.zip bundles). The song analysis is derived data, cached by song hash
 * and not stored here, except the parts the user can edit (tempo map, sections).
 */
import type { BendrPatch, EngineGlobals, ParamMap, TextPage } from '../bendr/types';
import type { TempoMapData } from '../timing/tempo';
import type { SectionKind } from '../analysis/model';
import type { ProjectControls } from '../control/types';

export const PROJECT_FORMAT = 'cutr';
/** the newest format this CUTR reads and writes */
export const PROJECT_VERSION = 3;
/** the format a project is written in when it needs nothing newer (older CUTRs open it) */
export const PROJECT_VERSION_BASE = 2;
/**
 * Bump when the director's choices change for the same inputs. Projects keep the generator
 * version that made them; regenerating with a newer one may give a different arrangement.
 */
export const GENERATOR_VERSION = 1;

export type ControlId =
  | 'cutRate' | 'intensity' | 'chaos' | 'sync' | 'continuity' | 'variation' | 'motion'
  | 'feedback' | 'decay' | 'digital' | 'colour' | 'restraint' | 'dynamics' | 'surprise';

export type Controls = Record<ControlId, number>;

export interface SongRef {
  mediaId: string;
  name: string;
  hash: string;
  duration: number;
  sampleRate: number;
  channels: number;
  bytes: number;
}

export interface Section {
  id: string;
  start: number;
  end: number;
  /** display label: kind name or neutral letter */
  label: string;
  kind: SectionKind;
  group: string;
  confidence: number;
  energy: number;
}

export type MediaKind = 'video' | 'image' | 'patch' | 'text' | 'audio';

export interface MediaItem {
  id: string;
  kind: MediaKind;
  name: string;
  hash: string;
  /** hash covers the whole file, or a sample of it (very large videos) */
  hashMode: 'full' | 'sampled';
  bytes: number;
  mime: string;
  duration?: number;
  width?: number;
  height?: number;
  animated?: boolean;
  /** selection and treatment */
  in: number;
  out: number | null;
  loop: boolean;
  speed: number;
  reverse: boolean;
  freeze: boolean;
  /** reserved: not used yet (crop by raising scale and moving x/y) */
  crop?: { x: number; y: number; w: number; h: number };
  /** framing, applied through BENDR's source transform: 1 = fit the frame */
  scale: number;
  /** offset as a fraction of the frame, plus is right */
  x: number;
  /** offset as a fraction of the frame, plus is up */
  y: number;
  /** degrees, plus is anticlockwise */
  rotation: number;
  /** how often the director picks it, 0..2 (1 normal) */
  weight: number;
  favourite: boolean;
  excluded: boolean;
  /** optional analysis of the footage (brightness, motion, cut points) */
  analysis?: { brightness: number; motion: number; cuts: number[] };
  /** text items: the words */
  text?: string;
  /** patch items: the BENDR patch */
  patch?: BendrPatch;
  /** the file was not found when the project was opened */
  missing?: boolean;
}

export interface DirectorSettings {
  personality: string;
  controls: Controls;
  seed: number;
  /** reduced flashing: limits flashes, strobes and inversions to 3 per second (on by default) */
  reducedFlashing: boolean;
  /** use imported media (if any) or only BENDR's generators */
  useMedia: boolean;
  /** counts MUTATE / REMIX / EVOLVE / SURPRISE presses so each gives a new, reproducible result */
  generation?: number;
}

/** What a channel shows during a shot. */
export type ShotSource =
  | { kind: 'pattern'; pattern: string }
  | { kind: 'synth'; shape: number; wave: number; col: number; gen: ParamMap }
  | { kind: 'media'; mediaId: string; in: number; speed: number; reverse: boolean; freeze: boolean; runout?: 'loop' | 'pingpong' | 'last' }
  | { kind: 'text'; text: Partial<TextPage> }
  | { kind: 'feed'; feed: string }
  | { kind: 'glsl'; code: string };

export type TransitionKind = 'cut' | 'mix' | 'wipe' | 'slide' | 'stretch' | 'key' | 'melt' | 'blend';

export interface Transition {
  kind: TransitionKind;
  /** seconds; 0 for a cut */
  duration: number;
  /** BENDR bus 1 mixer settings for the transition */
  mixMode: number;
  mixBlend: number;
  mixKey: number;
  wipeInv: boolean;
  meltMode: number;
  /** extra bus-1 parameters (wipeSoft, edgeAmt, ...) */
  params: ParamMap;
  /** fader curve: 0 linear, >0 ease-in, <0 ease-out */
  curve: number;
}

export type AutomationSource =
  | 'bass' | 'mid' | 'high' | 'rms' | 'loudness' | 'centroid' | 'flux' | 'density'
  | 'onset' | 'kick' | 'hat' | 'beat' | 'bar' | 'ramp' | 'lfo' | 'section';

export interface AutomationLane {
  id: string;
  /** 'ch.<param>' for the shot's channel, 'M.<param>' for master */
  target: string;
  source: AutomationSource;
  /** added to the look's value: value = base + amount * shaped(source) */
  amount: number;
  /** response time constant (seconds) for attack / release smoothing */
  attack: number;
  release: number;
  /** lfo and ramp: period in beats (lfo) */
  rate: number;
  /** exponent applied to the source (1 linear) */
  curve: number;
  enabled: boolean;
}

export type EventKind = 'flash' | 'bend' | 'stutter' | 'still' | 'strobe' | 'invert' | 'shake' | 'punch';

export interface ShotEvent {
  id: string;
  /** seconds from song start */
  time: number;
  duration: number;
  kind: EventKind;
  amount: number;
  /** for 'bend': sync | roll | rainbow | drop | melt | kill */
  bend?: string;
}

export interface Look {
  /** ingredient ids that made it (for display and for MUTATE) */
  ingredients: string[];
  /** channel parameters (sparse; everything else at BENDR defaults) */
  params: ParamMap;
  /** master/output parameters (sparse) */
  master: ParamMap;
  globals: EngineGlobals;
}

export interface Shot {
  id: string;
  start: number;
  end: number;
  /** re-roll counter: RETAKE increments it, which changes this shot's sub-seed only */
  take: number;
  locked: boolean;
  source: ShotSource;
  look: Look;
  /** how this shot arrives (from the previous one) */
  transition: Transition;
  automation: AutomationLane[];
  /** clock offset into the source's own time (pattern clocks, video in-points) */
  clock: number;
  /** a user-edited BENDR patch that replaces the generated look entirely */
  patch?: BendrPatch;
  /** the user changed this shot by hand (regeneration keeps it like a lock) */
  edited?: boolean;
}

/**
 * A title: typography drawn by BENDR's text source on its own channel and keyed over the
 * picture through BENDR's master transition (the bus 2 layer).
 */
export interface Title {
  id: string;
  start: number;
  end: number;
  text: Partial<TextPage>;
  /** channel parameters for the title layer (BENDR effects on the type) */
  params: ParamMap;
  /** master mixer: transition mode, blend and key used to lay the title over the picture */
  mixModeM: number;
  mixBlendM: number;
  mixKeyM: number;
  /** master fader level while fully on */
  level: number;
  /** fade in/out seconds */
  fade: number;
  locked: boolean;
  /** made from lyrics, the song name, a text item, or typed by the user */
  origin: 'lyric' | 'title' | 'media' | 'user';
}

export interface Scene {
  id: string;
  sectionId: string;
  start: number;
  end: number;
  take: number;
  locked: boolean;
  /** MORE / LESS: -1..1 bias on intensity, cut rate and events for this scene */
  adjust: number;
  /** the scene's look family; shots vary around it */
  look: Look;
  /** the master/output treatment for the whole scene */
  master: ParamMap;
  shots: Shot[];
  events: ShotEvent[];
}

export interface Marker {
  id: string;
  time: number;
  label: string;
}

export interface LyricLine {
  time: number | null;
  end: number | null;
  text: string;
}

export interface OutputSettings {
  aspect: '16:9' | '9:16' | '1:1' | '4:3';
  height: 720 | 1080 | 2160;
  fps: 24 | 25 | 30 | 50 | 60;
  /** 0..1 */
  quality: number;
  /** preview raster height */
  previewHeight: 180 | 270 | 360 | 540;
}

export interface Stem {
  mediaId: string;
  name: string;
  role: 'drums' | 'bass' | 'vocals' | 'other';
}

export interface Project {
  format: typeof PROJECT_FORMAT;
  version: number;
  generator: number;
  id: string;
  name: string;
  created: string;
  modified: string;
  song: SongRef | null;
  tempo: TempoMapData;
  sections: Section[];
  media: MediaItem[];
  director: DirectorSettings;
  scenes: Scene[];
  titles: Title[];
  markers: Marker[];
  lyrics: LyricLine[];
  stems: Stem[];
  output: OutputSettings;
  /** user-made personalities (built-ins are not stored) */
  personalities: unknown[];
  /** CUTR-only notes about imported BENDR patches, keyed by media id */
  notes: Record<string, string>;
  /** creative controls (version 2); absent in version 1, which means FREE framing and nothing else */
  controls?: ProjectControls;
  /** user colour personalities kept with the project */
  colourPersonalities?: unknown[];
  /** BENDR performances returned into the project (version 3); absent or empty: none */
  performances?: PerformanceOverlay[];
}

/**
 * A BENDR performance brought back into CUTR. It lies over a span of the arrangement: the shots
 * underneath stay exactly as they were, so switching it off (or removing it) gives back the
 * original. The patch is BENDR's own file, kept whole, so it can go back to BENDR unchanged.
 */
export interface PerformanceOverlay {
  id: string;
  name: string;
  /** project seconds the performance plays over */
  start: number;
  end: number;
  /** project time of the take's t = 0 (before `start` when the take carries pre-roll); default `start` */
  origin?: number;
  /**
   * replace  the take plays the span: every control, the grade, the frame guard, the sources
   * overlay  only `keys` come from the take, over CUTR's own evaluation, by `amount`
   */
  mode: 'replace' | 'overlay';
  /** take keys ("A:hue", "M:gradeSat", "#pal", "#fg", ...) an overlay applies */
  keys: string[];
  /** 0..1: how far an overlay moves numeric controls toward the take (1 for replace) */
  amount: number;
  /** false: bypassed (the original plays) */
  enabled: boolean;
  /** the BENDR patch as it came back: perfTake, perfSources, gradePalette, frameGuard, media... */
  patch: BendrPatch;
  from: {
    returnedAt: string;
    sentAt?: string;
    bendr?: string;
    /** the fingerprint of the span when it was sent (conflict detection) */
    base?: string;
  };
}

export const ASPECTS: Record<OutputSettings['aspect'], number> = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:3': 4 / 3 };

export function outputSize(o: Pick<OutputSettings, 'aspect' | 'height'>): { w: number; h: number } {
  const a = ASPECTS[o.aspect];
  // "720p" means the short side for portrait and square too
  const short = o.height;
  let w: number, h: number;
  if (a >= 1) { h = short; w = Math.round((short * a) / 2) * 2; }
  else { w = short; h = Math.round(short / a / 2) * 2; }
  return { w, h };
}
