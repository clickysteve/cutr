/**
 * The creative-control layer (project format 2): migration, Frame Control, colour, palettes,
 * the colour lane, Director Rules, holds, rerolls, breeding and The Fridge's filter.
 * The browser tests (e2e/features.spec.ts, e2e/control.spec.ts) check the rendered picture.
 */
import { describe, expect, it } from 'vitest';
import { renderFixture } from '../src/analysis/fixture';
import { analyse } from '../src/analysis/analyse';
import { applyAnalysis, newProject } from '../src/project/create';
import { direct } from '../src/director/director';
import { runCommand } from '../src/director/commands';
import { isColourParam } from '../src/director/reroll';
import { parseProject, serializeProject } from '../src/project/io';
import { buildTimeline, evaluate } from '../src/timeline/evaluate';
import type { Project, Shot } from '../src/project/schema';
import { allowed, covers, defaultFrame, protectChannel, resolveFrame } from '../src/control/frame';
import { compose, finishColour, finishIsNeutral, neutralTreatment, toFinish, COLOUR_PERSONALITIES } from '../src/control/colour';
import { extractPalette, hexToRgb, DEFAULT_EXTRACT } from '../src/control/palette';
import { applyTemplate, evaluateLane, newLane, TEMPLATES } from '../src/control/choreo';
import { anythingGoes, availableIngredients, FAMILIES, RULE_PRESETS } from '../src/control/rules';
import { normaliseHolds } from '../src/control/hold';
import { breed, DEFAULT_BREED } from '../src/control/breed';
import { filterItems, type FridgeItem } from '../src/fridge/fridge';
import { INGREDIENTS } from '../src/director/ingredients';

const fx = renderFixture({ scale: 0.5, leadIn: 22050 });
const an = analyse(fx.channels, fx.sampleRate);

function project(seed = 1234): Project {
  const p = newProject('TEST', 'public-access');
  p.director.seed = seed;
  p.song = { mediaId: 'song', name: 'fixture.wav', hash: 'x', duration: an.duration, sampleRate: fx.sampleRate, channels: 2, bytes: 0 };
  return applyAnalysis(p, an);
}
const directed = (seed = 1234) => direct({ project: project(seed), analysis: an });
const shots = (p: Project): Shot[] => p.scenes.flatMap((s) => s.shots);

describe('project format 2', () => {
  it('new projects are PROTECTED; version 1 files open FREE with nothing else, and save as 2', () => {
    const p = directed();
    expect(p.version).toBe(2);
    expect(p.controls!.frame.mode).toBe('protected');
    const v1 = JSON.parse(serializeProject(p));
    v1.version = 1;
    delete v1.controls;
    const { project: back, warnings } = parseProject(JSON.stringify(v1));
    expect(back.version).toBe(2);
    expect(back.controls!.frame.mode).toBe('free');
    expect(back.controls!.colour.master).toBeNull();
    expect(back.controls!.holds).toEqual([]);
    expect(back.controls!.rules).toEqual(anythingGoes());
    expect(warnings.join(' ')).toMatch(/version 1/);
    // FREE over a version 1 project changes no frame parameter: it renders as it did
    const tl = buildTimeline(back, an);
    const bare = buildTimeline({ ...back, controls: undefined }, an);
    for (const t of [3, 17.5, 40]) {
      const a = evaluate(tl, t), b = evaluate(bare, t);
      expect(JSON.stringify(a.live)).toBe(JSON.stringify(b.live));
      expect(a.finish).toBeNull();
    }
  });

  it('every control survives a save and reopen exactly', () => {
    const p = directed();
    const c = p.controls!;
    const s0 = shots(p)[0]!.id;
    c.frame = { mode: 'strict', allow: { vignette: true }, edgeFill: 'mirror' };
    c.frameShots[s0] = { mode: 'free' };
    c.colour.master = { correct: { saturation: 0.3, warmth: 0.2 }, damage: { posterise: 0.4 }, amount: 0.8, palette: { colours: ['#112233', '#ddeeff'], method: 'dither', strength: 0.7, dither: 'bayer8', smooth: 0.5 } };
    c.colour.lane = applyTemplate(newLane(), 'chorus-colour', { tempo: buildTimeline(p, an).tempo, analysis: an, sections: p.sections, duration: an.duration, reducedFlashing: true });
    c.palettes = [{ id: 'pal1', name: 'SEA', colours: ['#003344', '#22aacc'], locked: [true, false] }];
    c.rules = RULE_PRESETS.find((r) => r.name === 'NO CRT')!;
    c.rulesExisting = true;
    c.holds = [{ id: 'h1', shotId: s0, start: 1, end: 9, behaviour: 'loop', runout: 'pingpong', protect: true }];
    c.seeds = { colour: 3, fx: 1, cut: 0, source: 2, breed: 5 };
    c.ingredients = [{ id: 'i1', name: 'FRIDGE LOOK', look: shots(p)[1]!.look, weight: 1.5 }];
    const again = parseProject(serializeProject(p)).project;
    expect(again.controls).toEqual(p.controls);
  });

  it('nonsense inside controls is dropped or clamped, not trusted', () => {
    const p = JSON.parse(serializeProject(directed()));
    p.controls.frame.mode = 'sideways';
    p.controls.colour.master = { correct: { saturation: 99, bogus: 1 }, damage: {}, amount: 7 };
    p.controls.holds = [{ id: 'x', start: 'soon' }];
    const back = parseProject(JSON.stringify(p)).project.controls!;
    expect(['free', 'protected', 'strict']).toContain(back.frame.mode);
    expect(back.colour.master!.correct.saturation).toBeLessThanOrEqual(2.5);
    expect('bogus' in back.colour.master!.correct).toBe(false);
    expect(back.colour.master!.amount).toBeLessThanOrEqual(1);
    expect(back.holds).toEqual([]);
  });
});

describe('Frame Control', () => {
  it('modes, per-feature switches and scene/shot overrides', () => {
    const free = defaultFrame('free'), prot = defaultFrame('protected'), strict = defaultFrame('strict');
    expect(allowed(free, 'crtCurvature')).toBe(true);
    expect(allowed(prot, 'crtCurvature')).toBe(false);
    expect(allowed(strict, 'vignette')).toBe(false);
    expect(allowed({ ...prot, allow: { crtCurvature: true } }, 'crtCurvature')).toBe(true);
    const r = resolveFrame(prot, { edgeFill: 'wrap' }, { mode: 'free' });
    expect(r.mode).toBe('free');
    expect(resolveFrame(prot, { edgeFill: 'wrap' }).edgeFill).toBe('wrap');
    expect(resolveFrame(free, null, { mode: 'strict' }).edgeFill).toBe('overscan');
  });

  it('PROTECTED with OVERSCAN keeps a rotated, zoomed-out source covering the raster; FREE leaves it', () => {
    const p = { srcRot: 0.12, srcZoom: -0.4, srcX: 0.05, srcY: -0.03, shake: 0.2 };
    const free = { ...p };
    protectChannel(free, defaultFrame('free'), 1);
    expect(free).toEqual(p);
    const q: Record<string, number> = { ...p };
    protectChannel(q, { ...defaultFrame('protected'), allow: { frameRotation: true } }, 1);
    expect(covers({ rot: q.srcRot!, zoom: q.srcZoom!, x: q.srcX!, y: q.srcY!, shake: q.shake!, aspect: 1 })).toBe(true);
    expect(q.srcRot).toBeCloseTo(0.12); // rotation was allowed, so it stays; the zoom fills the frame
  });
});

describe('Colour Lab', () => {
  it('saturation 0 is grey, neutral is no pass at all, scopes compose', () => {
    expect(toFinish(neutralTreatment())).toBeNull();
    const mono = toFinish({ correct: { saturation: 0 }, damage: {}, amount: 1, palette: null })!;
    const [r, g, b] = finishColour(mono, [0.9, 0.2, 0.1]);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(1e-3);
    const half = toFinish({ correct: { saturation: 0 }, damage: {}, amount: 0.5, palette: null })!;
    expect(finishIsNeutral(half)).toBe(false);
    const c = compose([{ correct: { saturation: 0.5 }, damage: {}, amount: 1, palette: null }, { correct: { saturation: 2 }, damage: {}, amount: 1, palette: null }]);
    expect(c.correct.saturation).toBeCloseTo(1);
  });

  it('there are fifteen distinct colour personalities', () => {
    expect(COLOUR_PERSONALITIES.length).toBe(15);
    expect(new Set(COLOUR_PERSONALITIES.map((p) => JSON.stringify(p.treatment))).size).toBe(15);
  });
});

describe('palette from image', () => {
  const quad = (): Uint8ClampedArray => {
    const cols = ['#e01818', '#18c030', '#2040e0', '#f0d020'].map(hexToRgb);
    const px = new Uint8ClampedArray(64 * 64 * 4);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const c = cols[(y < 32 ? 0 : 2) + (x < 32 ? 0 : 1)]!;
      const o = (y * 64 + x) * 4;
      px[o] = c[0] * 255; px[o + 1] = c[1] * 255; px[o + 2] = c[2] * 255; px[o + 3] = 255;
    }
    return px;
  };
  it('finds the colours of a four-colour picture, the same every time', () => {
    const a = extractPalette(quad(), { ...DEFAULT_EXTRACT, size: 4 });
    expect(a.sort()).toEqual(['#18c030', '#2040e0', '#e01818', '#f0d020'].sort());
    expect(extractPalette(quad(), { ...DEFAULT_EXTRACT, size: 4 }).sort()).toEqual(a);
  });
  it('gives every size asked for', () => {
    for (const size of [2, 3, 5, 8, 16, 32]) expect(extractPalette(quad(), { ...DEFAULT_EXTRACT, size }).length).toBeLessThanOrEqual(size);
    expect(extractPalette(quad(), { ...DEFAULT_EXTRACT, size: 2 }).length).toBe(2);
  });
});

describe('colour lane', () => {
  it('every template evaluates without sudden jumps', () => {
    const p = directed();
    const tl = buildTimeline(p, an);
    const cx = { tempo: tl.tempo, analysis: an, sections: p.sections, duration: an.duration, reducedFlashing: true };
    for (const tpl of TEMPLATES) {
      const lane = applyTemplate(newLane(), tpl.id, cx);
      let prev: number | null = null, jump = 0;
      for (let t = 0; t < an.duration; t += 1 / 30) {
        const e = evaluateLane(lane, t, cx);
        const f = toFinish(e.treatment ?? neutralTreatment(), e.hue);
        const sat = (f?.sat ?? 1) * e.satMul;
        if (prev !== null) jump = Math.max(jump, Math.abs(sat - prev));
        prev = sat;
      }
      expect(jump, tpl.id).toBeLessThan(0.08); // per frame at 30 fps: never a flash
    }
  });
});

describe('Director Rules', () => {
  it('ALL OFF still directs a clean video', () => {
    const p = project();
    for (const f of FAMILIES) p.controls!.rules.levels[f.id] = 'off';
    expect(availableIngredients(p.controls!.rules, INGREDIENTS.map((i) => i.id))).toEqual([]);
    const d = direct({ project: p, analysis: an });
    expect(shots(d).length).toBeGreaterThan(5);
    for (const s of shots(d)) expect(s.look.ingredients).toEqual([]);
  });
  it('NO CRT keeps CRT ingredients out of a new arrangement', () => {
    const p = project();
    p.controls!.rules = RULE_PRESETS.find((r) => r.name === 'NO CRT')!;
    const allowedIds = new Set(availableIngredients(p.controls!.rules, INGREDIENTS.map((i) => i.id)));
    const d = direct({ project: p, analysis: an });
    for (const s of shots(d)) for (const i of s.look.ingredients) expect(allowedIds.has(i)).toBe(true);
  });
});

describe('rerolls', () => {
  const strip = (s: Shot) => ({ ...s, source: JSON.parse(JSON.stringify(s.source, (k, v: unknown) => (['genHue', 'genSpread', 'genSat'].includes(k) ? undefined : v))) as Shot['source'] });
  it('each changes only its domain, keeps locked shots, and repeats exactly', () => {
    const p = directed();
    p.scenes[1]!.locked = true;
    const locked = JSON.stringify(p.scenes[1]);
    const fxr = runCommand('reroll-fx', p, an);
    expect(JSON.stringify(fxr.scenes[1])).toBe(locked);
    expect(JSON.stringify(runCommand('reroll-fx', p, an))).toBe(JSON.stringify(fxr));
    shots(fxr).forEach((s, i) => {
      const o = shots(p)[i]!;
      expect([s.start, s.end, JSON.stringify(s.source), JSON.stringify(s.transition)]).toEqual([o.start, o.end, JSON.stringify(o.source), JSON.stringify(o.transition)]);
      for (const k of Object.keys({ ...s.look.params, ...o.look.params }).filter(isColourParam)) expect(s.look.params[k]).toBe(o.look.params[k]);
    });
    const src = runCommand('reroll-source', p, an);
    shots(src).forEach((s, i) => expect(JSON.stringify(s.look)).toBe(JSON.stringify(shots(p)[i]!.look)));
    const col = runCommand('reroll-colour', p, an);
    shots(col).forEach((s, i) => expect([s.start, JSON.stringify(strip(s).source), JSON.stringify(s.automation)]).toEqual([shots(p)[i]!.start, JSON.stringify(strip(shots(p)[i]!).source), JSON.stringify(shots(p)[i]!.automation)]));
    const cut = runCommand('reroll-cut', p, an);
    expect(JSON.stringify(cut.scenes[1])).toBe(locked);
    for (const sc of cut.scenes) expect(sc.shots[sc.shots.length - 1]!.end).toBeCloseTo(sc.end, 6);
    // the counters are separate
    expect(fxr.controls!.seeds).toMatchObject({ fx: 1, colour: 0, cut: 0, source: 0 });
  });
});

describe('breeding', () => {
  it('is deterministic and never changes the parents', () => {
    const p = directed();
    const [a, b] = [shots(p)[1]!, shots(p)[6]!];
    const A = { name: 'A', shot: structuredClone(a), treatment: null }, B = { name: 'B', shot: structuredClone(b), treatment: null };
    const before = JSON.stringify([A, B]);
    const x = breed(A, B, DEFAULT_BREED, null), y = breed(A, B, DEFAULT_BREED, null);
    expect(JSON.stringify(x)).toBe(JSON.stringify(y));
    expect(JSON.stringify([A, B])).toBe(before);
    expect(JSON.stringify(breed(A, B, { ...DEFAULT_BREED, seed: 2 }, null).shot.look)).not.toBe(JSON.stringify(x.shot.look));
    // balance 0, no mutation, everything from A: the child's look is A's
    const pureA = breed(A, B, { ...DEFAULT_BREED, balance: 0, mutation: 0 }, null);
    expect(pureA.shot.look.params).toEqual(A.shot.look.params);
  });
});

describe('holds and the Fridge', () => {
  it('overlapping holds never stack', () => {
    const h = (id: string, start: number, end: number) => ({ id, shotId: 's', start, end, behaviour: 'continue' as const, runout: 'loop' as const, protect: true });
    const n = normaliseHolds([h('b', 4, 12), h('a', 0, 6), h('c', 5, 8)]);
    expect(n.map((x) => [x.id, x.start, x.end])).toEqual([['a', 0, 6], ['b', 6, 12]]);
  });
  it('searches names and tags, and filters kinds and favourites', () => {
    const it0 = (id: string, kind: FridgeItem['kind'], name: string, tags: string[], favourite = false) => ({ id, kind, name, tags, favourite, created: 0, modified: 0, origin: {}, media: [], version: 1 }) as FridgeItem;
    const items = [it0('1', 'shot', 'SHOT 4 VHS', ['vhs']), it0('2', 'still', 'STILL 12S', ['red'], true), it0('3', 'patch', 'PATCH', ['vhs', 'crt'])];
    expect(filterItems(items, { text: 'vhs' }).map((i) => i.id)).toEqual(['1', '3']);
    expect(filterItems(items, { kind: 'fav' }).map((i) => i.id)).toEqual(['2']);
    expect(filterItems(items, { kind: 'patch' }).map((i) => i.id)).toEqual(['3']);
  });
});
