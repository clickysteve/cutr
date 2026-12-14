/**
 * The creative-control layer's stored data (project format version 2).
 *
 * Everything here is a non-destructive override over the generated arrangement: the director's
 * scenes and shots are left as they were made, and these settings are applied on top of them by
 * the timeline evaluator (src/control/apply.ts), the same way for the preview, scrubbing,
 * thumbnails, stills, region and full renders, The Fridge and BENDR exports. Removing an
 * override (or choosing FREE / bypass) gives back exactly what was generated.
 */

/** Frame Control: what may happen to the outer boundary of the picture. */
export type FrameMode = 'free' | 'protected' | 'strict';
/** What fills the raster when an allowed transform would uncover it. */
export type EdgeFill = 'black' | 'overscan' | 'mirror' | 'wrap' | 'clamp';

export type FrameFeature =
  | 'perspective' | 'rasterPerspective' | 'scanTilt' | 'frameRotation' | 'frameSkew'
  | 'framePosition' | 'frameZoomOut' | 'crtCurvature' | 'roundedCorners' | 'bezel'
  | 'glassReflections' | 'letterbox' | 'pillarbox' | 'vignette' | 'gateWeave'
  | 'lensDistortion' | 'edgeMasking' | 'displayFurniture' | 'outerDisplacement' | 'rollingShutter';

export interface FrameSettings {
  mode: FrameMode;
  /** per-feature switches; a missing key means the mode's default */
  allow: Partial<Record<FrameFeature, boolean>>;
  edgeFill: EdgeFill;
}

export interface FrameOverride {
  mode?: FrameMode;
  allow?: Partial<Record<FrameFeature, boolean>>;
  edgeFill?: EdgeFill;
}

/** Colour Lab: correction ids (neutral values in src/control/colour.ts). */
export type CorrectId =
  | 'saturation' | 'hue' | 'contrast' | 'brightness' | 'gamma' | 'exposure' | 'black' | 'white'
  | 'rGain' | 'gGain' | 'bGain' | 'warmth' | 'tint' | 'vibrance';

/** Colour Lab: colour damage ids (0 = off). */
export type DamageId =
  | 'rainbow' | 'lumaHue' | 'rgbSplit' | 'chromaBleed' | 'smear' | 'quantise' | 'posterise'
  | 'solarise' | 'negative' | 'channelSwap' | 'channelIsolate' | 'falseColour' | 'threshold'
  | 'contourColour' | 'colourFeedback' | 'hueCycle' | 'paletteRestrict' | 'dither' | 'gradientMap';

export type PaletteMethod = 'guide' | 'map' | 'restrict' | 'dither' | 'tint';
export type DitherKind = 'bayer2' | 'bayer4' | 'bayer8' | 'noise';

export interface PaletteApply {
  /** the colours themselves (hex), so a treatment stands alone without the library */
  colours: string[];
  /** the palette it came from, if any (for display; never required) */
  paletteId?: string;
  method: PaletteMethod;
  /** 0..1 */
  strength: number;
  dither: DitherKind;
  /** MAP: 0 = hard steps, 1 = smooth gradient */
  smooth: number;
}

export interface ColourTreatment {
  correct: Partial<Record<CorrectId, number>>;
  damage: Partial<Record<DamageId, number>>;
  /** channel swap: 0 RGB, 1 RBG, 2 GRB, 3 GBR, 4 BRG, 5 BGR */
  swap?: number;
  /** channel isolate: 0 R, 1 G, 2 B */
  isolate?: number;
  /** spot colour hue 0..1 (XEROX PUNK, threshold, false colour tint) */
  spot?: number;
  palette?: PaletteApply | null;
  /** the colour personality it was made from, if any (display only) */
  personality?: string;
  /** how much of the treatment is applied, 0..1 */
  amount: number;
}

export interface Palette {
  id: string;
  name: string;
  colours: string[];
  locked?: boolean[];
  /** where it came from (an image file name), display only */
  from?: string;
}

export type ColourSync = 'free' | 'beat' | 'bar' | 'section';
export type ColourReactive = 'none' | 'bass' | 'mid' | 'high' | 'rms' | 'onset' | 'kick' | 'drums' | 'vocals';

export interface ColourKey {
  id: string;
  time: number;
  /** a colour personality id, or a stored treatment */
  preset?: string;
  treatment?: ColourTreatment;
  /** how the next segment arrives: smooth blend or a step at the key */
  curve: 'smooth' | 'step';
}

/** The COLOUR automation lane: keyframed treatments plus a few continuous movements. */
export interface ColourLane {
  enabled: boolean;
  template: string | null;
  keys: ColourKey[];
  /** 0..1, how much the lane changes the picture */
  strength: number;
  /** 0..1, hue cycling / drift speed */
  speed: number;
  /** seconds a change takes to arrive (also limits how fast colour can flash) */
  smoothing: number;
  sync: ColourSync;
  /** continuous hue movement in turns per bar (0 none) */
  hueCycle: number;
  /** audio-reactive saturation/brightness */
  reactive: ColourReactive;
  reactiveAmount: number;
}

export type FamilyId =
  | 'feedback' | 'reentry' | 'synthesis' | 'colourDamage' | 'analogue' | 'digital' | 'vhs' | 'crt'
  | 'geometry' | 'scan' | 'kaleido' | 'mirror' | 'sort' | 'datamosh' | 'compression' | 'text'
  | 'freeze' | 'strobe' | 'noise' | 'grain' | 'blur' | 'rgbSep' | 'posterise' | 'signalLoss' | 'mixing' | 'transitions';

export type RuleLevel = 'off' | 'low' | 'normal' | 'high';

export interface RuleSet {
  name: string;
  levels: Partial<Record<FamilyId, RuleLevel>>;
  /** per family ceiling 0..1 on the intensity of its parameters (1 = no ceiling) */
  max: Partial<Record<FamilyId, number>>;
  /** advanced: individual ingredients switched off */
  ingredientsOff: string[];
}

export type HoldBehaviour = 'continue' | 'loop' | 'evolve' | 'fixed';
export type HoldRunout = 'loop' | 'pingpong' | 'last' | 'other';

/** A held shot: one visual idea carried across a span, over the arrangement it covers. */
export interface Hold {
  id: string;
  /** the shot whose look and source are carried */
  shotId: string;
  start: number;
  end: number;
  behaviour: HoldBehaviour;
  runout: HoldRunout;
  /** protected from rerolls (always true unless the user unlocks it) */
  protect: boolean;
  label?: string;
}

/** Per-domain reroll counters: each reroll of a domain draws from its own stream. */
export interface DomainSeeds {
  colour: number;
  fx: number;
  cut: number;
  source: number;
  breed: number;
}

export interface ColourRegion {
  id: string;
  start: number;
  end: number;
  treatment: ColourTreatment;
}

export interface ColourSettings {
  master: ColourTreatment | null;
  scenes: Record<string, ColourTreatment>;
  shots: Record<string, ColourTreatment>;
  regions: ColourRegion[];
  /** seconds over which scene/shot treatments blend into each other at their boundaries */
  blend: number;
  bypass: boolean;
  lane: ColourLane | null;
}

export interface ProjectControls {
  frame: FrameSettings;
  frameScenes: Record<string, FrameOverride>;
  frameShots: Record<string, FrameOverride>;
  /** compare / bypass: evaluate as FREE without changing the stored settings */
  frameBypass: boolean;
  colour: ColourSettings;
  palettes: Palette[];
  rules: RuleSet;
  /** also apply the rules to the existing arrangement (reversible suppression) */
  rulesExisting: boolean;
  /** the director follows the rules when it generates (default true) */
  rulesGenerate?: boolean;
  holds: Hold[];
  seeds: DomainSeeds;
  /** Fridge items this project used (informational: a project never depends on the Fridge) */
  fridgeRefs: string[];
  /** looks from the Fridge given to the director as extra ingredients (copies) */
  ingredients?: DirectorIngredient[];
}

/** A look the director may build scenes from (THE FRIDGE > USE AS INGREDIENT). */
export interface DirectorIngredient {
  id: string;
  name: string;
  look: import('../project/schema').Look;
  /** 0..2: how often the director reaches for it */
  weight: number;
}
