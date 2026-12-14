import { describe, expect, it } from 'vitest';
import { BI, frameToGuard, gradeFinish, gradeToTreatment, guardToFrame, sourceSpec, specToSource, treatmentToGrade } from '../src/bendr/interchange';
import { COLOUR_PERSONALITIES, CORRECTIONS, DAMAGES, neutralTreatment, randomTreatment, toFinish, type Finish } from '../src/control/colour';
import type { ColourTreatment, FrameSettings } from '../src/control/types';
import { hashBlob } from '../src/media/store';
import { newProject } from '../src/project/create';
import { Rng } from '../src/util/rng';

/** The two finishing passes agree: same uniforms within float noise (hue modulo whole turns). */
function same(a: Finish | null, b: Finish | null, what: string) {
  if (!a || !b) {
    expect(b, what).toBe(a);
    return;
  }
  const near = (x: number, y: number, k: string) => expect(Math.abs(x - y), `${what}: ${k} ${x} vs ${y}`).toBeLessThan(1e-6);
  for (const k of ['exposure', 'black', 'white', 'contrast', 'bright', 'gamma', 'sat', 'vib', 'swapAmt', 'iso', 'isoAmt', 'falseCol', 'thresh', 'gradMap', 'palMethod', 'palAmt', 'ditherAmt', 'palN'] as const) near(a[k], b[k], k);
  if (a.swapAmt > 0) near(a.swap, b.swap, 'swap');
  if (a.palMethod > 0) {
    near(a.palSmooth, b.palSmooth, 'palSmooth');
    expect(b.pal.length, what + ': palette').toBe(a.pal.length);
    a.pal.forEach((v, i) => near(v, b.pal[i]!, 'pal' + i));
  }
  if (a.palMethod === 4 || a.ditherAmt > 0) near(a.ditherKind, b.ditherKind, 'ditherKind');
  for (let i = 0; i < 3; i++) {
    near(a.gain[i]!, b.gain[i]!, 'gain' + i);
    near(a.spot[i]!, b.spot[i]!, 'spot' + i);
  }
  const dh = a.hue - b.hue;
  near(dh - Math.round(dh), 0, 'hue');
}

const PAL = ['#ff0055', '#00e0ff', '#ffe600', '#2b00ff', '#111111'];

describe('Colour Lab through BENDR GRADE', () => {
  it('a neutral treatment is a neutral grade (nothing drawn)', () => {
    expect(gradeFinish(treatmentToGrade(neutralTreatment()).master, [])).toBeNull();
    expect(gradeFinish(treatmentToGrade(null).master, [])).toBeNull();
  });

  it('every correction alone gives the same uniforms', () => {
    for (const c of CORRECTIONS) for (const v of [c.min, (c.min + c.neutral) / 2, (c.max + c.neutral) / 2, c.max]) {
      const t: ColourTreatment = { correct: { [c.id]: v }, damage: {}, amount: 1 };
      const g = treatmentToGrade(t);
      same(toFinish(t), gradeFinish(g.master, g.palette), `${c.id}=${v}`);
    }
  });

  it('every damage alone (with swap, isolate, spot) gives the same uniforms', () => {
    for (const d of DAMAGES) for (const v of [0.3, 1]) {
      const t: ColourTreatment = { correct: {}, damage: { [d.id]: v }, amount: 1, swap: 5, isolate: 2, spot: 0.3 };
      const g = treatmentToGrade(t);
      same(toFinish(t), gradeFinish(g.master, g.palette), `${d.id}=${v}`);
    }
  });

  it('palettes: every method, dither kind and restriction', () => {
    for (const method of ['guide', 'map', 'restrict', 'dither', 'tint'] as const) for (const dither of ['bayer2', 'bayer4', 'bayer8', 'noise'] as const) {
      const t: ColourTreatment = { correct: { saturation: 1.3 }, damage: { dither: 0.4 }, amount: 0.8, palette: { colours: PAL, strength: 0.7, method, smooth: 0.6, dither } };
      const g = treatmentToGrade(t);
      same(toFinish(t), gradeFinish(g.master, g.palette), `${method}/${dither}`);
    }
    const r: ColourTreatment = { correct: {}, damage: { paletteRestrict: 0.9 }, amount: 1 };
    const g = treatmentToGrade(r);
    same(toFinish(r), gradeFinish(g.master, g.palette), 'restrict with no palette');
  });

  it('personalities, random treatments, amounts and hue cycling all agree', () => {
    for (const p of COLOUR_PERSONALITIES) {
      const g = treatmentToGrade(p.treatment, 0.37);
      same(toFinish(p.treatment, 0.37), gradeFinish(g.master, g.palette), p.id);
    }
    const r = new Rng(7);
    for (let i = 0; i < 300; i++) {
      const t = randomTreatment(r, { palette: i % 2 ? PAL : null, damage: r.range(0, 1) });
      t.amount = r.range(0, 1);
      const off = r.range(-3, 3);
      const g = treatmentToGrade(t, off);
      same(toFinish(t, off), gradeFinish(g.master, g.palette), 'random ' + i);
    }
  });

  it('every mapped control is inside the BENDR control range', () => {
    const r = new Rng(11);
    for (let i = 0; i < 200; i++) {
      const g = treatmentToGrade(randomTreatment(r, { palette: PAL, damage: 1 }), r.range(-5, 5));
      for (const k in g.master) expect(k in BI.GRADE_NEUTRAL, k).toBe(true);
      expect(g.master.gradeHue).toBeGreaterThanOrEqual(-0.5);
      expect(g.master.gradeHue).toBeLessThanOrEqual(0.5);
    }
  });

  it('a grade returned from BENDR comes back as a treatment that looks the same', () => {
    const r = new Rng(3);
    for (let i = 0; i < 100; i++) {
      const t = randomTreatment(r, { palette: PAL, damage: 1 });
      const g = treatmentToGrade(t);
      const back = gradeToTreatment(g.master, g.palette);
      same(toFinish(t), back ? toFinish(back) : null, 'round trip ' + i);
    }
  });
});

describe('Frame Control through BENDR FRAME GUARD', () => {
  it('modes, features and edge fill survive both ways', () => {
    const fs: FrameSettings = { mode: 'protected', allow: { frameRotation: true, vignette: false }, edgeFill: 'mirror' };
    const g = frameToGuard(fs);
    expect(g).toEqual({ mode: 'protected', edge: 'mirror', allow: { frameRotation: true, vignette: false } });
    expect(guardToFrame(g)).toEqual(fs);
    expect(BI.guardParse(BI.guardString(g))).toEqual(g);
    expect(frameToGuard({ mode: 'free', allow: {}, edgeFill: 'black' }).mode).toBe('free');
  });
});

describe('sources and media', () => {
  it('shot sources become BENDR source specs and come back', () => {
    const p = newProject();
    p.media.push({ id: 'm1', kind: 'video', name: 'a.mp4', hash: 'abc', hashMode: 'full', bytes: 10, mime: 'video/mp4', duration: 10, in: 0, scale: 1, x: 0, y: 0, rotation: 0 } as never);
    const v = sourceSpec(p, { kind: 'media', mediaId: 'm1', in: 2, speed: 1, reverse: false, freeze: false }, 0, 1.5);
    expect(BI.sourceNormalize(v)).toEqual({ kind: 'file', media: 'abc', in: 3.5, speed: 1 });
    expect(specToSource(p, v)).toMatchObject({ kind: 'media', mediaId: 'm1', in: 3.5, speed: 1 });
    const s = sourceSpec(p, { kind: 'synth', shape: 2, wave: 1, col: 3, gen: {} }, 4);
    expect(BI.sourceNormalize(s)).toEqual({ kind: 'synth', gen: { shape: 2, wave: 1, col: 3 }, clock: 4 });
    expect(specToSource(p, s)).toMatchObject({ kind: 'synth', shape: 2, wave: 1, col: 3 });
    expect(specToSource(p, { kind: 'file', media: 'nothere' })).toBeNull();
  });

  it('CUTR and BENDR hash media the same way, so a file is the same file in both', async () => {
    const small = new Blob([new Uint8Array(1000).map((_, i) => i * 7)]);
    expect((await BI.contentHash(small)).hash).toBe((await hashBlob(small)).id);
  });
});

describe('FRAME GUARD protects exactly as Frame Control does', () => {
  it('random parameters, modes, features and edge fills', async () => {
    const { protectChannel, protectMaster, FRAME_FEATURES } = await import('../src/control/frame');
    const { clampParam, PARAM } = await import('../src/bendr/params');
    const r = new Rng(5);
    const chIds = [...new Set(FRAME_FEATURES.flatMap((f) => Object.keys(f.ch ?? {})).concat(['srcRot', 'srcZoom', 'srcX', 'srcY', 'shake']))];
    const mIds = [...new Set(FRAME_FEATURES.flatMap((f) => Object.keys(f.m ?? {})).concat(['lensDist']))];
    const rnd = (id: string) => { const d = PARAM[id]!; return d.min + r.next() * (d.max - d.min); };
    for (let i = 0; i < 400; i++) {
      const fs: FrameSettings = { mode: r.pick(['free', 'protected', 'strict'] as const), allow: {}, edgeFill: r.pick(['overscan', 'mirror', 'wrap', 'clamp', 'black'] as const) };
      for (const f of FRAME_FEATURES) if (r.chance(0.3)) (fs.allow as Record<string, boolean>)[f.id] = r.chance(0.5);
      const p: Record<string, number> = {};
      for (const id of chIds) if (r.chance(0.7)) p[id] = rnd(id);
      const m: Record<string, number> = {};
      for (const id of mIds) if (r.chance(0.7)) m[id] = rnd(id);
      const aspect = r.range(0.5, 2);
      const a = { ...p }, b = { ...p }, am = { ...m }, bm = { ...m };
      protectChannel(a, fs, aspect);
      BI.guardChannel(b, frameToGuard(fs), aspect, clampParam);
      protectMaster(am, fs);
      BI.guardMaster(bm, frameToGuard(fs));
      expect(b, 'channel ' + i).toEqual(a);
      expect(bm, 'master ' + i).toEqual(am);
      expect(BI.guardEdgeMode(frameToGuard(fs)), 'edge ' + i).toBe(fs.mode === 'free' ? 0 : ({ black: 0, overscan: 0, clamp: 0, mirror: 2, wrap: 1 } as const)[fs.edgeFill]);
    }
  });
});
