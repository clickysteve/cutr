/**
 * Types for the BENDR engine as CUTR sees it. These mirror the bridge (src/bendr/engine/bridge.js),
 * which runs inside BENDR's own window. Nothing here depends on the DOM, so the director and the
 * timeline can use these types in Node tests.
 */

export type Channel = 'A' | 'B' | 'C' | 'D';
export const CHANNELS: Channel[] = ['A', 'B', 'C', 'D'];

/** A parameter map: BENDR parameter id -> value (BENDR's own preset format). */
export type ParamMap = Record<string, number>;

export interface ParamInfo {
  id: string;
  name: string;
  sec: string;
  min: number;
  max: number;
  def: number;
  master: boolean;
}

export interface EngineInfo {
  version: string;
  apiVersion: number;
  channels: Channel[];
  params: ParamInfo[];
  sections: { id: string; name: string }[];
  patterns: string[];
  genShapes: string[];
  genWaves: string[];
  genCols: string[];
  mixModes: string[];
  mixBlends: string[];
  mixKeys: string[];
  fonts: string[];
  presets: string[];
  bends: string[];
  maxTexture: number;
}

/** BENDR's text page: the fields of SRC[ch].text. */
export interface TextPage {
  body: string;
  font: string;
  size: number;
  track: number;
  x: number;
  y: number;
  rot: number;
  scrollX: number;
  scrollY: number;
  repeat: number;
  ink: string;
  bg: string;
  outline: number;
  shape: string;
  shpCount: number;
  shpSize: number;
  shpX: number;
  shpY: number;
  shpSpin: number;
  shpFill: string;
  shpStroke: number;
  shpPulse: number;
}

/** What a channel shows, as the engine needs it (media already resolved to a URL). */
export type EngineSource =
  | { kind: 'pattern'; pattern: string }
  | { kind: 'synth'; genMode: { shape: number; wave: number; col: number } }
  | { kind: 'text'; text: Partial<TextPage> }
  | { kind: 'glsl'; code: string; feed0?: string; feed2?: string }
  | { kind: 'feed'; feed: string }
  | { kind: 'video'; url: string; name?: string }
  | { kind: 'image'; url: string; name?: string; animated?: boolean };

/** Switches that are not parameters (mixer modes, feedback modes, routing). */
export interface EngineGlobals {
  mixMode?: number;
  mixBlend?: number;
  mixKey?: number;
  wipeInv?: boolean;
  meltMode?: number;
  mixMode2?: number;
  mixBlend2?: number;
  mixKey2?: number;
  wipeInv2?: boolean;
  meltMode2?: number;
  mixModeM?: number;
  mixBlendM?: number;
  mixKeyM?: number;
  wipeInvM?: boolean;
  meltModeM?: number;
  fbWrap?: number;
  fbMirror?: number;
  fbBlend?: number;
  fbNL?: number;
  fbInvert?: boolean;
  fbFlip?: number;
  outModel?: number;
  osdMode?: number;
  ilMode?: number;
  flowField?: number;
  flowEdge?: number;
  keyChroma?: boolean;
  /** BENDR's frame-stage edge handling: 0 blanking (black), 1 tile (wrap), 2 mirror */
  edgeMode?: number;
  bus1?: [Channel, Channel];
  bus2?: [Channel, Channel];
}

export interface EngineRoute {
  src: string;
  dst: string;
  amt: number;
  ch?: Channel | 'AB';
  inv?: boolean;
  curve?: number;
}

/** A BENDR preset: flat parameter map, routes, switches (BENDR's PRESETS entries). */
export interface BendrPreset {
  name: string;
  bases: ParamMap;
  routes: EngineRoute[];
  toggles: Record<string, unknown>;
}

/** A BENDR patch file ({app:"bendr", v:5, chan, master, routes, ...}). Kept opaque. */
export interface BendrPatch {
  app?: string;
  v?: number;
  chan?: Record<string, ParamMap>;
  master?: ParamMap;
  [key: string]: unknown;
}

/** The bridge object BENDR's window exposes as `window.__cutr`. */
export interface BendrBridge {
  apiVersion: number;
  mode: 'engine' | 'editor';
  version: string;
  ready: boolean;
  missing: string[];
  contract(): string[];
  describe(): EngineInfo;
  preset(name: string): BendrPreset | null;
  setRaster(height: number, aspect: number): { w: number; h: number } | null;
  raster(): { w: number; h: number };
  canvas(): HTMLCanvasElement;
  resetAll(): void;
  setSource(ch: Channel, src: EngineSource): Promise<boolean>;
  setChannelParams(ch: Channel, params: ParamMap): void;
  patchParams(ch: Channel | 'M', params: ParamMap): void;
  setMasterParams(params: ParamMap): void;
  setGlobals(g: EngineGlobals): void;
  setRoutes(routes: EngineRoute[]): void;
  resetChannel(ch: Channel, clock?: number): void;
  flushAll(): void;
  setClock(ch: Channel, t: number): void;
  setAudio(a: { bass: number; mid: number; high: number }): void;
  setTempo(bpm: number, phase: number): void;
  setBends(held: Record<string, boolean>, ch: Channel): void;
  setStill(ch: Channel, on: boolean): void;
  seekVideo(ch: Channel, t: number): Promise<boolean>;
  driveVideo(ch: Channel, t: number, rate: number, playing: boolean): void;
  pauseVideos(): void;
  videoState(ch: Channel): { readyState: number; time: number; duration: number; paused: boolean; w: number; h: number };
  seed(n: number): void;
  unseed(): void;
  render(now: number, dt: number, frame?: number): boolean;
  stats(): { frameNo: number; w: number; h: number; ctxLost: boolean };
  capturePatch(): BendrPatch;
  applyPatch(p: BendrPatch): void;
  bases(): { chan: Record<Channel, ParamMap>; master: ParamMap };
  /** CUTR's finishing pass (Colour Lab), drawn after each render; null turns it off (API 2) */
  setFinish(f: FinishUniforms | null): void;
  /** the performance take a patch holds, after applyPatch (API 2) */
  perfInfo(): { frames: number; len: number; keys: number };
  /** every control as BENDR's performance recorder samples it (API 2) */
  perfFlat(): Record<string, number>;
}

/** Uniforms of the finishing pass (see src/control/colour.ts Finish). */
export interface FinishUniforms {
  exposure: number;
  gain: [number, number, number];
  black: number;
  white: number;
  contrast: number;
  bright: number;
  gamma: number;
  sat: number;
  vib: number;
  hue: number;
  swap: number;
  swapAmt: number;
  iso: number;
  isoAmt: number;
  falseCol: number;
  thresh: number;
  spot: [number, number, number];
  gradMap: number;
  palMethod: number;
  palAmt: number;
  palSmooth: number;
  ditherKind: number;
  ditherAmt: number;
  pal: number[];
  palN: number;
}

export const BRIDGE_API_VERSION = 2;
