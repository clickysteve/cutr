import { describe, expect, it } from 'vitest';
import { renderFixture } from '../src/analysis/fixture';
import { analyse } from '../src/analysis/analyse';
import { applyAnalysis, newProject } from '../src/project/create';
import { direct, allShots, MAX_FLASHES_PER_SECOND, minShotLength } from '../src/director/director';
import { runCommand } from '../src/director/commands';
import { BUILT_IN, parsePersonality } from '../src/director/personalities';
import { INGREDIENTS, TREATMENTS } from '../src/director/ingredients';
import { PARAM } from '../src/bendr/params';
import { Rng } from '../src/util/rng';
import { buildTimeline, evaluate, SHOT_CHANNELS } from '../src/timeline/evaluate';
import { parseProject, serializeProject } from '../src/project/io';
import { deleteShot, moveCut, splitShot } from '../src/timeline/edit';
import type { Project } from '../src/project/schema';

const fx = renderFixture({ scale: 0.5, leadIn: 22050 });
const an = analyse(fx.channels, fx.sampleRate);

function project(personality = 'public-access', seed = 1234): Project {
  const p = newProject('TEST', personality);
  p.director.seed = seed;
  p.song = { mediaId: 'song', name: 'fixture.wav', hash: 'x', duration: an.duration, sampleRate: fx.sampleRate, channels: 2, bytes: 0 };
  return applyAnalysis(p, an);
}

const ctx = (p: Project) => ({ project: p, analysis: an });

function checkTiling(p: Project) {
  for (const sc of p.scenes) {
    expect(sc.shots.length).toBeGreaterThan(0);
    expect(sc.shots[0]!.start).toBeCloseTo(sc.start, 6);
    expect(sc.shots.at(-1)!.end).toBeCloseTo(sc.end, 6);
    for (let i = 1; i < sc.shots.length; i++) expect(sc.shots[i]!.start).toBeCloseTo(sc.shots[i - 1]!.end, 6);
  }
  for (let i = 1; i < p.scenes.length; i++) expect(p.scenes[i]!.start).toBeCloseTo(p.scenes[i - 1]!.end, 6);
}

describe('ingredients and personalities use real BENDR parameters', () => {
  it('every ingredient parameter exists, is a channel parameter and is in range', () => {
    const r = new Rng(7);
    for (const ing of INGREDIENTS) {
      for (const s of [0, 0.5, 1]) {
        const res = ing.make({ strength: s, motion: 1, colour: 1, decay: 1, hue: 0.9 }, r);
        for (const [id, v] of Object.entries(res.params)) {
          const p = PARAM[id];
          expect(p, `${ing.id}.${id}`).toBeTruthy();
          expect(p!.master, `${ing.id}.${id} is master`).toBe(false);
          expect(v, `${ing.id}.${id}=${v}`).toBeGreaterThanOrEqual(p!.min);
          expect(v, `${ing.id}.${id}=${v}`).toBeLessThanOrEqual(p!.max);
        }
      }
    }
  });
  it('every treatment parameter is a master parameter in range', () => {
    const r = new Rng(3);
    for (const t of TREATMENTS) {
      for (const [id, v] of Object.entries(t.make(1, r))) {
        expect(PARAM[id]?.master, `${t.id}.${id}`).toBe(true);
        expect(v).toBeGreaterThanOrEqual(PARAM[id]!.min);
        expect(v).toBeLessThanOrEqual(PARAM[id]!.max);
      }
    }
  });
  it('personalities reference known ingredients and treatments and survive a JSON round trip', () => {
    expect(BUILT_IN.length).toBe(12);
    const ings = new Set(INGREDIENTS.map((i) => i.id));
    const trs = new Set(TREATMENTS.map((t) => t.id));
    for (const p of BUILT_IN) {
      for (const id of Object.keys(p.ingredients)) expect(ings.has(id), `${p.id}: ${id}`).toBe(true);
      for (const id of Object.keys(p.treatments)) expect(trs.has(id), `${p.id}: ${id}`).toBe(true);
      expect(p.shapes.length).toBe(12);
      const back = parsePersonality(JSON.parse(JSON.stringify(p)));
      expect(back.controls).toEqual(p.controls);
      expect(back.ingredients).toEqual(p.ingredients);
    }
  });
});

describe('DIRECT', () => {
  const p0 = project();
  const p1 = direct(ctx(p0));

  it('makes one scene per section, tiling the song with shots', () => {
    expect(p1.scenes.length).toBe(p0.sections.length);
    checkTiling(p1);
    expect(allShots(p1).length).toBeGreaterThan(8);
  });
  it('is deterministic for the same inputs and seed', () => {
    const again = direct(ctx(project()));
    expect(again.scenes).toEqual(p1.scenes);
    expect(again.titles).toEqual(p1.titles);
  });
  it('gives a different arrangement for a different seed', () => {
    const other = direct(ctx(project('public-access', 999)));
    expect(JSON.stringify(other.scenes)).not.toEqual(JSON.stringify(p1.scenes));
  });
  it('respects the minimum shot length and reduced flashing limits', () => {
    const min = minShotLength(p1);
    expect(min).toBeGreaterThanOrEqual(1 / MAX_FLASHES_PER_SECOND);
    for (const { shot } of allShots(p1)) expect(shot.end - shot.start).toBeGreaterThanOrEqual(min - 1e-6);
    for (const id of BUILT_IN.map((b) => b.id)) {
      const q = direct(ctx(project(id, 42)));
      const flashes = q.scenes.flatMap((s) => s.events).filter((e) => e.kind === 'flash' || e.kind === 'strobe' || e.kind === 'invert');
      expect(flashes.some((e) => e.kind === 'strobe')).toBe(false);
      for (const e of flashes) expect(flashes.filter((f) => f.time >= e.time && f.time < e.time + 1).length).toBeLessThanOrEqual(MAX_FLASHES_PER_SECOND);
    }
  });
  it('cuts on the beat grid when SYNC is high', () => {
    const p = project('machine-music', 5);
    p.director.controls.sync = 0.95;
    p.director.controls.chaos = 0.1;
    const q = direct(ctx(p));
    const beat = 60 / 120;
    const drops = an.drops.map((d) => d.time);
    for (const { shot } of allShots(q)) {
      const sectionStart = q.sections.some((s) => Math.abs(s.start - shot.start) < 1e-6);
      if (sectionStart || drops.some((d) => Math.abs(d - shot.start) < 1e-6)) continue;
      const k = (shot.start - p.tempo.offset) / beat;
      expect(Math.abs(k * 2 - Math.round(k * 2)), `shot at ${shot.start}`).toBeLessThan(0.01);
    }
  });
  it('cuts on the drop', () => {
    const drop = an.drops.find((d) => Math.abs(d.time - 49) < 0.6)!;
    expect(drop).toBeTruthy();
    expect(allShots(p1).some(({ shot }) => Math.abs(shot.start - drop.time) < 0.6)).toBe(true);
  });
  it('gives repeated sections related looks', () => {
    const groups = new Map<string, string[][]>();
    p1.scenes.forEach((sc, i) => {
      const g = p1.sections[i]!.group;
      groups.set(g, [...(groups.get(g) ?? []), sc.look.ingredients]);
    });
    const repeated = [...groups.values()].find((v) => v.length > 1)!;
    expect(repeated).toBeTruthy();
    const shared = repeated[0]!.filter((x) => repeated[1]!.includes(x));
    expect(shared.length).toBeGreaterThan(0);
  });
  it('every personality generates valid shots at control extremes', () => {
    for (const per of BUILT_IN) {
      for (const v of [0, 1]) {
        const p = project(per.id, 77);
        for (const k of Object.keys(p.director.controls) as (keyof typeof p.director.controls)[]) p.director.controls[k] = v;
        const q = direct(ctx(p));
        checkTiling(q);
        for (const { shot } of allShots(q)) {
          for (const [id, val] of Object.entries(shot.look.params)) {
            expect(Number.isFinite(val), `${per.id} ${id}`).toBe(true);
            expect(PARAM[id], `${per.id} unknown ${id}`).toBeTruthy();
          }
        }
      }
    }
  });
});

describe('selective regeneration and locks', () => {
  const base = direct(ctx(project('feedback-loop', 31)));
  const shots = allShots(base);
  const target = shots[Math.floor(shots.length / 2)]!.shot;

  it('RETAKE changes only the selected shot', () => {
    const q = runCommand('retake', base, an, { shots: [target.id] });
    const a = allShots(base), b = allShots(q);
    expect(b.length).toBe(a.length);
    a.forEach(({ shot }, i) => {
      if (shot.id === target.id) {
        expect(b[i]!.shot.take).toBe(shot.take + 1);
        expect(JSON.stringify(b[i]!.shot)).not.toEqual(JSON.stringify(shot));
        expect(b[i]!.shot.start).toBe(shot.start);
        expect(b[i]!.shot.end).toBe(shot.end);
      } else expect(b[i]!.shot).toEqual(shot);
    });
  });
  it('RESHOOT changes only the selected scene', () => {
    const sc = base.scenes[2]!;
    const q = runCommand('reshoot', base, an, { scenes: [sc.id] });
    q.scenes.forEach((s, i) => {
      if (s.id === sc.id) expect(JSON.stringify(s)).not.toEqual(JSON.stringify(sc));
      else expect(s).toEqual(base.scenes[i]);
    });
    checkTiling(q);
  });
  it('locked scenes and shots survive REDIRECT, DIRECT and SURPRISE ME', () => {
    let q = runCommand('lock', base, an, { scenes: [base.scenes[1]!.id], shots: [target.id] });
    expect(q.scenes[1]!.locked).toBe(true);
    const lockedScene = q.scenes[1]!;
    for (const cmd of ['redirect', 'direct', 'surprise', 'remix', 'evolve', 'more'] as const) {
      const r = runCommand(cmd, q, an);
      expect(r.scenes[1], cmd).toEqual(lockedScene);
      const t = allShots(r).find(({ shot }) => shot.id === target.id);
      expect(t?.shot, cmd).toEqual({ ...target, locked: true });
      checkTiling(r);
    }
    q = runCommand('lock', q, an, { scenes: [base.scenes[1]!.id], shots: [target.id] });
    expect(q.scenes[1]!.locked).toBe(false);
  });
  it('DIRECT over a region leaves the rest alone', () => {
    const changed = runCommand('redirect', base, an);
    const region = { start: base.scenes[3]!.start + 0.1, end: base.scenes[3]!.end - 0.1 };
    const q = direct({ project: { ...base, director: changed.director }, analysis: an }, { region });
    q.scenes.forEach((s, i) => {
      if (i === 3) expect(JSON.stringify(s)).not.toEqual(JSON.stringify(base.scenes[3]));
      else expect(s).toEqual(base.scenes[i]);
    });
  });
  it('MUTATE keeps the edit and changes looks', () => {
    const q = runCommand('mutate', base, an);
    const a = allShots(base), b = allShots(q);
    expect(b.map((x) => [x.shot.start, x.shot.end])).toEqual(a.map((x) => [x.shot.start, x.shot.end]));
    expect(b.some((x, i) => JSON.stringify(x.shot.look) !== JSON.stringify(a[i]!.shot.look))).toBe(true);
  });
  it('REMIX keeps scene looks and re-cuts', () => {
    const q = runCommand('remix', base, an);
    q.scenes.forEach((s, i) => expect(s.look).toEqual(base.scenes[i]!.look));
    checkTiling(q);
  });
  it('MORE and LESS store the adjustment and rebuild', () => {
    const sc = base.scenes[2]!;
    const more = runCommand('more', base, an, { scenes: [sc.id] });
    expect(more.scenes[2]!.adjust).toBeCloseTo(1 / 3);
    const less = runCommand('less', more, an, { scenes: [sc.id] });
    expect(less.scenes[2]!.adjust).toBeCloseTo(0);
  });
});

describe('timeline evaluation', () => {
  const p = direct(ctx(project('public-access', 8)));
  const tl = buildTimeline(p, an);

  it('rotates shots over three channels and keeps bus 1 on the current shot', () => {
    tl.shots.forEach((s, i) => expect(s.channel).toBe(SHOT_CHANNELS[i % 3]));
    for (const ts of tl.shots.slice(0, 10)) {
      const mid = (ts.shot.start + ts.shot.end) / 2;
      const f = evaluate(tl, mid);
      expect(f.bus1[0]).toBe(ts.channel);
      expect(f.live[0]!.key).toBe(ts.shot.id);
    }
  });
  it('runs the fader through each transition and is 0 outside', () => {
    const withTr = tl.shots.filter((s) => s.shot.transition.duration > 0.2);
    expect(withTr.length).toBeGreaterThan(0);
    for (const ts of withTr.slice(0, 5)) {
      const d = ts.shot.transition.duration;
      const before = evaluate(tl, ts.onset - 0.01);
      expect(before.master.abMix).toBe(0);
      const midF = evaluate(tl, ts.onset + d / 2);
      expect(midF.master.abMix).toBeGreaterThan(0);
      expect(midF.master.abMix).toBeLessThan(1);
      expect(midF.live.map((l) => l.key)).toContain(ts.shot.id);
      const end = evaluate(tl, ts.shot.start + 0.001);
      expect(end.live[0]!.key).toBe(ts.shot.id);
      expect(end.master.abMix).toBe(0);
    }
  });
  it('keeps every automated parameter inside its range', () => {
    for (let t = 0; t < tl.duration; t += 0.37) {
      const f = evaluate(tl, t);
      for (const l of f.live) for (const [id, v] of Object.entries(l.params)) {
        const info = PARAM[id];
        if (!info) continue;
        expect(v, `${id} at ${t}`).toBeGreaterThanOrEqual(info.min);
        expect(v, `${id} at ${t}`).toBeLessThanOrEqual(info.max);
      }
    }
  });
  it('is stateless: the same time gives the same frame in any order', () => {
    const ts = [5.5, 40.2, 12.1, 5.5, 66.6, 40.2];
    const a = ts.map((t) => JSON.stringify(evaluate(tl, t)));
    expect(a[0]).toEqual(a[3]);
    expect(a[1]).toEqual(a[5]);
  });
  it('drives the title layer through the master fader', () => {
    const q = { ...p, titles: [{ id: 't', start: 10, end: 14, text: { body: 'HELLO' }, params: {}, mixModeM: 0, mixBlendM: 0, mixKeyM: 2, level: 1, fade: 0.5, locked: false, origin: 'user' as const }] };
    const tq = buildTimeline(q, an);
    expect(evaluate(tq, 9.9).master.busMix).toBe(0);
    expect(evaluate(tq, 10.25).master.busMix).toBeCloseTo(0.5, 2);
    expect(evaluate(tq, 12).master.busMix).toBe(1);
    const f = evaluate(tq, 12);
    expect(f.live.find((l) => l.ch === 'D')?.source).toEqual({ kind: 'text', text: { body: 'HELLO' } });
  });
});

describe('editing', () => {
  const p = direct(ctx(project('clean-cut', 4)));
  const s = allShots(p)[3]!.shot;
  it('split, move and delete keep the shots tiling', () => {
    const mid = (s.start + s.end) / 2;
    const a = splitShot(p, s.id, mid);
    expect(allShots(a).length).toBe(allShots(p).length + 1);
    checkTiling(a);
    const second = allShots(a).find(({ shot }) => Math.abs(shot.start - mid) < 1e-9)!.shot;
    const b = moveCut(a, second.id, mid + 0.1);
    checkTiling(b);
    const c = deleteShot(b, second.id);
    expect(allShots(c).length).toBe(allShots(p).length);
    checkTiling(c);
  });
  it('edited shots survive regeneration', () => {
    const a = splitShot(p, s.id, (s.start + s.end) / 2);
    const edited = allShots(a).filter(({ shot }) => shot.edited).map(({ shot }) => shot);
    const r = runCommand('redirect', a, an);
    for (const e of edited) expect(allShots(r).find(({ shot }) => shot.id === e.id)?.shot).toEqual(e);
    checkTiling(r);
  });
});

describe('project files', () => {
  it('round-trips through JSON', () => {
    const p = direct(ctx(project()));
    const { project: back, warnings } = parseProject(serializeProject(p));
    expect(warnings).toEqual([]);
    expect(back).toEqual(p);
  });
  it('refuses other files and newer versions', () => {
    expect(() => parseProject('{"format":"bendr"}')).toThrow();
    expect(() => parseProject('not json')).toThrow();
    expect(() => parseProject(JSON.stringify({ format: 'cutr', version: 99 }))).toThrow(/newer/);
  });
});

describe('free time', () => {
  it('directs a song with no beat grid', () => {
    const sr = 22050, n = sr * 40;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = 0.3 * Math.sin((2 * Math.PI * 110 * i) / sr) * (0.5 + 0.5 * Math.sin((2 * Math.PI * 0.05 * i) / sr));
    const a = analyse([x], sr);
    const p = applyAnalysis(newProject('DRONE', 'slow-cinema'), a);
    expect(p.tempo.mode).toBe('free');
    const q = direct({ project: p, analysis: a });
    checkTiling(q);
  });
});
