/**
 * Director personalities: data, not code. Each one is a set of habits (preferred looks,
 * sources, transitions, events, colour and pacing) plus default control positions. Users can
 * copy, edit, save, load and share them as JSON; the director reads nothing else.
 *
 * Index lists refer to BENDR's own option lists:
 *   shapes  SCAN RADIAL SPIRAL PLASMA LISSAJOUS RINGS STARBURST GRID TUNNEL CELLS INTERFERE POLYGON
 *   waves   SINE TRIANGLE SAW SQUARE PULSE S&H
 *   cols    MONO RGB-PHASE HSV-SWEEP DUOTONE BANDS
 *   mix     0 DISSOLVE 1 WIPE-H 2 WIPE-V 3 DIAGONAL 4 BOX 5 CIRCLE 6 SPLIT-H 7 SPLIT-V 8 BLINDS-V
 *           9 BLINDS-H 10 CLOCK 11 DIAG-BARS 12 BLOCKS 13-16 SLIDE 17-20 STRETCH
 */
import type { ControlId, Controls, EventKind, TransitionKind } from '../project/schema';
import { NEUTRAL_CONTROLS, sanitiseControls } from './controls';

export type SourceKind = 'media' | 'synth' | 'pattern' | 'text' | 'feed';

export interface Personality {
  id: string;
  name: string;
  blurb: string;
  builtIn?: boolean;
  controls: Controls;
  /** ingredient id -> preference weight (ingredients not listed get `otherWeight`) */
  ingredients: Record<string, number>;
  otherWeight: number;
  /** most ingredients layered in one look */
  maxIngredients: number;
  treatments: Record<string, number>;
  sources: Record<SourceKind, number>;
  patterns: Record<string, number>;
  shapes: number[];
  waves: number[];
  cols: number[];
  transitions: Partial<Record<TransitionKind, number>>;
  /** mixer modes used for wipes/slides/stretches (indexes above) */
  wipeModes: number[];
  /** transition length range in beats */
  transitionBeats: [number, number];
  /** events per bar at full strength */
  events: Partial<Record<EventKind, number>>;
  bends: string[];
  /** scene hue centre and spread (0..1) */
  hue: [number, number];
  /** preferred shot lengths in beats (the director scales these by CUT RATE) */
  shotBeats: number[];
  /** chance a section gets a typography overlay (when there is text to show) */
  textChance: number;
  /** ingredients the director must never pick (DIRECTOR RULES) */
  banned?: string[];
  /** which music features drive automation, by weight */
  react: Partial<Record<'bass' | 'mid' | 'high' | 'onset' | 'kick' | 'hat' | 'beat' | 'bar' | 'lfo' | 'ramp' | 'loudness' | 'centroid', number>>;
}

const c = (o: Partial<Controls>): Controls => ({ ...NEUTRAL_CONTROLS, ...o });

export const BUILT_IN: Personality[] = [
  {
    id: 'public-access',
    name: 'PUBLIC ACCESS',
    blurb: 'Late-night cable access. Wipes and box transitions, worn tape, bad reception, captions, test patterns between segments. Earnest, wobbly, warm.',
    controls: c({ cutRate: 0.4, intensity: 0.45, chaos: 0.3, sync: 0.65, continuity: 0.55, variation: 0.4, motion: 0.35, feedback: 0.25, decay: 0.4, digital: 0.1, colour: 0.65, restraint: 0.5, dynamics: 0.55, surprise: 0.3 }),
    ingredients: { vhs: 3, broadcast: 2.5, sync: 1.5, wash: 1.5, mirror: 1, glow: 1, trails: 0.8, kaleido: 0.6, rgb: 0.6, solar: 0.4, contour: 0.4 },
    otherWeight: 0.05,
    maxIngredients: 3,
    treatments: { crt: 3, monitor: 1.5 },
    sources: { media: 3, synth: 1, pattern: 1.2, text: 0.6, feed: 0.2 },
    patterns: { testcard: 3, bars: 3, oscbars: 1, ramp: 0.5, grid: 0.5, static: 0.5 },
    shapes: [1, 1, 1, 2, 2, 1, 1, 0.5, 1, 0.3, 0.5, 1],
    waves: [2, 1, 0.5, 1, 0.5, 0.2],
    cols: [0.3, 2, 2, 1, 1.5],
    transitions: { cut: 2, wipe: 3, mix: 1.5, slide: 1, key: 0.4 },
    wipeModes: [1, 2, 3, 4, 5, 10, 13, 14],
    transitionBeats: [1, 4],
    events: { bend: 0.15, still: 0.05, flash: 0.05 },
    bends: ['roll', 'sync', 'rainbow'],
    hue: [0.58, 0.35],
    shotBeats: [8, 16, 4, 32],
    textChance: 0.55,
    react: { bass: 0.6, beat: 0.6, loudness: 0.8, lfo: 0.6, hat: 0.3 },
  },
  {
    id: 'video-nasty',
    name: 'VIDEO NASTY',
    blurb: 'Third-generation horror rental. Crushed blacks, red casts, negatives on the hits, tracking that gives out when the music does.',
    controls: c({ cutRate: 0.5, intensity: 0.65, chaos: 0.55, sync: 0.6, continuity: 0.45, variation: 0.5, motion: 0.4, feedback: 0.35, decay: 0.55, digital: 0.1, colour: 0.3, restraint: 0.45, dynamics: 0.7, surprise: 0.4 }),
    ingredients: { vhs: 3, mono: 2, negative: 1.4, solar: 1.2, sync: 1.5, trails: 1.2, silhouette: 1, stutter: 1, smear: 0.6, steps: 0.6 },
    otherWeight: 0.05,
    maxIngredients: 3,
    treatments: { crt: 1.5, film: 2 },
    sources: { media: 3, synth: 0.8, pattern: 0.4, text: 0.3, feed: 0.4 },
    patterns: { static: 2, radial: 1, ramp: 0.5 },
    shapes: [0.5, 1.5, 2, 1, 0.5, 2, 1, 0.2, 2, 1, 1, 0.5],
    waves: [1, 1, 2, 1, 1, 1],
    cols: [3, 0.5, 0.5, 2, 0.5],
    transitions: { cut: 4, mix: 1, melt: 1, blend: 0.8 },
    wipeModes: [0],
    transitionBeats: [0.5, 2],
    events: { invert: 0.25, stutter: 0.25, bend: 0.2, flash: 0.15, shake: 0.15 },
    bends: ['drop', 'roll', 'kill'],
    hue: [0.0, 0.06],
    shotBeats: [4, 8, 2, 16],
    textChance: 0.2,
    react: { kick: 1, bass: 0.8, onset: 0.7, loudness: 0.8 },
  },
  {
    id: 'test-card',
    name: 'TEST CARD',
    blurb: 'Broadcast engineering. Bars, tones, grids and oscillator patterns cut exactly on the grid, with clean faults and measured restraint.',
    controls: c({ cutRate: 0.55, intensity: 0.35, chaos: 0.15, sync: 0.9, continuity: 0.5, variation: 0.35, motion: 0.2, feedback: 0.1, decay: 0.25, digital: 0.45, colour: 0.75, restraint: 0.7, dynamics: 0.5, surprise: 0.2 }),
    ingredients: { steps: 1.5, contour: 1.5, broadcast: 1.5, mirror: 1.2, rgb: 1, crush: 0.8, scan: 1, moire: 0.8, sync: 0.6 },
    otherWeight: 0.02,
    maxIngredients: 2,
    treatments: { crt: 1.5, monitor: 2, clean: 1 },
    sources: { media: 0.6, synth: 2, pattern: 4, text: 0.5, feed: 0 },
    patterns: { testcard: 3, bars: 3, oscbars: 2, grid: 2, ramp: 1.5, hramp: 1, vramp: 1, radial: 1, checker: 1.5, osc: 1.5, lissa: 1 },
    shapes: [3, 1, 0.3, 0.3, 2, 1, 0.5, 3, 0.3, 1, 1, 1],
    waves: [1, 1, 1, 3, 2, 0.5],
    cols: [1, 2, 1, 1, 3],
    transitions: { cut: 6, wipe: 1 },
    wipeModes: [1, 2, 6, 7],
    transitionBeats: [0.5, 1],
    events: { still: 0.1, bend: 0.05 },
    bends: ['sync', 'roll'],
    hue: [0.5, 0.5],
    shotBeats: [4, 8, 2, 16],
    textChance: 0.35,
    react: { beat: 1, bar: 0.6, high: 0.5, lfo: 0.4 },
  },
  {
    id: 'feedback-loop',
    name: 'FEEDBACK LOOP',
    blurb: 'Camera pointed at its own monitor. Tunnels, trails and recursion that bloom on the downbeat and breathe with the bass. Long dissolves.',
    controls: c({ cutRate: 0.25, intensity: 0.65, chaos: 0.3, sync: 0.55, continuity: 0.7, variation: 0.45, motion: 0.7, feedback: 0.95, decay: 0.75, digital: 0.25, colour: 0.7, restraint: 0.4, dynamics: 0.65, surprise: 0.3 }),
    ingredients: { tunnel: 4, trails: 2.5, kaleido: 1.5, smear: 1.5, timewarp: 1, wash: 1.5, drift: 1.5, glow: 1, edges: 0.6, mline: 0.6 },
    otherWeight: 0.03,
    maxIngredients: 3,
    treatments: { crt: 2, clean: 1, monitor: 1 },
    sources: { media: 2, synth: 2.5, pattern: 0.5, text: 0.3, feed: 1.2 },
    patterns: { radial: 2, lissa: 2, plasma: 2, osc: 1 },
    shapes: [0.5, 2, 3, 2, 2, 3, 2, 0.3, 3, 1, 1.5, 2],
    waves: [3, 2, 1, 0.5, 0.5, 0.2],
    cols: [0.5, 2, 3, 1.5, 1],
    transitions: { mix: 4, cut: 1.5, melt: 1.5, blend: 1 },
    wipeModes: [0, 5],
    transitionBeats: [2, 8],
    events: { bend: 0.1, punch: 0.3 },
    bends: ['melt', 'rainbow'],
    hue: [0.75, 0.4],
    shotBeats: [16, 32, 8],
    textChance: 0.15,
    react: { bass: 1, bar: 0.8, loudness: 0.8, lfo: 0.8, kick: 0.6 },
  },
  {
    id: 'machine-music',
    name: 'MACHINE MUSIC',
    blurb: 'Clinical, quantised, digital. Scanned grids and cells, block artefacts and sorted pixels, hard cuts on sixteenths that lock to every hit.',
    controls: c({ cutRate: 0.7, intensity: 0.55, chaos: 0.25, sync: 0.95, continuity: 0.35, variation: 0.55, motion: 0.3, feedback: 0.15, decay: 0.15, digital: 0.9, colour: 0.35, restraint: 0.55, dynamics: 0.6, surprise: 0.25 }),
    ingredients: { blocks: 2.5, sort: 2, crush: 2, steps: 1.5, rgb: 1.2, mono: 1.5, scan: 1.2, moire: 1.2, stutter: 1, edges: 1, dots: 0.8 },
    otherWeight: 0.03,
    maxIngredients: 2,
    treatments: { lcd: 2, clean: 2, monitor: 0.5 },
    sources: { media: 1.5, synth: 3, pattern: 1.5, text: 0.4, feed: 0.2 },
    patterns: { grid: 2, checker: 2, oscbars: 1, hramp: 1, vramp: 1, static: 0.5 },
    shapes: [3, 0.5, 0.3, 0.3, 1, 1, 0.5, 3, 0.5, 3, 2.5, 2],
    waves: [0.3, 0.5, 1, 3, 3, 2],
    cols: [3, 1, 0.5, 2, 2],
    transitions: { cut: 8, wipe: 0.5 },
    wipeModes: [6, 7, 12, 8, 9],
    transitionBeats: [0.25, 0.5],
    events: { stutter: 0.3, still: 0.15, strobe: 0.1, flash: 0.1 },
    bends: ['kill', 'drop'],
    hue: [0.5, 0.15],
    shotBeats: [2, 4, 1, 8],
    textChance: 0.25,
    react: { kick: 1, hat: 0.8, onset: 0.8, beat: 0.6, high: 0.5 },
  },
  {
    id: 'dead-channel',
    name: 'DEAD CHANNEL',
    blurb: 'Between stations. Snow, rolling sync, negative flashes, the picture barely holding. Pictures surface from the noise and sink back.',
    controls: c({ cutRate: 0.65, intensity: 0.6, chaos: 0.75, sync: 0.4, continuity: 0.3, variation: 0.6, motion: 0.35, feedback: 0.3, decay: 0.4, digital: 0.2, colour: 0.15, restraint: 0.35, dynamics: 0.6, surprise: 0.5 }),
    ingredients: { broadcast: 3, sync: 3, mono: 2.5, negative: 1.2, vhs: 1.5, steps: 0.6, stutter: 0.8, dots: 0.5 },
    otherWeight: 0.05,
    maxIngredients: 3,
    treatments: { crt: 3 },
    sources: { media: 2.5, synth: 0.6, pattern: 2, text: 0.2, feed: 0.4 },
    patterns: { static: 5, bars: 0.5, testcard: 0.5 },
    shapes: [1, 0.5, 0.5, 1, 0.3, 0.5, 0.3, 0.5, 0.5, 1, 2, 0.3],
    waves: [0.5, 0.5, 1, 1, 1, 3],
    cols: [4, 0.3, 0.2, 0.5, 0.5],
    transitions: { cut: 5, blend: 1, key: 0.6 },
    wipeModes: [0],
    transitionBeats: [0.25, 1],
    events: { bend: 0.4, invert: 0.2, stutter: 0.2, shake: 0.2 },
    bends: ['roll', 'sync', 'kill', 'drop'],
    hue: [0.55, 0.1],
    shotBeats: [2, 4, 1, 8, 3],
    textChance: 0.1,
    react: { high: 1, onset: 0.8, loudness: 0.6, hat: 0.6 },
  },
  {
    id: 'rave-tape',
    name: 'RAVE TAPE',
    blurb: 'Bootleg rave VHS. Kaleidoscopes, plasma and colour wash, strobing on the drops, everything saturated and moving.',
    controls: c({ cutRate: 0.75, intensity: 0.75, chaos: 0.45, sync: 0.85, continuity: 0.45, variation: 0.5, motion: 0.75, feedback: 0.55, decay: 0.45, digital: 0.35, colour: 0.95, restraint: 0.3, dynamics: 0.8, surprise: 0.35 }),
    ingredients: { kaleido: 3, wash: 3, tunnel: 2, rgb: 2, mirror: 1.5, vhs: 1, drift: 1.5, solar: 1, trails: 1 },
    otherWeight: 0.05,
    maxIngredients: 3,
    treatments: { crt: 2, clean: 0.6 },
    sources: { media: 2.5, synth: 3, pattern: 0.6, text: 0.4, feed: 0.6 },
    patterns: { plasma: 3, radial: 2, lissa: 1.5, oscbars: 1 },
    shapes: [0.5, 2, 3, 3, 2, 3, 3, 0.5, 2, 0.5, 2, 2],
    waves: [2, 2, 1, 1, 1, 0.3],
    cols: [0.1, 3, 3, 1, 2],
    transitions: { cut: 4, mix: 1, wipe: 1, stretch: 1 },
    wipeModes: [5, 4, 17, 18, 19, 20, 10],
    transitionBeats: [0.5, 2],
    events: { strobe: 0.25, flash: 0.25, punch: 0.4, bend: 0.1 },
    bends: ['rainbow', 'melt'],
    hue: [0.85, 0.5],
    shotBeats: [2, 4, 8, 1],
    textChance: 0.3,
    react: { kick: 1, bass: 0.8, hat: 0.5, beat: 0.6, lfo: 0.5 },
  },
  {
    id: 'art-school',
    name: 'ART SCHOOL',
    blurb: 'Gallery video piece. Contours, edge traces, halftones and scan lines; long considered shots; fragments of text; the occasional deliberate rupture.',
    controls: c({ cutRate: 0.3, intensity: 0.5, chaos: 0.35, sync: 0.45, continuity: 0.6, variation: 0.7, motion: 0.4, feedback: 0.3, decay: 0.5, digital: 0.45, colour: 0.5, restraint: 0.7, dynamics: 0.5, surprise: 0.65 }),
    ingredients: { contour: 2.5, edges: 2.5, dots: 2, scan: 2, mline: 2, silhouette: 1.5, steps: 1.2, mono: 1.2, slitscan: 1, glow: 0.8 },
    otherWeight: 0.1,
    maxIngredients: 2,
    treatments: { clean: 2, film: 1, monitor: 1, cinema: 0.6 },
    sources: { media: 3, synth: 1.5, pattern: 0.6, text: 1.2, feed: 0.4 },
    patterns: { lissa: 1, grid: 1, radial: 1, checker: 0.5 },
    shapes: [1.5, 1, 1, 0.5, 2, 1.5, 0.5, 1.5, 0.5, 2, 2, 2],
    waves: [2, 1, 0.5, 1, 1, 0.5],
    cols: [2, 0.5, 0.5, 2, 1.5],
    transitions: { cut: 2, slide: 1.5, stretch: 1.5, mix: 1, key: 1 },
    wipeModes: [13, 14, 15, 16, 17, 18, 19, 20, 8, 9],
    transitionBeats: [1, 4],
    events: { still: 0.2, bend: 0.05 },
    bends: ['sync'],
    hue: [0.1, 0.25],
    shotBeats: [16, 8, 32, 12],
    textChance: 0.6,
    react: { centroid: 0.8, loudness: 0.7, onset: 0.4, lfo: 0.6, ramp: 0.6 },
  },
  {
    id: 'memory-loss',
    name: 'MEMORY LOSS',
    blurb: 'Home movies left in the sun. Warm monochrome, smears and trails that will not let go, slow dissolves, faces dissolving into grain.',
    controls: c({ cutRate: 0.25, intensity: 0.5, chaos: 0.3, sync: 0.35, continuity: 0.7, variation: 0.35, motion: 0.45, feedback: 0.6, decay: 0.85, digital: 0.15, colour: 0.3, restraint: 0.65, dynamics: 0.45, surprise: 0.25 }),
    ingredients: { trails: 3, smear: 2.5, mono: 2, glow: 2, vhs: 1.5, drift: 1.5, timewarp: 1, solar: 0.6 },
    otherWeight: 0.03,
    maxIngredients: 3,
    treatments: { film: 3, crt: 0.5 },
    sources: { media: 4, synth: 0.8, pattern: 0.2, text: 0.4, feed: 0.6 },
    patterns: { ramp: 1, radial: 1 },
    shapes: [0.5, 1, 1.5, 2, 1, 2, 0.5, 0.2, 1, 0.5, 1, 0.5],
    waves: [3, 1, 0.5, 0.2, 0.2, 0.2],
    cols: [3, 0.3, 0.5, 2, 0.3],
    transitions: { mix: 5, melt: 1.5, cut: 0.8 },
    wipeModes: [0],
    transitionBeats: [4, 8],
    events: { still: 0.1 },
    bends: ['melt'],
    hue: [0.08, 0.05],
    shotBeats: [16, 32, 8],
    textChance: 0.25,
    react: { loudness: 1, bass: 0.4, lfo: 0.8, ramp: 0.5 },
  },
  {
    id: 'slow-cinema',
    name: 'SLOW CINEMA',
    blurb: 'Patience. Phrase-length shots, slow drifts, widescreen grain, almost nothing happening until something does.',
    controls: c({ cutRate: 0.1, intensity: 0.25, chaos: 0.15, sync: 0.4, continuity: 0.8, variation: 0.3, motion: 0.4, feedback: 0.2, decay: 0.7, digital: 0.1, colour: 0.45, restraint: 0.9, dynamics: 0.4, surprise: 0.15 }),
    ingredients: { drift: 4, glow: 3, mono: 1, trails: 0.8, wash: 0.6, silhouette: 0.4 },
    otherWeight: 0.01,
    maxIngredients: 2,
    treatments: { cinema: 4, film: 1.5 },
    sources: { media: 4, synth: 1, pattern: 0.1, text: 0.2, feed: 0.1 },
    patterns: { ramp: 1 },
    shapes: [0.5, 1, 1, 2, 1, 2, 0.3, 0.2, 1, 0.5, 1, 0.5],
    waves: [3, 1, 0.2, 0.1, 0.1, 0.1],
    cols: [1.5, 0.5, 1, 2, 0.5],
    transitions: { mix: 3, cut: 2 },
    wipeModes: [0],
    transitionBeats: [4, 16],
    events: {},
    bends: [],
    hue: [0.55, 0.15],
    shotBeats: [32, 64, 16],
    textChance: 0.15,
    react: { loudness: 0.6, ramp: 0.8, lfo: 0.3 },
  },
  {
    id: 'data-rot',
    name: 'DATA ROT',
    blurb: 'Corrupted files. Blocks, sorted rows, slit scans and time displacement; cuts that land a little wrong on purpose.',
    controls: c({ cutRate: 0.6, intensity: 0.75, chaos: 0.8, sync: 0.55, continuity: 0.35, variation: 0.7, motion: 0.45, feedback: 0.4, decay: 0.45, digital: 1, colour: 0.55, restraint: 0.3, dynamics: 0.6, surprise: 0.6 }),
    ingredients: { blocks: 3, sort: 3, slitscan: 2, timewarp: 2, crush: 2, moire: 1.5, rgb: 1.5, stutter: 1.5, smear: 1 },
    otherWeight: 0.05,
    maxIngredients: 3,
    treatments: { lcd: 1.5, clean: 2 },
    sources: { media: 3, synth: 1.5, pattern: 0.8, text: 0.3, feed: 0.8 },
    patterns: { static: 1, checker: 1, grid: 1 },
    shapes: [2, 0.5, 0.5, 1, 0.5, 0.5, 0.5, 2, 0.5, 2, 2, 1],
    waves: [0.3, 0.3, 1, 2, 2, 3],
    cols: [1, 1.5, 1, 1, 2],
    transitions: { cut: 5, blend: 1, wipe: 0.6 },
    wipeModes: [12, 11, 6, 7],
    transitionBeats: [0.25, 1],
    events: { stutter: 0.4, bend: 0.2, still: 0.15, shake: 0.1, flash: 0.1 },
    bends: ['kill', 'drop', 'sync'],
    hue: [0.35, 0.5],
    shotBeats: [3, 4, 2, 6, 8, 1],
    textChance: 0.15,
    react: { onset: 1, high: 0.7, kick: 0.6, hat: 0.6 },
  },
  {
    id: 'clean-cut',
    name: 'CLEAN CUT',
    blurb: 'A straight edit. Footage or simple generators cut on the bar, light grading, no distortion unless the song really asks for it.',
    controls: c({ cutRate: 0.45, intensity: 0.2, chaos: 0.1, sync: 0.85, continuity: 0.55, variation: 0.3, motion: 0.3, feedback: 0.05, decay: 0.3, digital: 0.3, colour: 0.5, restraint: 0.85, dynamics: 0.45, surprise: 0.05 }),
    ingredients: { glow: 3, drift: 2.5, mono: 0.8, wash: 0.6, mirror: 0.3 },
    otherWeight: 0.01,
    maxIngredients: 1,
    treatments: { clean: 4, cinema: 1 },
    sources: { media: 5, synth: 1, pattern: 0.3, text: 0.4, feed: 0 },
    patterns: { radial: 1, lissa: 1 },
    shapes: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    waves: [2, 1, 1, 0.5, 0.5, 0.2],
    cols: [1, 1, 1, 1, 1],
    transitions: { cut: 6, mix: 1 },
    wipeModes: [0],
    transitionBeats: [1, 2],
    events: {},
    bends: [],
    hue: [0.55, 0.3],
    shotBeats: [8, 16, 4],
    textChance: 0.2,
    react: { loudness: 0.4, beat: 0.2 },
  },
];

/** The personalities CUTR treats as its best-developed (listed first in the menu). */
export const FEATURED = ['public-access', 'feedback-loop', 'machine-music'];

for (const p of BUILT_IN) p.builtIn = true;

export const PERSONALITY_BY_ID: Record<string, Personality> = Object.fromEntries(BUILT_IN.map((p) => [p.id, p]));

export function findPersonality(id: string, custom: Personality[] = []): Personality {
  return custom.find((p) => p.id === id) ?? PERSONALITY_BY_ID[id] ?? BUILT_IN[0]!;
}

/** Validate a personality loaded from JSON (user files, project files). Throws on nonsense. */
export function parsePersonality(raw: unknown): Personality {
  if (!raw || typeof raw !== 'object') throw new Error('not a personality');
  const o = raw as Record<string, unknown>;
  const base = PERSONALITY_BY_ID[String(o.base ?? '')] ?? BUILT_IN[0]!;
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const rec = (v: unknown, d: Record<string, number>) => {
    if (!v || typeof v !== 'object') return d;
    const out: Record<string, number> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (typeof x === 'number' && Number.isFinite(x) && x >= 0) out[k] = x;
    return out;
  };
  const arr = (v: unknown, d: number[], len?: number) => {
    if (!Array.isArray(v)) return d;
    const a = v.map((x) => (typeof x === 'number' && Number.isFinite(x) ? Math.max(0, x) : 0));
    return len && a.length !== len ? d : a;
  };
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().toUpperCase().slice(0, 24) : 'UNTITLED';
  const id = typeof o.id === 'string' && o.id ? o.id : 'custom-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const hue = arr(o.hue, base.hue);
  const tb = arr(o.transitionBeats, base.transitionBeats);
  return {
    id,
    name,
    blurb: typeof o.blurb === 'string' ? o.blurb.slice(0, 400) : '',
    controls: sanitiseControls(o.controls as Partial<Record<ControlId, unknown>>, base.controls),
    ingredients: rec(o.ingredients, base.ingredients),
    otherWeight: num(o.otherWeight, base.otherWeight),
    maxIngredients: Math.max(1, Math.min(5, Math.round(num(o.maxIngredients, base.maxIngredients)))),
    treatments: rec(o.treatments, base.treatments),
    sources: { ...base.sources, ...rec(o.sources, base.sources) } as Record<SourceKind, number>,
    patterns: rec(o.patterns, base.patterns),
    shapes: arr(o.shapes, base.shapes, 12),
    waves: arr(o.waves, base.waves, 6),
    cols: arr(o.cols, base.cols, 5),
    transitions: rec(o.transitions, base.transitions as Record<string, number>),
    wipeModes: arr(o.wipeModes, base.wipeModes).map((x) => Math.min(20, Math.round(x))),
    transitionBeats: [tb[0] ?? 1, tb[1] ?? 4],
    events: rec(o.events, base.events as Record<string, number>),
    bends: Array.isArray(o.bends) ? o.bends.filter((b): b is string => typeof b === 'string') : base.bends,
    hue: [hue[0] ?? 0.5, hue[1] ?? 0.3],
    shotBeats: arr(o.shotBeats, base.shotBeats).filter((x) => x > 0),
    textChance: Math.min(1, num(o.textChance, base.textChance)),
    react: rec(o.react, base.react as Record<string, number>),
  };
}
