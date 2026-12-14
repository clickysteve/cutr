/**
 * BREED: two parents (shots or Fridge items), BALANCE, MUTATION and the categories to inherit,
 * an offspring preview rendered by BENDR, then BREED / AGAIN / STORE (to the Fridge) / APPLY (to
 * the selected shot, one undo step). Parents are copies: breeding never changes them.
 */
import type { App } from '../app/app';
import { shotTreatment } from '../control/apply';
import { BREED_CATEGORIES, breed, DEFAULT_BREED, type BreedParent, type BreedSettings, type Offspring } from '../control/breed';
import { cloneTreatment } from '../control/colour';
import type { Fridge, FridgeItem } from '../fridge/fridge';
import { trialThumb } from '../fridge/grab';
import { newId } from '../util/rng';
import { el } from './dom';
import { check, heading, slider } from './kit';
import { Button } from './widgets';
import type { Workspace } from './workspace';

export function breedWindow(ws: Workspace, app: App, fridge: Fridge) {
  const win = ws.add({ id: 'breed', title: 'BREED', x: 420, y: 80, w: 372, h: 392, closable: true, open: false });
  const b = win.body;
  const parents: { A: BreedParent | null; B: BreedParent | null } = { A: null, B: null };
  const s: BreedSettings = structuredClone(DEFAULT_BREED);
  let child: Offspring | null = null;
  let busy = false;

  const fromShot = (): BreedParent | null => {
    const id = [...app.selection.shots][0] ?? app.shotAt(app.preview.time);
    const ts = app.timeline.shots.find((x) => x.baseId === id);
    if (!ts) return null;
    const t = Math.min(ts.shot.end - 1e-3, Math.max(ts.shot.start, app.preview.time));
    return { name: `SHOT ${ts.index + 1}`, shot: structuredClone(app.project.scenes.flatMap((sc) => sc.shots).find((x) => x.id === id)!), treatment: cloneTreatment(shotTreatment(app.timeline, ts, t)) };
  };

  heading(b, 6, 4, 360, 'PARENTS');
  const slot = (k: 'A' | 'B', y: number) => {
    el('div', 'label', b, [8, y + 3], k);
    const name = el('div', 'label small', b, [24, y + 3, 150], 'NONE');
    new Button(b, [180, y, 90, 15], 'THIS SHOT', { tip: `Use the selected shot (or the one at the playhead) as parent ${k}.`, onPress: () => { const p = fromShot(); if (!p) return app.say('Select a shot first.'); parents[k] = p; refresh(); } });
    new Button(b, [274, y, 90, 15], 'FROM FRIDGE', { tip: `Use the item selected in the Fridge as parent ${k}.`, onPress: () => void pickFridge(k) });
    return name;
  };
  const nameA = slot('A', 18);
  const nameB = slot('B', 36);
  let fridgeSel: () => FridgeItem | null = () => null;
  async function pickFridge(k: 'A' | 'B'): Promise<void> {
    const it = fridgeSel();
    if (!it) return app.say('Select an item in THE FRIDGE first (VIEW > THE FRIDGE).');
    setParent(k, it);
  }
  function setParent(k: 'A' | 'B', it: FridgeItem): void {
    const sh = it.shots?.[0];
    if (!sh) return app.say('That Fridge item has no shot to breed from (patches and stills cannot breed).');
    parents[k] = { name: it.name, shot: structuredClone(sh), treatment: it.treatment ? cloneTreatment(it.treatment) : null };
    if (!win.open) win.show();
    refresh();
  }

  heading(b, 6, 58, 360, 'GENES');
  const sliders = [
    slider(b, 6, 74, 360, { label: 'BALANCE', tip: '0: all parent A. 1: all parent B. In between: a mix.', min: 0, max: 1, neutral: 0.5, lw: 70, get: () => s.balance, set: (v, f) => { s.balance = v; if (f) void make(false); } }),
    slider(b, 6, 92, 360, { label: 'MUTATION', tip: 'Extra variation on top of the parents\' genes.', min: 0, max: 1, neutral: 0, lw: 70, get: () => s.mutation, set: (v, f) => { s.mutation = v; if (f) void make(false); } }),
  ];
  const checks = BREED_CATEGORIES.map((c, i) => check(b, 8 + (i % 3) * 120, 112 + Math.floor(i / 3) * 15, 116, c.label, `${c.tip} Unticked: from parent A only.`, () => s.categories[c.id], (v) => { s.categories[c.id] = v; void make(false); }));

  heading(b, 6, 146, 360, 'OFFSPRING');
  const img = el('img', '', b, [8, 162, 192, 108]) as HTMLImageElement;
  img.alt = 'Offspring preview';
  img.style.background = '#000';
  img.style.border = '1px solid var(--ink)';
  const report = el('div', 'note', b, [206, 162, 160, 108]);
  const bb = (i: number, t: string, tip: string, f: () => void) => new Button(b, [8 + i * 90, 276, 86, 16], t, { tip, onPress: f });
  bb(0, 'BREED', 'Make the offspring from the parents and settings.', () => void make(false));
  bb(1, 'AGAIN', 'Another offspring from the same parents (a new seed).', () => void make(true));
  bb(2, 'STORE', 'Keep the offspring in the Fridge.', () => void store());
  bb(3, 'APPLY', 'Put the offspring on the selected shot (one undo step; the shot counts as a hand edit).', () => apply());
  const note = el('div', 'note', b, [8, 298, 356, 60], 'Deterministic: the same parents and settings give the same child. The parents are never changed. Director Rules shape the child; Frame Control applies to it like everything else.');
  void note;

  async function make(again: boolean): Promise<void> {
    if (!parents.A || !parents.B) return void refresh();
    if (again) s.seed = (s.seed % 999_999) + 1;
    child = breed(parents.A, parents.B, s, app.controls.rulesGenerate === false ? null : app.controls.rules);
    refresh();
    if (busy) return;
    busy = true;
    try {
      const url = await trialThumb(app, [child.shot], child.treatment);
      if (url) img.src = url;
      img.style.visibility = url ? 'visible' : 'hidden';
    } finally {
      busy = false;
    }
  }

  async function store(): Promise<void> {
    if (!child || !parents.A || !parents.B) return app.say('BREED first.');
    const dur = child.shot.end - child.shot.start;
    const it: FridgeItem = {
      id: newId('f'), kind: 'bred', name: `${parents.A.name} x ${parents.B.name}`.slice(0, 80), tags: ['BRED'], favourite: false,
      created: Date.now(), modified: Date.now(), origin: { project: app.project.name, seed: s.seed }, duration: dur,
      shots: [{ ...structuredClone(child.shot), id: newId('s'), start: 0, end: dur }], treatment: child.treatment, media: app.project.media.filter((m) => child!.shot.source.kind === 'media' && child!.shot.source.mediaId === m.id).map((m) => structuredClone(m)),
      thumb: img.src.startsWith('data:') ? img.src : undefined, version: 1,
    };
    await fridge.keepMedia(it.media, app.library.store);
    await fridge.put(it);
    app.say(`${it.name} is in the Fridge.`);
  }

  function apply(): void {
    if (!child) return app.say('BREED first.');
    const id = [...app.selection.shots][0] ?? app.shotAt(app.preview.time);
    if (!id) return app.say('Select the shot to put the offspring on.');
    const k = child.shot;
    const next = { ...app.project, scenes: app.project.scenes.map((sc) => ({ ...sc, shots: sc.shots.map((x) => (x.id === id ? { ...x, look: structuredClone(k.look), source: structuredClone(k.source), automation: structuredClone(k.automation), transition: structuredClone(k.transition), clock: k.clock, patch: undefined, edited: true } : x)) })) };
    if (next.controls) {
      const c = structuredClone(next.controls);
      if (child.treatment) c.colour.shots[id] = cloneTreatment(child.treatment);
      c.seeds.breed = (c.seeds.breed ?? 0) + 1;
      next.controls = c;
    }
    app.commit(next, 'breed');
    app.say('Offspring applied. Undo puts the shot back.');
  }

  function refresh(): void {
    nameA.textContent = parents.A?.name ?? 'NONE';
    nameB.textContent = parents.B?.name ?? 'NONE';
    for (const x of sliders) x.update();
    for (const c of checks) c.update();
    if (!parents.A || !parents.B) {
      report.textContent = 'Choose two parents: a shot on the timeline or an item in the Fridge.';
      return;
    }
    report.textContent = child ? `SEED ${s.seed}\n` + BREED_CATEGORIES.map((c) => `${c.label}: ${child!.report[c.id]}`).join('\n') + `\nINGREDIENTS: ${child.shot.look.ingredients.join(' ').toUpperCase()}` : 'Press BREED.';
  }
  report.style.whiteSpace = 'pre-line';
  refresh();
  return { win, setParent, setParentFromShot: (k: 'A' | 'B') => { const p = fromShot(); if (!p) return app.say('Select a shot first.'); parents[k] = p; refresh(); }, setFridgeSource: (f: () => FridgeItem | null) => (fridgeSel = f), show: () => { win.show(); refresh(); } };
}
