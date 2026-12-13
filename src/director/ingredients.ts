/**
 * Look ingredients: small, named recipes of real BENDR parameters. A look is a few ingredients
 * layered at a strength. Each ingredient carries tags the director matches against its
 * controls (DIGITAL picks glitch over tape; FEEDBACK picks recursion; COLOUR picks wash over
 * monochrome; MOTION picks drifting looks).
 *
 * Parameter ids and ranges are BENDR's own (checked against the pinned build by the tests).
 */
import type { EngineGlobals, ParamMap } from '../bendr/types';
import type { Rng } from '../util/rng';

export interface IngredientContext {
  /** 0..1 strength of this ingredient in the look */
  strength: number;
  motion: number;
  colour: number;
  decay: number;
  /** base hue for the scene, 0..1 */
  hue: number;
}

export interface IngredientResult {
  params: ParamMap;
  master?: ParamMap;
  globals?: EngineGlobals;
}

export interface Ingredient {
  id: string;
  name: string;
  /** -1 analogue .. +1 digital */
  digital: number;
  /** 0..1 */
  feedback: number;
  motion: number;
  /** -1 monochrome .. +1 colourful; 0 neutral */
  colour: number;
  /** how heavy it is (restraint keeps heavy ingredients for big moments) */
  weight: number;
  /** ingredients it should not be combined with */
  clashes?: string[];
  make(c: IngredientContext, r: Rng): IngredientResult;
}

const sgn = (r: Rng) => (r.chance(0.5) ? -1 : 1);
const rd = (v: number, step = 0.001) => Math.round(v / step) * step;

export const INGREDIENTS: Ingredient[] = [
  {
    id: 'tunnel', name: 'FEEDBACK TUNNEL', digital: 0, feedback: 1, motion: 0.6, colour: 0.2, weight: 0.8,
    make: (c, r) => ({
      params: {
        fbAmount: rd(0.55 + 0.37 * c.strength),
        fbZoom: rd(sgn(r) * (0.04 + 0.26 * c.motion) * r.range(0.6, 1)),
        fbRotate: rd(sgn(r) * 0.12 * c.motion * r.next()),
        fbHue: rd(0.04 * c.colour * r.next()),
        fbBlur: rd(r.range(0, 0.25)),
        fbAuto: 0.7,
      },
    }),
  },
  {
    id: 'trails', name: 'ECHO TRAILS', digital: -0.1, feedback: 0.6, motion: 0.3, colour: 0, weight: 0.5,
    make: (c, r) => ({
      params: {
        echo: rd(0.35 + 0.45 * Math.max(c.strength, c.decay)),
        delayF: r.int(2, 9),
        sharpEcho: rd(0.3 * r.next()),
        fbAmount: rd(0.25 + 0.35 * c.decay),
        fbAuto: 0.5,
      },
    }),
  },
  {
    id: 'smear', name: 'FLOW SMEAR', digital: 0.3, feedback: 0.4, motion: 0.8, colour: 0, weight: 0.7,
    make: (c, r) => ({
      params: {
        melt: rd(0.25 + 0.45 * c.strength),
        meltDir: rd(r.range(-1, 1)),
        swirl: rd(0.25 * c.strength * c.motion),
        swirlScale: rd(r.range(0.1, 0.35)),
        flowFade: rd(0.15 + 0.3 * (1 - c.decay)),
      },
    }),
  },
  {
    id: 'vhs', name: 'WORN TAPE', digital: -1, feedback: 0, motion: 0.2, colour: -0.1, weight: 0.5,
    make: (c, r) => ({
      params: {
        tracking: rd(0.15 + 0.4 * c.strength),
        trackHunt: rd(0.3 * c.strength * r.next()),
        tapeWow: rd(0.2 + 0.3 * c.strength),
        chromaLoss: rd(0.35 * c.strength),
        dropout: rd(0.25 * c.strength),
        headSwitch: 0.5,
        hiss: rd(0.3 * r.next()),
        genLoss: rd(0.25 + 0.45 * c.strength),
        edgeDmg: rd(0.25 * c.strength),
      },
    }),
  },
  {
    id: 'broadcast', name: 'BAD RECEPTION', digital: -0.8, feedback: 0, motion: 0.1, colour: 0.1, weight: 0.4,
    make: (c, r) => ({
      params: {
        chromaBleed: rd(0.35 + 0.3 * c.strength),
        rainbow: rd(0.2 + 0.3 * c.strength),
        dotCrawl: 0.3,
        ringing: rd(0.25 + 0.25 * r.next()),
        signalNoise: rd(0.12 + 0.25 * c.strength),
        snow: rd(0.25 * c.strength),
      },
    }),
  },
  {
    id: 'sync', name: 'SYNC LOSS', digital: -0.6, feedback: 0, motion: 0.4, colour: 0, weight: 0.7,
    make: (c, r) => ({
      params: {
        hWobble: rd(0.15 + 0.35 * c.strength),
        tear: rd(0.15 + 0.4 * c.strength),
        tearSize: rd(r.range(0.2, 0.7)),
        vRoll: rd(r.chance(0.3) ? sgn(r) * 0.15 * c.motion : 0),
        jitter: rd(0.2 + 0.3 * c.strength),
        humBar: 0.3,
      },
    }),
  },
  {
    id: 'blocks', name: 'BLOCK DECAY', digital: 1, feedback: 0, motion: 0.1, colour: 0, weight: 0.7,
    make: (c, r) => ({
      params: {
        dctAmt: rd(0.3 + 0.5 * c.strength),
        dctQ: rd(r.range(0.2, 0.7)),
        dctBlock: rd(r.range(0.2, 0.6)),
        dctChroma: rd(r.range(0.2, 0.7)),
        blockShift: rd(0.35 * c.strength * r.next()),
      },
    }),
  },
  {
    id: 'sort', name: 'PIXEL SORT', digital: 1, feedback: 0, motion: 0.2, colour: 0, weight: 0.8,
    make: (c, r) => ({ params: { pixelSort: rd(0.3 + 0.55 * c.strength), sortThresh: rd(r.range(0.3, 0.65)) } }),
  },
  {
    id: 'crush', name: 'BIT CRUSH', digital: 0.9, feedback: 0, motion: 0, colour: -0.2, weight: 0.5,
    make: (c, r) => ({
      params: { bitCrush: rd(0.35 + 0.45 * c.strength), bitScale: rd(r.range(0.2, 0.6)), dither: rd(0.4 * r.next()), posterize: rd(0.25 * c.strength) },
    }),
  },
  {
    id: 'kaleido', name: 'KALEIDOSCOPE', digital: 0.2, feedback: 0.1, motion: 0.5, colour: 0.3, weight: 0.8,
    make: (c, r) => ({
      params: { kaleido: rd(0.55 + 0.45 * c.strength), kaleidoN: r.int(3, 8), kaleidoRot: rd(sgn(r) * 0.15 * c.motion * r.next()) },
    }),
  },
  {
    id: 'mirror', name: 'MIRROR', digital: 0.1, feedback: 0, motion: 0, colour: 0, weight: 0.3,
    make: (_c, r) => ({ params: { mirrorMode: r.int(1, 3), multiN: r.chance(0.3) ? r.int(2, 4) : 1 } }),
  },
  {
    id: 'contour', name: 'CONTOUR MAP', digital: 0.4, feedback: 0, motion: 0, colour: 0.6, weight: 0.6,
    make: (c, r) => ({
      params: { contour: rd(0.5 + 0.45 * c.strength), contourBands: r.int(6, 22), contourHue: rd(c.hue), contourFill: rd(r.range(0.1, 0.5)) },
    }),
  },
  {
    id: 'scan', name: 'SCAN PROCESSOR', digital: -0.2, feedback: 0.1, motion: 0.5, colour: 0, weight: 0.8,
    make: (c, r) => ({
      params: {
        scanAmt: rd(0.6 + 0.4 * c.strength),
        scanLines: r.int(100, 300),
        scanPersp: rd(r.range(0.1, 0.6)),
        scanGain: rd(0.8 + 0.8 * c.strength),
        scanWobAmt: rd(0.3 * c.motion * r.next()),
        scanMono: r.chance(0.5 - c.colour * 0.4) ? 1 : 0,
        scanHue: rd(c.hue),
      },
    }),
  },
  {
    id: 'rgb', name: 'RGB SPLIT', digital: 0.3, feedback: 0, motion: 0.1, colour: 0.4, weight: 0.4,
    make: (c, r) => ({ params: { rgbSep: rd(0.25 + 0.45 * c.strength), chromaDelay: rd(r.range(-0.5, 0.5)) } }),
  },
  {
    id: 'wash', name: 'COLOUR WASH', digital: 0, feedback: 0, motion: 0.2, colour: 1, weight: 0.4,
    make: (c, r) => ({
      params: {
        colorize: rd(0.4 + 0.5 * c.strength),
        colorBands: rd(r.range(0.8, 3)),
        colorSweep: rd(0.05 + 0.3 * c.motion),
        lumaHue: rd(c.hue),
        saturation: rd(1.1 + 0.6 * c.colour),
      },
    }),
  },
  {
    id: 'mono', name: 'MONOCHROME', digital: 0, feedback: 0, motion: 0, colour: -1, weight: 0.2,
    clashes: ['wash'],
    make: (c, r) => ({ params: { monoCol: 1, monoHue: rd(r.chance(0.5) ? c.hue : 0.08), contrast: rd(1.15 + 0.3 * c.strength) } }),
  },
  {
    id: 'negative', name: 'NEGATIVE', digital: 0.2, feedback: 0, motion: 0, colour: 0, weight: 0.5,
    clashes: ['silhouette'],
    make: (_c, r) => ({ params: { negative: 1, negMode: r.int(0, 2) } }),
  },
  {
    id: 'solar', name: 'SOLARISE', digital: 0, feedback: 0, motion: 0, colour: 0.3, weight: 0.4,
    make: (c) => ({ params: { solarize: rd(0.35 + 0.45 * c.strength), glow: 0.3 } }),
  },
  {
    id: 'edges', name: 'EDGE TRACE', digital: 0.5, feedback: 0.2, motion: 0, colour: 0.2, weight: 0.6,
    make: (c, r) => ({ params: { findEdge: rd(0.55 + 0.4 * c.strength), edgeHue: rd(c.hue + r.range(-0.1, 0.1)), glow: 0.35 } }),
  },
  {
    id: 'slitscan', name: 'SLIT SCAN', digital: 0.5, feedback: 0.3, motion: 0.7, colour: 0, weight: 0.8,
    make: (c, r) => ({ params: { slitscan: rd(0.5 + 0.45 * c.strength), slitDir: r.chance(0.5) ? 0 : 1 } }),
  },
  {
    id: 'moire', name: 'INTERFERENCE', digital: 0.6, feedback: 0, motion: 0.3, colour: 0.2, weight: 0.5,
    make: (c, r) => ({ params: { moire: rd(0.3 + 0.4 * c.strength), moireFreq: rd(r.range(0.2, 0.7)), fmAmt: rd(0.3 * c.strength * r.next()) } }),
  },
  {
    id: 'silhouette', name: 'SILHOUETTE', digital: 0.1, feedback: 0, motion: 0, colour: 0.3, weight: 0.5,
    make: (c, r) => ({ params: { silhouette: rd(0.6 + 0.4 * c.strength), silThresh: rd(r.range(0.35, 0.6)), silHue: rd(c.hue) } }),
  },
  {
    id: 'dots', name: 'HALFTONE', digital: 0.5, feedback: 0, motion: 0, colour: -0.2, weight: 0.5,
    make: (c, r) => ({ params: { dotify: rd(0.5 + 0.45 * c.strength), dotSize: rd(r.range(0.25, 0.6)) } }),
  },
  {
    id: 'drift', name: 'CAMERA DRIFT', digital: 0, feedback: 0, motion: 1, colour: 0, weight: 0.2,
    make: (c, r) => ({
      params: {
        srcZoom: rd(sgn(r) * 0.35 * c.motion * r.range(0.3, 1)),
        srcRot: rd(sgn(r) * 0.15 * c.motion * r.next()),
        srcX: rd(r.range(-0.2, 0.2) * c.motion),
        srcY: rd(r.range(-0.2, 0.2) * c.motion),
      },
    }),
  },
  {
    id: 'stutter', name: 'TIME STUTTER', digital: 0.4, feedback: 0, motion: 0.2, colour: 0, weight: 0.6,
    make: (c) => ({ params: { stutter: rd(0.25 + 0.45 * c.strength) } }),
  },
  {
    id: 'steps', name: 'LUMA STEPS', digital: 0.3, feedback: 0, motion: 0, colour: 0.1, weight: 0.4,
    make: (c, r) => ({ params: { lumaSteps: rd(0.5 + 0.45 * c.strength), stepCount: r.int(3, 8) } }),
  },
  {
    id: 'timewarp', name: 'TIME DISPLACE', digital: 0.5, feedback: 0.3, motion: 0.6, colour: 0, weight: 0.8,
    make: (c, r) => ({ params: { tdAmt: rd(0.35 + 0.45 * c.strength), tdMap: r.int(0, 4), tdSpread: rd(r.range(0.4, 0.9)) } }),
  },
  {
    id: 'glow', name: 'SOFT GLOW', digital: 0, feedback: 0, motion: 0, colour: 0.1, weight: 0.1,
    make: (c) => ({ params: { glow: rd(0.25 + 0.3 * c.strength), contrast: 1.1, saturation: rd(1 + 0.2 * c.colour) } }),
  },
  {
    id: 'mline', name: 'MOUNTAIN LINES', digital: -0.1, feedback: 0.2, motion: 0.3, colour: 0.1, weight: 0.8,
    make: (c, r) => ({ params: { mline: rd(0.6 + 0.4 * c.strength), mlineScale: rd(r.range(0.6, 2)), mlineTint: rd(c.colour * 0.6), mlineCol: rd(c.hue) } }),
  },
];

export const INGREDIENT_BY_ID: Record<string, Ingredient> = Object.fromEntries(INGREDIENTS.map((i) => [i.id, i]));

/** Scene-wide output treatments (BENDR master/output section). */
export interface Treatment {
  id: string;
  name: string;
  make(strength: number, r: Rng): ParamMap;
}

export const TREATMENTS: Treatment[] = [
  {
    id: 'clean', name: 'CLEAN',
    make: () => ({ scanlines: 0, curvature: 0, aperture: 0, vignette: 0.08, cornerRound: 0 }),
  },
  {
    id: 'crt', name: 'CRT',
    make: (s, r) => ({ scanlines: rd(0.2 + 0.25 * s), curvature: rd(0.25 + 0.35 * s), vignette: rd(0.3 + 0.2 * s), aperture: rd(0.1 + 0.15 * s), bloom: rd(0.25 * r.next()), phosphor: rd(0.2 * s) }),
  },
  {
    id: 'film', name: 'FILM PRINT',
    make: (s, r) => ({ scanlines: 0, curvature: 0, aperture: 0, grain: rd(0.2 + 0.3 * s), gateWeave: rd(0.15 + 0.3 * s), dust: rd(0.2 * s + 0.1 * r.next()), scratches: rd(0.2 * s), lightLeak: rd(r.chance(0.4) ? 0.25 * s : 0), vignette: rd(0.3 + 0.2 * s), outWarmth: rd(0.15) }),
  },
  {
    id: 'monitor', name: 'STUDIO MONITOR',
    make: (s) => ({ scanlines: rd(0.12 + 0.1 * s), curvature: 0.12, vignette: 0.2, bezel: rd(0.5 + 0.4 * s), glassRefl: 0.3, osdShow: 0 }),
  },
  {
    id: 'lcd', name: 'LCD PANEL',
    make: (s) => ({ scanlines: 0, curvature: 0, aperture: 0, lcdGrid: rd(0.3 + 0.4 * s), stuckPix: rd(0.15 * s), vignette: 0.1 }),
  },
  {
    id: 'cinema', name: 'WIDESCREEN',
    make: (s) => ({ scanlines: 0, curvature: 0, aperture: 0, letterbox: rd(0.1 + 0.05 * s), grain: rd(0.12 + 0.1 * s), vignette: 0.35, lensCA: rd(0.15 * s) }),
  },
];

export const TREATMENT_BY_ID: Record<string, Treatment> = Object.fromEntries(TREATMENTS.map((t) => [t.id, t]));
