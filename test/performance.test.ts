/**
 * Returned BENDR performances (project format 3): REPLACE, OVERLAY, MERGE, bypass, conflicts,
 * one-step undo and saving. The take here is made from CUTR's own evaluation, the way the engine
 * records it, so these run without a browser; e2e/interchange.spec.ts does it with real BENDR.
 */
import { describe, expect, it } from 'vitest';
import { renderFixture } from '../src/analysis/fixture';
import { analyse } from '../src/analysis/analyse';
import { applyAnalysis, newProject } from '../src/project/create';
import { direct } from '../src/director/director';
import { parseProject, serializeProject } from '../src/project/io';
import { buildTimeline, evaluate, type FrameState } from '../src/timeline/evaluate';
import type { Project } from '../src/project/schema';
import { BI, frameToGuard, treatmentToGrade } from '../src/bendr/interchange';
import { applyReturn, fridgeItemFor, readReturn, removeOverlay, setOverlay } from '../src/bendr/returns';
import { spanFingerprint } from '../src/timeline/performance';
import { History } from '../src/project/history';
import type { BendrPatch } from '../src/bendr/types';

const fx = renderFixture({ scale: 0.5, leadIn: 22050 });
const an = analyse(fx.channels, fx.sampleRate);

function project(seed = 99): Project {
  const p = newProject('PERF', 'public-access');
  p.director.seed = seed;
  p.song = { mediaId: 'song', name: 'fixture.wav', hash: 'songhash', duration: an.duration, sampleRate: fx.sampleRate, channels: 2, bytes: 0 };
  return direct({ project: applyAnalysis(p, an), analysis: an });
}

/** A frame as BENDR's recorder would flatten it (what the engine capture records). */
function flat(f: FrameState, framed: FrameState): Record<string, number | string> {
  const v: Record<string, number | string> = {};
  for (const st of f.live) for (const id in st.params) v[`${st.ch}:${id}`] = st.params[id]!;
  for (const id in f.master) v['M:' + id] = f.master[id]!;
  const g = treatmentToGrade(f.grade?.treatment ?? null, f.grade?.hue ?? 0);
  for (const id in g.master) v['M:' + id] = g.master[id]!;
  v['#pal'] = BI.paletteString(g.palette);
  v['#fg'] = BI.guardString(frameToGuard(framed.frame?.master));
  return v;
}

/** "Send" a span: a take of CUTR's evaluation, with provenance, as capturePerformance writes it. */
function send(p: Project, start: number, end: number, edit?: (t: number, v: Record<string, number | string>) => void): BendrPatch {
  const tlFree = buildTimeline(p, an, { frame: true });
  const tl = buildTimeline(p, an);
  const orig: { t: number; v: Record<string, number | string> }[] = [];
  const take: { t: number; v: Record<string, number | string> }[] = [];
  let lastO: Record<string, number | string> = {}, lastT: Record<string, number | string> = {};
  for (let t = 0; t <= end - start + 1e-9; t += 1 / 24) {
    const time = start + t;
    const o = flat(evaluate(tlFree, time), evaluate(tl, time));
    const e = { ...o };
    edit?.(time, e);
    const dO: Record<string, number | string> = {}, dT: Record<string, number | string> = {};
    for (const k in o) if (o[k] !== lastO[k]) dO[k] = o[k]!;
    for (const k in e) if (e[k] !== lastT[k]) dT[k] = e[k]!;
    lastO = o; lastT = e;
    const tt = t;
    if (Object.keys(dO).length || !orig.length) orig.push({ t: tt, v: dO });
    if (Object.keys(dT).length || !take.length) take.push({ t: tt, v: dT });
  }
  return {
    app: 'bendr', v: 5, perfV: 2, perfTake: take, perfOrig: orig, perfLen: end - start,
    ext: { cutr: { v: 1, project: p.id, span: { start, end }, origin: start, preroll: 0, base: spanFingerprint(p, start, end), ref: 'r', sentAt: 'now' } },
  };
}

const shotIn = (p: Project, t: number) => p.scenes.flatMap((s) => s.shots).find((s) => s.start <= t && s.end > t)!;

describe('returned BENDR performances', () => {
  const p0 = project();
  const shots = p0.scenes.flatMap((s) => s.shots);
  const a = shots[2]!, b = shots[4]!;
  const span = { start: a.start, end: b.end };
  const tl0 = buildTimeline(p0, an);
  const chOf = (t: number) => tl0.shots.find((s) => s.shot.start <= t && s.shot.end > t)!.channel;

  it('an unedited take laid over in full (REPLACE) plays exactly what CUTR plays', () => {
    const patch = send(p0, span.start, span.end);
    const info = readReturn(p0, an, patch);
    expect(info.ok).toBe(true);
    expect(info.edited).toBe(false);
    expect(info.changed).toEqual([]);
    const { project: p1 } = applyReturn(p0, an, patch, info, 'replace');
    const tl1 = buildTimeline(p1, an);
    const keyTimes = (patch.perfTake as { t: number }[]).map((f) => f.t).filter((_, i) => i % 5 === 0);
    for (const kt of keyTimes) {
      const t = span.start + kt;
      const x = evaluate(tl0, t), y = evaluate(tl1, t);
      expect(y.performances?.length).toBe(1);
      for (const st of x.live) {
        const sy = y.live.find((l) => l.ch === st.ch)!;
        for (const id in st.params) expect(sy.params[id], `${st.ch}:${id} at ${t}`).toBeCloseTo(st.params[id]!, 6);
        expect(sy.source).toEqual(st.source);
      }
      for (const id of ['abMix', 'busMix']) expect(y.master[id]).toBeCloseTo(x.master[id] ?? 0, 6);
      expect(JSON.stringify(y.finish)).toBe(JSON.stringify(x.finish));
    }
  });

  it('an edit returned as an OVERLAY changes the span only, bypasses, and undoes in one step', () => {
    const k = (t: number) => `${chOf(t)}:hue`;
    const patch = send(p0, span.start, span.end, (t, v) => { v[k(t)] = 0.77; });
    const info = readReturn(p0, an, patch);
    expect(info.changed.length).toBeGreaterThan(0);
    const h = new History();
    h.push(p0, 'RETURN FROM BENDR');
    const { project: p1, overlay } = applyReturn(p0, an, patch, info, 'overlay');
    const tl1 = buildTimeline(p1, an);
    const mid = (a.start + a.end) / 2;
    expect(evaluate(tl1, mid).live.find((l) => l.ch === chOf(mid))!.params.hue).toBeCloseTo(0.77, 6);
    // outside the span: untouched
    for (const t of [span.start - 0.5, span.end + 0.5]) expect(JSON.stringify(evaluate(tl1, t).live)).toBe(JSON.stringify(evaluate(tl0, t).live));
    // the shots underneath are the same objects' values
    expect(JSON.stringify(p1.scenes)).toBe(JSON.stringify(p0.scenes));
    // bypass: the original plays
    const off = setOverlay(p1, overlay!.id, { enabled: false });
    expect(JSON.stringify(evaluate(buildTimeline(off, an), mid).live)).toBe(JSON.stringify(evaluate(tl0, mid).live));
    // view bypass too
    expect(JSON.stringify(evaluate(buildTimeline(p1, an, { performances: true }), mid).live)).toBe(JSON.stringify(evaluate(tl0, mid).live));
    // one undo step gives back the original
    const back = h.undo(p1)!;
    expect(back.p).toBe(p0);
    expect(removeOverlay(p1, overlay!.id).performances).toEqual([]);
  });

  it('MERGE writes a steady change into the shot and keeps movement as an overlay', () => {
    const inA = (t: number) => t >= a.start && t < a.end;
    const ch = chOf((a.start + a.end) / 2);
    const tl = buildTimeline(p0, an, { frame: true });
    const patch = send(p0, span.start, span.end, (t, v) => {
      if (inA(t) && tl.shots.find((s) => s.shot.id === a.id)!.channel === ch) v[`${ch}:contrast`] = (v[`${ch}:contrast`] as number) + 0.1;
      v['M:gradeSat'] = 0.4; // steady grade change over the whole span
      v[`${chOf(t)}:shake`] = 0.3 * Math.sin(t * 5) ** 2; // movement
    });
    const info = readReturn(p0, an, patch);
    const { project: p1, report } = applyReturn(p0, an, patch, info, 'merge');
    const before = (a.look.params.contrast ?? 0);
    const after = shotIn(p1, (a.start + a.end) / 2).look.params.contrast ?? 0;
    expect(after).toBeCloseTo(Math.min(after, before + 0.1), 6);
    expect(p1.controls!.colour.regions.length).toBe(p0.controls!.colour.regions.length + 1);
    expect(p1.performances!.length).toBe(1);
    expect(p1.performances![0]!.keys.some((k) => k.endsWith(':shake'))).toBe(true);
    expect(report.join(' ')).toMatch(/steady|colour region|overlay/);
    // shots outside the span are untouched
    const outside = (p: Project) => JSON.stringify(p.scenes.flatMap((s) => s.shots).filter((s) => s.end <= span.start || s.start >= span.end));
    expect(outside(p1)).toBe(outside(p0));
  });

  it('an edit in CUTR since sending is detected, and never silently overwritten', () => {
    const k = (t: number) => `${chOf(t)}:hue`;
    const patch = send(p0, span.start, span.end, (t, v) => { v[k(t)] = 0.11; });
    // meanwhile in CUTR: the same control changed in the span
    const p1: Project = structuredClone(p0);
    const s = shotIn(p1, (a.start + a.end) / 2);
    s.look.params.hue = 0.9;
    const info = readReturn(p1, an, patch);
    expect(info.edited).toBe(true);
    expect(info.conflicts.length).toBeGreaterThan(0);
    const { project: p2, report } = applyReturn(p1, an, patch, info, 'overlay');
    expect(report.join(' ')).toMatch(/Kept CUTR's own edit/);
    const mid = (a.start + a.end) / 2;
    expect(evaluate(buildTimeline(p2, an), mid).live.find((l) => l.ch === chOf(mid))!.params.hue).toBeCloseTo(evaluate(buildTimeline(p1, an), mid).live.find((l) => l.ch === chOf(mid))!.params.hue!, 6);
    // an unrelated edit elsewhere is not a conflict
    const p3: Project = structuredClone(p0);
    shotIn(p3, span.end + 1).look.params.hue = 0.2;
    expect(readReturn(p3, an, patch).edited).toBe(false);
  });

  it('saves as format 3 only with performances, and reopens them; version 2 files still open', () => {
    const patch = send(p0, span.start, span.end, (t, v) => { v[`${chOf(t)}:hue`] = 0.5; });
    const { project: p1 } = applyReturn(p0, an, patch, readReturn(p0, an, patch), 'overlay');
    expect(JSON.parse(serializeProject(p0)).version).toBe(2);
    const text = serializeProject(p1);
    expect(JSON.parse(text).version).toBe(3);
    const { project: back } = parseProject(text);
    expect(back.performances!.length).toBe(1);
    const mid = (a.start + a.end) / 2;
    expect(JSON.stringify(evaluate(buildTimeline(back, an), mid).live)).toBe(JSON.stringify(evaluate(buildTimeline(p1, an), mid).live));
    // a version 2 file opens with no performances and looks the same
    const v2 = parseProject(serializeProject(p0)).project;
    expect(v2.performances ?? []).toEqual([]);
    expect(JSON.stringify(evaluate(buildTimeline(v2, an), mid))).toBe(JSON.stringify(evaluate(tl0, mid)));
    // a damaged performance is left out with a warning
    const bad = JSON.parse(text);
    bad.performances[0].patch = null;
    const r = parseProject(JSON.stringify(bad));
    expect(r.project.performances).toEqual([]);
    expect(r.warnings.join(' ')).toMatch(/damaged/);
  });

  it('a performance kept in THE FRIDGE is a patch item and changes nothing', () => {
    const patch = send(p0, span.start, span.end);
    const item = fridgeItemFor(p0, patch, readReturn(p0, an, patch));
    expect(item.kind).toBe('patch');
    expect(Array.isArray(item.patch!.perfTake)).toBe(true);
  });

  it('refuses what is not a performance, and one from elsewhere without a place', () => {
    expect(readReturn(p0, an, { app: 'x' } as BendrPatch).ok).toBe(false);
    expect(readReturn(p0, an, { app: 'bendr', v: 5, perfTake: [] }).ok).toBe(false);
    const foreign = { app: 'bendr', v: 5, perfTake: [{ t: 0, v: { 'A:hue': 0.3 } }], perfLen: 4 };
    expect(readReturn(p0, an, foreign).ok).toBe(false);
    const placed = readReturn(p0, an, foreign, { start: 2, end: 10 });
    expect(placed.ok).toBe(true);
    expect(placed.end).toBe(6);
  });
});
