/**
 * FRAME CONTROL: keeps the picture a full-frame rectangle (or a clean boundary) while every
 * effect inside it carries on.
 *
 * Each feature is a group of BENDR parameters that act on the OUTER boundary of the picture,
 * as opposed to the content inside it. A feature that is not allowed is set to the value at
 * which it does nothing; one that is allowed but moves the picture (rotation, position, shake,
 * gate weave) is then covered by the EDGE FILL:
 *
 *   BLACK      BENDR's own blanking: uncovered raster is black (what FREE always does)
 *   OVERSCAN   zoom in just enough that the moved picture still covers the raster
 *   MIRROR     BENDR's mirror edge mode: uncovered raster reflects the picture
 *   WRAP       BENDR's tile edge mode: uncovered raster repeats the picture
 *   CLAMP      scale the transform back until it no longer uncovers the raster
 *
 * Distinctions kept on purpose: rotating the CONTENT (kaleidoscope rotation, feedback rotation)
 * is internal and never touched; rotating the WHOLE source frame (srcRot) is outer geometry.
 * Scanline TEXTURE (master scanlines, the scan processor's line displacement) is internal; the
 * scan processor's perspective, tilt and collapse float the raster on black and are outer.
 */
import { clampParam, defaultOf } from '../bendr/params';
import type { ParamMap } from '../bendr/types';
import type { EdgeFill, FrameFeature, FrameMode, FrameOverride, FrameSettings } from './types';

export interface FeatureDef {
  id: FrameFeature;
  label: string;
  tip: string;
  /** channel parameters set to their neutral value when the feature is off */
  ch?: Record<string, number>;
  /** master parameters set to their neutral value when the feature is off */
  m?: Record<string, number>;
  /** allowed by default in PROTECTED / STRICT */
  protected: boolean;
  strict: boolean;
  /** a movement of the whole picture that the edge fill can cover when allowed */
  motion?: boolean;
}

export const FRAME_FEATURES: FeatureDef[] = [
  { id: 'perspective', label: 'PERSPECTIVE', tip: 'The scan processor drawing its raster in perspective (scanPersp): the picture becomes a plane floating on black.', ch: { scanPersp: 0 }, protected: false, strict: false },
  { id: 'rasterPerspective', label: 'RASTER PERSPECTIVE', tip: 'Tilting the scan processor raster towards or away from the viewer (scanTiltX, scanTiltY).', ch: { scanTiltX: 0, scanTiltY: 0 }, protected: false, strict: false },
  { id: 'scanTilt', label: 'SCAN PROCESSOR TILT', tip: 'Skew, S-curve, wobble, Lissajous and collapse of the scan processor raster, which pull its edges in from the frame. The line displacement itself (the scan texture) stays.', ch: { scanSkew: 0, scanCurve: 0, scanWobAmt: 0, scanLissa: 0, scanCollapse: 0 }, protected: false, strict: false },
  { id: 'frameRotation', label: 'FRAME ROTATION', tip: 'Rotating the whole source frame (srcRot). Rotation of the content inside the frame (kaleidoscope, feedback) is internal and always allowed.', ch: { srcRot: 0 }, protected: true, strict: true, motion: true },
  { id: 'frameSkew', label: 'OUTER IMAGE SKEW', tip: 'Feedback shear applied to the whole frame (fbShearX, fbShearY) when it pulls the picture off its edges.', ch: { fbShearX: 0, fbShearY: 0 }, protected: true, strict: false },
  { id: 'framePosition', label: 'FRAME POSITION', tip: 'Moving the source frame (srcX, srcY), including media framing offsets.', ch: { srcX: 0, srcY: 0 }, protected: true, strict: true, motion: true },
  { id: 'frameZoomOut', label: 'FRAME ZOOM-OUT', tip: 'Shrinking the source frame below full size (srcZoom below zero), which shows blanking round it.', protected: false, strict: false },
  { id: 'crtCurvature', label: 'CRT CURVATURE', tip: 'Barrel curvature of the tube and high-voltage sag (curvature, hvSag).', m: { curvature: 0, hvSag: 0 }, protected: false, strict: false },
  { id: 'roundedCorners', label: 'ROUNDED CORNERS', tip: 'The rounded mask of the picture tube (cornerRound).', m: { cornerRound: 0 }, protected: false, strict: false },
  { id: 'bezel', label: 'BEZEL', tip: 'The monitor bezel drawn round the picture (bezel). BENDR has no separate monitor housing: the bezel is it.', m: { bezel: 0 }, protected: true, strict: false },
  { id: 'glassReflections', label: 'GLASS REFLECTIONS', tip: 'Reflections and smudges on the glass in front of the picture (glassRefl, lensSmudge).', m: { glassRefl: 0, lensSmudge: 0 }, protected: true, strict: false },
  { id: 'letterbox', label: 'LETTERBOXING', tip: 'Black bars top and bottom (letterbox).', m: { letterbox: 0 }, protected: false, strict: false },
  { id: 'pillarbox', label: 'PILLARBOXING', tip: 'Black bars left and right (pillarbox).', m: { pillarbox: 0 }, protected: false, strict: false },
  { id: 'vignette', label: 'VIGNETTE', tip: 'Darkening towards the edges (vignette).', m: { vignette: 0 }, protected: true, strict: false },
  { id: 'gateWeave', label: 'GATE WEAVE', tip: 'Film gate weave: the whole frame drifting in the projector (gateWeave).', m: { gateWeave: 0 }, protected: true, strict: true, motion: true },
  { id: 'lensDistortion', label: 'LENS DISTORTION', tip: 'Barrel or pincushion distortion of the lens (lensDist), which pulls the corners in.', m: { lensDist: 0 }, protected: false, strict: false },
  { id: 'edgeMasking', label: 'EDGE MASKING', tip: 'Tape edge damage that darkens the top and bottom of the frame (edgeDmg).', ch: { edgeDmg: 0 }, protected: true, strict: false },
  { id: 'displayFurniture', label: 'OVERSCAN / DISPLAY FURNITURE', tip: 'Safe-area guides and the deck on-screen display drawn over the picture (safeArea, osdShow).', m: { safeArea: 0, osdShow: 0 }, protected: true, strict: false },
  { id: 'outerDisplacement', label: 'OUTER FRAME DISPLACEMENT', tip: 'Shake: the whole frame jumping about (shake).', protected: true, strict: true, motion: true },
  { id: 'rollingShutter', label: 'ROLLING SHUTTER SKEW', tip: 'Rows of the whole frame sliding sideways (rollShutter).', m: { rollShutter: 0 }, protected: false, strict: false },
];

export const FEATURE_BY_ID: Record<string, FeatureDef> = Object.fromEntries(FRAME_FEATURES.map((f) => [f.id, f]));

export const FRAME_MODES: { id: FrameMode; label: string; tip: string }[] = [
  { id: 'free', label: 'FREE', tip: 'Everything as generated: the picture may float, tilt, curve and show its edges.' },
  { id: 'protected', label: 'PROTECTED', tip: 'The picture always fills the frame. Feedback, glitch, colour damage, scanlines and every internal effect still run; perspective, curvature and zoom-out are switched off and movements are covered by the edge fill.' },
  { id: 'strict', label: 'STRICT', tip: 'A clean boundary: as PROTECTED, and also no vignette, bezel, glass, edge damage or display furniture.' },
];

export const EDGE_FILLS: { id: EdgeFill; label: string; tip: string }[] = [
  { id: 'overscan', label: 'OVERSCAN', tip: 'Zoom in just enough that a moved, rotated or shaken picture still covers the frame.' },
  { id: 'mirror', label: 'MIRROR', tip: 'Uncovered raster reflects the picture back (BENDR edge mode MIRROR).' },
  { id: 'wrap', label: 'WRAP', tip: 'Uncovered raster repeats the picture (BENDR edge mode TILE).' },
  { id: 'clamp', label: 'CLAMP', tip: 'Scale movements back until they no longer uncover the frame.' },
  { id: 'black', label: 'BLACK', tip: 'Leave uncovered raster black (BENDR blanking).' },
];

export function defaultFrame(mode: FrameMode): FrameSettings {
  return { mode, allow: {}, edgeFill: mode === 'free' ? 'black' : 'overscan' };
}

/** Is a feature allowed under these settings? */
export function allowed(s: FrameSettings, f: FrameFeature): boolean {
  if (s.mode === 'free') return true;
  const v = s.allow[f];
  if (typeof v === 'boolean') return v;
  const d = FEATURE_BY_ID[f]!;
  return s.mode === 'strict' ? d.strict : d.protected;
}

/** Global settings, then the scene's override, then the shot's. */
export function resolveFrame(global: FrameSettings, scene?: FrameOverride | null, shot?: FrameOverride | null): FrameSettings {
  let out: FrameSettings = { mode: global.mode, allow: { ...global.allow }, edgeFill: global.edgeFill };
  for (const o of [scene, shot]) {
    if (!o) continue;
    if (o.mode && o.mode !== out.mode) out = { mode: o.mode, allow: {}, edgeFill: out.mode === 'free' && o.mode !== 'free' ? 'overscan' : out.edgeFill };
    if (o.allow) Object.assign(out.allow, o.allow);
    if (o.edgeFill) out.edgeFill = o.edgeFill;
  }
  return out;
}

export const EDGE_MODE: Record<EdgeFill, number> = { black: 0, overscan: 0, clamp: 0, mirror: 2, wrap: 1 };

/**
 * The magnification and the largest offset that keep a transformed source covering the raster,
 * following BENDR's frame stage exactly (frameXf then fitSample):
 *   q = R(srcRot * pi) (uv - 0.5) / 8^srcZoom - 1.5 (srcX, srcY) + shake;  then the aspect fit
 * scales one axis by the source/raster aspect ratio; the raster is covered while |q| <= 0.5.
 */
export interface Cover {
  rot: number;
  zoom: number;
  x: number;
  y: number;
  shake: number;
  /** source aspect / raster aspect */
  aspect: number;
}

function needOn(c: Cover): { fx: number; fy: number; ex: number; ey: number } {
  const a = c.rot * Math.PI;
  const k = 0.5 * (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a)));
  const m = Math.pow(8, c.zoom);
  const sh = 0.09 * Math.max(0, c.shake);
  const fx = c.aspect < 1 ? 1 / c.aspect : 1;
  const fy = c.aspect > 1 ? c.aspect : 1;
  // half-extent of the sampled region in source space, per axis
  const ex = (k / m + Math.abs(c.x) * 1.5 + sh) * fx;
  const ey = (k / m + Math.abs(c.y) * 1.5 + sh) * fy;
  return { fx, fy, ex, ey };
}

export function covers(c: Cover): boolean {
  const n = needOn(c);
  return n.ex <= 0.5 + 1e-4 && n.ey <= 0.5 + 1e-4;
}

/** OVERSCAN: the smallest srcZoom >= the given one that covers (offsets reined in if no zoom can). */
export function overscan(c: Cover): Cover {
  const out = { ...c };
  const a = c.rot * Math.PI;
  const k = 0.5 * (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a)));
  const sh = 0.09 * Math.max(0, c.shake);
  const fx = c.aspect < 1 ? 1 / c.aspect : 1;
  const fy = c.aspect > 1 ? c.aspect : 1;
  // offsets must leave room for at least a sliver of picture: at most 70% of the half frame
  const room = (f: number) => 0.5 / f;
  const lim = (o: number, f: number) => {
    const max = Math.max(0, (room(f) * 0.7 - sh) / 1.5);
    return Math.max(-max, Math.min(max, o));
  };
  out.x = lim(c.x, fx);
  out.y = lim(c.y, fy);
  const need = Math.max(k / Math.max(1e-3, room(fx) - Math.abs(out.x) * 1.5 - sh), k / Math.max(1e-3, room(fy) - Math.abs(out.y) * 1.5 - sh));
  const zNeed = Math.log(need) / Math.log(8);
  out.zoom = Math.min(1, Math.max(c.zoom, zNeed));
  return out;
}

/** CLAMP: keep the zoom (but never below the size that fills the frame) and scale movements back. */
export function clampCover(c: Cover): Cover {
  const fx = c.aspect < 1 ? 1 / c.aspect : 1;
  const fy = c.aspect > 1 ? c.aspect : 1;
  const zFill = Math.log(Math.max(fx, fy)) / Math.log(8);
  const base = { ...c, zoom: Math.max(c.zoom, zFill, 0) };
  if (covers(base)) return base;
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (covers({ ...base, rot: c.rot * mid, x: c.x * mid, y: c.y * mid, shake: c.shake * mid })) lo = mid;
    else hi = mid;
  }
  return { ...base, rot: c.rot * lo, x: c.x * lo, y: c.y * lo, shake: c.shake * lo };
}

/**
 * Apply frame settings to one channel's parameters (in place). `aspect` is the source's
 * aspect over the raster's (1 for generated sources).
 */
export function protectChannel(p: ParamMap, s: FrameSettings, aspect: number): void {
  if (s.mode === 'free') return;
  for (const f of FRAME_FEATURES) {
    if (!f.ch || allowed(s, f.id)) continue;
    for (const k in f.ch) p[k] = f.ch[k]!;
  }
  if (!allowed(s, 'outerDisplacement')) p.shake = 0;
  if (!allowed(s, 'frameZoomOut') && (p.srcZoom ?? 0) < 0) p.srcZoom = 0;
  // the scan processor's raster is cut from black: with any of its outer geometry still on, a
  // raster that has collapsed is not a frame. Its scan texture survives on a full raster.
  const c: Cover = { rot: p.srcRot ?? 0, zoom: p.srcZoom ?? 0, x: p.srcX ?? 0, y: p.srcY ?? 0, shake: p.shake ?? 0, aspect };
  if (covers(c)) return;
  let out: Cover | null = null;
  if (s.edgeFill === 'overscan') out = overscan(c);
  else if (s.edgeFill === 'clamp') out = clampCover(c);
  if (!out) return; // black: as allowed; mirror / wrap: BENDR's edge mode fills it
  p.srcRot = clampParam('srcRot', out.rot);
  p.srcZoom = clampParam('srcZoom', out.zoom);
  p.srcX = clampParam('srcX', out.x);
  p.srcY = clampParam('srcY', out.y);
  p.shake = clampParam('shake', out.shake);
}

/** Apply frame settings to the master parameters (in place). */
export function protectMaster(m: ParamMap, s: FrameSettings): void {
  if (s.mode === 'free') return;
  for (const f of FRAME_FEATURES) {
    if (!f.m || allowed(s, f.id)) continue;
    for (const k in f.m) m[k] = f.m[k]!;
  }
  // lens distortion, where allowed, only ever bulges outward under protection (barrel pulls
  // the corners in and shows blanking at any amount)
  if (!allowed(s, 'lensDistortion') && (m.lensDist ?? 0) !== 0) m.lensDist = 0;
}

/** Which of a shot's own parameters the settings change (for the window's report). */
export function frameChanges(before: ParamMap, after: ParamMap): string[] {
  const out: string[] = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[k] ?? defaultOf(k), b = after[k] ?? defaultOf(k);
    if (Math.abs(a - b) > 1e-6) out.push(k);
  }
  return out;
}
