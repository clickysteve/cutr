/**
 * Types for bendr-interchange.mjs (BENDR's own interchange module, vendored byte-identical, see
 * UPSTREAM.json). Written by CUTR, not BENDR: only what CUTR uses is typed, loosely where the
 * module is generic. The authoritative description is BENDR's docs/API.md.
 */
export type Flat = Record<string, number | string>;
export interface TakeFrame { t: number; v: Flat; src?: Record<string, number>; reset?: string[] }
export interface TakeState { v: Flat; src: Record<string, number>; srcAt: Record<string, number>; resetAt: Record<string, number> }
export interface TakeIndex { take: TakeFrame[]; marks: unknown[]; every: number }
export interface GuardSettings { mode: 'free' | 'protected' | 'strict'; edge: string; allow: Record<string, boolean> }
export interface GradeUniforms {
  exposure: number; gain: [number, number, number]; black: number; white: number; contrast: number; bright: number; gamma: number;
  sat: number; vib: number; hue: number; swap: number; swapAmt: number; iso: number; isoAmt: number; falseCol: number; thresh: number;
  spot: [number, number, number]; gradMap: number; palMethod: number; palAmt: number; palSmooth: number; ditherKind: number; ditherAmt: number;
  pal: number[]; palN: number;
}
export interface MediaRef { id: string; name: string; hash: string; mime?: string; bytes?: number; kind?: 'video' | 'image' | 'audio' | 'other'; animated?: boolean }
export interface SourceSpec { kind: string; [k: string]: unknown }

export interface Interchange {
  FORMAT: { patch: number; perf: number; api: number; module: number };
  CHANNELS: string[];
  GRADE_NEUTRAL: Record<string, number>;
  BENDS: string[];
  SWITCHES: Record<string, string>;
  GUARD_FEATURES: { id: string; label: string }[];
  paletteString(cols: string[]): string;
  paletteFrom(s: unknown): string[];
  spotRgb(h: number): [number, number, number];
  gradeUniforms(get: (id: string) => number | undefined, pal: string[] | string, hueTurns?: number): GradeUniforms | null;
  gradeIsNeutral(u: GradeUniforms): boolean;
  guardDefault(mode?: string): GuardSettings;
  guardNormalize(s: unknown): GuardSettings;
  guardString(s: GuardSettings | null | undefined): string;
  guardParse(s: string): GuardSettings | null;
  guardChannel(p: Record<string, number>, s: GuardSettings | null, aspect?: number, lim?: (id: string, v: number) => number): void;
  guardMaster(m: Record<string, number>, s: GuardSettings | null): void;
  guardEdgeMode(s: GuardSettings | null): number;
  parseKey(k: string): { kind: 'channel'; ch: string; id: string } | { kind: 'master'; id: string } | { kind: 'switch'; name: string; ch?: string } | { kind: 'macro'; id: string } | { kind: 'unknown' };
  takeVersion(patch: unknown): number;
  takeNormalize(take: unknown): TakeFrame[];
  takeLength(take: TakeFrame[], len?: number): number;
  takeIndex(take: TakeFrame[], every?: number): TakeIndex;
  takeSample(index: TakeIndex, t: number): TakeState;
  takeKeys(take: TakeFrame[]): Record<string, number>;
  takeLane(take: TakeFrame[], key: string): [number, number | string][];
  takeSlice(take: TakeFrame[], a: number, b: number): TakeFrame[];
  sourceNormalize(s: unknown): SourceSpec | null;
  sourceKey(s: SourceSpec): string;
  contentHash(blob: Blob): Promise<{ hash: string; mode: 'full' | 'sampled' }>;
  mediaRefNormalize(m: unknown): MediaRef | null;
  isPatch(p: unknown): boolean;
  describePatch(p: unknown): { app: string; v: number; perfV: number; frames: number; seconds: number; keys: number; sources: number; marks: number; media: number; audio: boolean; grade: boolean; guard: boolean; ext: string[] };
}

declare const BENDR_INTERCHANGE: Interchange;
export default BENDR_INTERCHANGE;
export { BENDR_INTERCHANGE };
