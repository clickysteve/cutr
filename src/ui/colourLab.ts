/**
 * COLOUR LAB: grade and damage the video's colour, for the master, a scene, a shot or the selected
 * region; colour personalities; palettes from images; the COLOUR lane. Everything here is a
 * non-destructive treatment over the generated video (src/control/colour.ts). The interface
 * palette (OPTIONS > THEME) is separate and never changed by anything in this window.
 */
import type { App } from '../app/app';
import { applyTemplate, newLane, snapKey, TEMPLATES } from '../control/choreo';
import {
  cloneTreatment, COLOUR_PERSONALITIES, CORRECTIONS, DAMAGES, ISOLATES, mutateTreatment, neutralTreatment, personalityTreatment,
  randomTreatment, swatch, SWAPS, type ColourPersonality,
} from '../control/colour';
import { parsePalette, parseTreatment } from '../control/defaults';
import { adjustPalette, DEFAULT_EXTRACT, PALETTE_SIZES, rgbToHex, type ExtractOptions, type PaletteCharacter } from '../control/palette';
import { decodeImage, extractInWorker } from '../control/paletteClient';
import type { ColourLane, ColourTreatment, Palette, PaletteMethod, ProjectControls } from '../control/types';
import { Rng, newId } from '../util/rng';
import { alertDialog, promptDialog } from './dialogs';
import { el, esc, setTip } from './dom';
import { chooseFiles, saveFile } from './files';
import { GemSelect } from './gemSelect';
import { check, fillSwatches, heading, seg, slider, swatches, type Slider } from './kit';
import { Button } from './widgets';
import type { Workspace } from './workspace';

export type ColourScope = 'master' | 'scene' | 'shot' | 'region';

const LS_PERS = 'cutr.colourPersonalities';
const LS_PAL = 'cutr.palettes';
const LS_STORE = 'cutr.colourStore';

function lsGet<T>(k: string, d: T): T {
  try {
    return (JSON.parse(localStorage.getItem(k) ?? 'null') as T) ?? d;
  } catch {
    return d;
  }
}
function lsSet(k: string, v: unknown): void {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* private mode */
  }
}

export function colourLab(ws: Workspace, app: App, screen: HTMLElement) {
  const TABS = ['CORRECT', 'DAMAGE', 'LOOKS', 'PALETTE', 'LANE'];
  const win = ws.add({ id: 'colour', title: 'COLOUR LAB', x: 470, y: 22, w: 404, h: 532, resizable: true, minW: 404, minH: 532, open: false, tabs: TABS, onTab: () => refresh() });
  let scope: ColourScope = 'master';
  let userPers: ColourPersonality[] = lsGet<ColourPersonality[]>(LS_PERS, []).flatMap((p) => {
    const t = parseTreatment(p?.treatment);
    return t && typeof p.name === 'string' ? [{ id: typeof p.id === 'string' ? p.id : newId('cp'), name: p.name, blurb: p.blurb ?? '', treatment: t }] : [];
  });

  /* ---------------------------------------------------------------- scope */
  const sceneId = () => [...app.selection.scenes][0] ?? app.timeline.shots.find((s) => app.preview.time >= s.shot.start && app.preview.time < s.shot.end)?.scene.id ?? null;
  const shotId = () => [...app.selection.shots][0] ?? app.shotAt(app.preview.time);
  function targetName(): string {
    if (scope === 'master') return 'THE WHOLE VIDEO';
    if (scope === 'scene') {
      const id = sceneId();
      const sc = app.project.scenes.find((s) => s.id === id);
      return sc ? `SCENE ${app.project.sections.find((x) => x.id === sc.sectionId)?.label ?? ''}` : 'NO SCENE';
    }
    if (scope === 'shot') {
      const id = shotId();
      const i = app.timeline.shots.findIndex((s) => s.baseId === id);
      return id ? `SHOT ${i + 1}` : 'NO SHOT';
    }
    const r = app.selection.region;
    return r ? `${r.start.toFixed(1)}-${r.end.toFixed(1)}S` : 'NO REGION (SHIFT-DRAG THE RULER)';
  }
  function getT(c: ProjectControls = app.controls): ColourTreatment | null {
    const col = c.colour;
    if (scope === 'master') return col.master;
    if (scope === 'scene') { const id = sceneId(); return id ? col.scenes[id] ?? null : null; }
    if (scope === 'shot') { const id = shotId(); return id ? col.shots[id] ?? null : null; }
    const r = app.selection.region;
    return r ? col.regions.find((x) => Math.abs(x.start - r.start) < 1e-3 && Math.abs(x.end - r.end) < 1e-3)?.treatment ?? null : null;
  }
  /** Write the treatment at the scope (null removes it). False when there is nothing to write to. */
  function putT(c: ProjectControls, t: ColourTreatment | null): boolean {
    const col = c.colour;
    if (scope === 'master') { col.master = t; return true; }
    if (scope === 'scene') { const id = sceneId(); if (!id) return false; if (t) col.scenes[id] = t; else delete col.scenes[id]; return true; }
    if (scope === 'shot') { const id = shotId(); if (!id) return false; if (t) col.shots[id] = t; else delete col.shots[id]; return true; }
    const r = app.selection.region;
    if (!r) return false;
    col.regions = col.regions.filter((x) => !(Math.abs(x.start - r.start) < 1e-3 && Math.abs(x.end - r.end) < 1e-3));
    if (t) col.regions.push({ id: newId('r'), start: r.start, end: r.end, treatment: t });
    return true;
  }
  /** Change the treatment at the scope. `label` null: part of a slider gesture. */
  function editT(label: string | null, f: (t: ColourTreatment) => ColourTreatment | void): void {
    const c = structuredClone(app.controls);
    const t = cloneTreatment(getT(c) ?? neutralTreatment());
    const out = f(t) ?? t;
    if (!putT(c, out)) {
      app.say(scope === 'region' ? 'Choose a region first: shift-drag on the timeline ruler.' : `Select a ${scope} first (or put the playhead on one).`);
      return;
    }
    app.setControls(c, label);
  }
  const gesture = (name: string, final: boolean, f: (t: ColourTreatment) => void) => {
    app.beginGesture(name);
    editT(null, f);
    if (final) app.endGesture();
  };

  /** The scope bar at the top of every pane. */
  const headers: (() => void)[] = [];
  function header(p: HTMLElement): void {
    const s = seg<ColourScope>(p, 6, 3, 220, 14, [
      { id: 'master', label: 'MASTER', tip: 'The whole video.' },
      { id: 'scene', label: 'SCENE', tip: 'The selected scene (or the one at the playhead).' },
      { id: 'shot', label: 'SHOT', tip: 'The selected shot (or the one at the playhead).' },
      { id: 'region', label: 'REGION', tip: 'The selected region (shift-drag the timeline ruler).' },
    ], () => scope, (v) => { scope = v; refresh(); });
    const name = el('div', 'label small', p, [232, 6, 166]);
    const bw = 47;
    const mk = (i: number, t: string, tip: string, f: () => void) => new Button(p, [6 + i * (bw + 2), 20, bw, 14], t, { tip, onPress: f });
    mk(0, 'APPLY', 'Copy this treatment to every selected shot (SHOT) or scene (SCENE).', applyToSelection);
    mk(1, 'RESET', 'Remove the treatment at this scope (back to the generated colour).', () => editT('reset colour', () => null as unknown as ColourTreatment));
    const by = mk(2, 'BYPASS', 'Turn all colour processing off (saved with the project, renders too). The treatments are kept.', () => {
      const c = structuredClone(app.controls);
      c.colour.bypass = !c.colour.bypass;
      app.setControls(c, c.colour.bypass ? 'bypass colour' : 'colour on');
    });
    const cmp = mk(3, 'COMPARE', 'Show the picture without colour processing while this is on (monitor only).', () => app.setBypass('colour', !app.bypass.colour));
    mk(4, 'RANDOM', 'A random treatment (respects the palette in use, if any).', () => editT('randomise colour', (t) => ({ ...randomTreatment(new Rng(Date.now() >>> 0), { palette: t.palette?.colours }), amount: t.amount })));
    mk(5, 'MUTATE', 'Nudge every number of the treatment a little.', () => editT('mutate colour', (t) => mutateTreatment(t, new Rng(Date.now() >>> 0), 0.35)));
    mk(6, 'STORE', 'Keep this treatment in the store (one slot, kept in this browser).', () => {
      lsSet(LS_STORE, getT() ?? neutralTreatment());
      app.say('Colour treatment stored. RECALL puts it on any scope.');
    });
    mk(7, 'RECALL', 'Put the stored treatment on this scope.', () => {
      const t = parseTreatment(lsGet(LS_STORE, null));
      if (!t) return app.say('Nothing stored yet: press STORE first.');
      editT('recall colour', () => t);
    });
    const amt = slider(p, 6, 38, 300, { label: 'AMOUNT', tip: 'How much of the treatment is applied: 0 is none, 1 all of it.', min: 0, max: 1, neutral: 1, get: () => getT()?.amount ?? 1, set: (v, f) => gesture('colour amount', f, (t) => (t.amount = v)), lw: 50 });
    const sw = swatches(p, [312, 38, 86, 14], []);
    setTip(sw, 'What the treatment does to a ring of colours (full colour, whatever the interface theme).');
    headers.push(() => {
      s.update();
      name.textContent = targetName();
      by.on = app.controls.colour.bypass;
      cmp.on = !!app.bypass.colour;
      amt.update();
      fillSwatches(sw, swatch(getT() ?? neutralTreatment(), 8));
    });
  }

  function applyToSelection(): void {
    const t = getT();
    if (!t) return app.say('There is no treatment here to copy.');
    const c = structuredClone(app.controls);
    let n = 0;
    if (scope === 'shot') for (const id of app.selection.shots) { c.colour.shots[id] = cloneTreatment(t); n++; }
    else if (scope === 'scene') for (const id of app.selection.scenes) { c.colour.scenes[id] = cloneTreatment(t); n++; }
    if (!n) return app.say('Select several shots (or scenes) to copy the treatment to.');
    app.setControls(c, 'apply colour');
    app.say(`Treatment copied to ${n} ${scope}${n > 1 ? 's' : ''}.`);
  }

  /* ---------------------------------------------------------------- CORRECT */
  const [pCorrect, pDamage, pLooks, pPal, pLane] = win.panes as [HTMLDivElement, HTMLDivElement, HTMLDivElement, HTMLDivElement, HTMLDivElement];
  header(pCorrect);
  const sliders: Slider[] = [];
  heading(pCorrect, 6, 58, 390, 'CORRECTION (NEUTRAL VALUES CHANGE NOTHING)');
  CORRECTIONS.forEach((c, i) => {
    sliders.push(slider(pCorrect, 6, 74 + i * 17, 390, {
      label: c.label, tip: c.tip, min: c.min, max: c.max, neutral: c.neutral, lw: 84,
      get: () => getT()?.correct[c.id] ?? c.neutral,
      set: (v, f) => gesture(c.label.toLowerCase(), f, (t) => { if (Math.abs(v - c.neutral) < 1e-6) delete t.correct[c.id]; else t.correct[c.id] = v; }),
    }));
  });
  const cnote = el('div', 'note', pCorrect, [6, 74 + CORRECTIONS.length * 17 + 4, 390, 40], 'SATURATION 0 is true monochrome; up to 2.5 goes past anything BENDR\'s own controls reach. Corrections apply after BENDR has made the picture, to the whole frame, so they hold steady through every transition.');
  void cnote;

  /* ---------------------------------------------------------------- DAMAGE */
  header(pDamage);
  const groups = [...new Set(DAMAGES.map((d) => d.group))];
  const colOf: Record<string, number> = { MAPPING: 0, SIGNAL: 0, PALETTE: 0, TONE: 1, CHANNELS: 1 };
  const yCol = [58, 58];
  for (const g of groups) {
    const col = colOf[g] ?? 0;
    const x = 6 + col * 198;
    heading(pDamage, x, yCol[col]!, 190, g);
    yCol[col]! += 14;
    for (const d of DAMAGES.filter((z) => z.group === g)) {
      sliders.push(slider(pDamage, x, yCol[col]!, 190, {
        label: d.label, tip: d.tip + (d.bendr ? ` (BENDR: ${d.bendr})` : ' (CUTR finishing pass)'), min: 0, max: 1, neutral: 0, lw: 86,
        get: () => getT()?.damage[d.id] ?? 0,
        set: (v, f) => gesture(d.label.toLowerCase(), f, (t) => {
          if (v <= 0) delete t.damage[d.id];
          else t.damage[d.id] = v;
          if (d.id === 'channelSwap' && v > 0 && !t.swap) t.swap = 2;
          if (d.id === 'channelIsolate' && v > 0 && t.isolate === undefined) t.isolate = 0;
        }),
      }));
      yCol[col]! += 16;
    }
    yCol[col]! += 2;
  }
  let y1 = yCol[1]!;
  el('div', 'label small', pDamage, [204, y1 + 3], 'SWAP');
  const swapSel = new GemSelect(pDamage, [236, y1, 70, 14], { label: 'Channel order', tip: 'The channel order CHANNEL SWAP moves to.', options: SWAPS.map((s, i) => ({ value: String(i), label: s })), onChange: (v) => editT('channel order', (t) => { t.swap = Number(v); }) });
  el('div', 'label small', pDamage, [310, y1 + 3], 'KEEP');
  const isoSel = new GemSelect(pDamage, [336, y1, 60, 14], { label: 'Isolated channel', tip: 'The channel CHANNEL ISOLATION keeps.', options: ISOLATES.map((s, i) => ({ value: String(i), label: s })), onChange: (v) => editT('isolated channel', (t) => { t.isolate = Number(v); }) });
  y1 += 18;
  const spot = slider(pDamage, 204, y1, 192, { label: 'SPOT COLOUR', tip: 'The spot colour (a hue) used by THRESHOLD, GRADIENT MAP without a palette, and XEROX PUNK.', min: 0, max: 1, neutral: 0, lw: 70, get: () => getT()?.spot ?? 0, set: (v, f) => gesture('spot colour', f, (t) => (t.spot = v)) });
  sliders.push(spot);

  /* ---------------------------------------------------------------- LOOKS */
  header(pLooks);
  heading(pLooks, 6, 58, 390, 'COLOUR PERSONALITIES (CLICK: PUT ON THIS SCOPE)');
  const grid = el('div', 'kit-grid', pLooks, [6, 72, 390, 352]);
  let selPers: string | null = null;
  function buildGrid(): void {
    grid.replaceChildren();
    const all = [...COLOUR_PERSONALITIES.map((p) => ({ ...p, builtIn: true })), ...userPers];
    for (const p of all) {
      const card = el('div', 'kit-card', grid);
      card.style.width = '91px';
      const sw = el('div', 'swatches', card);
      sw.style.position = 'relative';
      sw.style.height = '20px';
      sw.style.border = 'none';
      fillSwatches(sw, swatch(p.treatment, 8));
      const cap = el('div', 'cap', card, undefined, p.name);
      setTip(card, `${p.name}${p.builtIn ? '' : ' (yours)'}: ${p.blurb || 'a saved colour personality.'}`);
      if (p.id === selPers) cap.classList.add('sel');
      card.addEventListener('pointerdown', () => {
        selPers = p.id;
        editT(`colour ${p.name}`, (t) => ({ ...(personalityTreatment(p.id, userPers) ?? neutralTreatment()), amount: t.amount, palette: p.treatment.palette ?? null }));
        buildGrid();
      });
    }
  }
  const lb = (i: number, t: string, tip: string, f: () => void) => new Button(pLooks, [6 + i * 66, 430, 64, 15], t, { tip, onPress: f });
  const savePers = () => { lsSet(LS_PERS, userPers); buildGrid(); };
  lb(0, 'SAVE AS…', 'Save the treatment at this scope as a colour personality of your own.', async () => {
    const name = await promptDialog(screen, 'Name for this colour personality:', 'MY COLOUR', 'Save');
    if (!name) return;
    userPers = [...userPers, { id: newId('cp'), name: name.toUpperCase().slice(0, 24), blurb: '', treatment: cloneTreatment(getT() ?? neutralTreatment()) }];
    savePers();
  });
  const mine = () => userPers.find((p) => p.id === selPers);
  lb(1, 'RENAME…', 'Rename the selected personality (yours only).', async () => {
    const p = mine();
    if (!p) return app.say('Select one of your own colour personalities first.');
    const name = await promptDialog(screen, 'New name:', p.name, 'Rename');
    if (name) { p.name = name.toUpperCase().slice(0, 24); savePers(); }
  });
  lb(2, 'DUPLICATE', 'Copy the selected personality into your own.', () => {
    const p = [...COLOUR_PERSONALITIES, ...userPers].find((x) => x.id === selPers);
    if (!p) return app.say('Select a colour personality first.');
    userPers = [...userPers, { id: newId('cp'), name: (p.name + ' COPY').slice(0, 24), blurb: p.blurb, treatment: cloneTreatment(p.treatment) }];
    savePers();
  });
  lb(3, 'DELETE', 'Delete the selected personality (yours only; built-in ones stay).', () => {
    const p = mine();
    if (!p) return app.say('Only your own colour personalities can be deleted.');
    userPers = userPers.filter((x) => x !== p);
    selPers = null;
    savePers();
  });
  lb(4, 'IMPORT', 'Load colour personalities from a .cutr-colours.json file.', async () => {
    const [f] = await chooseFiles('.json,application/json');
    if (!f) return;
    try {
      const o = JSON.parse(await f.text()) as { personalities?: unknown[] };
      const got = (o.personalities ?? []).flatMap((x) => {
        const r = x as Partial<ColourPersonality>;
        const t = parseTreatment(r.treatment);
        return t && typeof r.name === 'string' ? [{ id: newId('cp'), name: r.name.slice(0, 24), blurb: typeof r.blurb === 'string' ? r.blurb : '', treatment: t }] : [];
      });
      if (!got.length) throw new Error('none');
      userPers = [...userPers, ...got];
      savePers();
      app.say(`Imported ${got.length} colour personalit${got.length > 1 ? 'ies' : 'y'}.`);
    } catch {
      void alertDialog(screen, 'That file has no CUTR colour personalities in it.');
    }
  });
  lb(5, 'EXPORT', 'Save your colour personalities as a file.', () => {
    if (!userPers.length) return app.say('Save a colour personality of your own first.');
    void saveFile('my-colours.cutr-colours.json', new Blob([JSON.stringify({ format: 'cutr-colours', version: 1, personalities: userPers }, null, 1)], { type: 'application/json' }), 'CUTR colours');
  });

  /* ---------------------------------------------------------------- PALETTE */
  header(pPal);
  let opts: ExtractOptions = { ...DEFAULT_EXTRACT };
  let img: { pixels: Uint8ClampedArray; w: number; h: number; name: string } | null = null;
  let pal: Palette = { id: newId('pal'), name: 'PALETTE', colours: [], locked: [] };
  let selChip = -1;
  let palSat = 1, palBright = 0;
  heading(pPal, 6, 58, 390, 'PALETTE FROM IMAGE (THE IMAGE STAYS ON THIS MACHINE)');
  const zone = el('div', 'drop-zone', pPal, [6, 72, 150, 100], 'DROP AN IMAGE HERE\nOR CHOOSE ONE');
  setTip(zone, 'Drop an image (any format this browser can decode). Once loaded, click the image to sample a colour into the selected chip.');
  const cv = document.createElement('canvas');
  zone.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    zone.classList.remove('over');
    const f = e.dataTransfer?.files[0];
    if (f) void loadImage(f);
  });
  cv.addEventListener('pointerdown', (e) => {
    if (!img) return;
    const r = cv.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * img.w), y = Math.floor(((e.clientY - r.top) / r.height) * img.h);
    const o = (Math.max(0, Math.min(img.h - 1, y)) * img.w + Math.max(0, Math.min(img.w - 1, x))) * 4;
    const hex = rgbToHex([img.pixels[o]! / 255, img.pixels[o + 1]! / 255, img.pixels[o + 2]! / 255]);
    editPal((p) => {
      if (selChip >= 0 && selChip < p.colours.length) p.colours[selChip] = hex;
      else { p.colours.push(hex); p.locked!.push(false); selChip = p.colours.length - 1; }
    });
  });
  async function loadImage(f: File): Promise<void> {
    try {
      const d = await decodeImage(f);
      img = { pixels: d.pixels, w: d.w, h: d.h, name: f.name };
      cv.width = d.w;
      cv.height = d.h;
      cv.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(d.pixels), d.w, d.h), 0, 0);
      d.bitmap.close();
      zone.replaceChildren(cv);
      pal = { ...pal, name: f.name.replace(/\.[^.]+$/, '').toUpperCase().slice(0, 24), from: f.name };
      await extract(false);
    } catch {
      void alertDialog(screen, `This browser cannot decode <b>${esc(f.name)}</b> as an image.`);
    }
  }
  new Button(pPal, [6, 176, 72, 15], 'CHOOSE…', { tip: 'Choose an image file.', onPress: async () => { const [f] = await chooseFiles('image/*'); if (f) await loadImage(f); } });
  const regen = new Button(pPal, [82, 176, 74, 15], 'EXTRACT', { tip: 'Extract the palette again: locked colours stay, the rest are found around them.', onPress: () => void extract(true) });
  async function extract(keepLocked: boolean): Promise<void> {
    if (!img) return app.say('Load an image first.');
    const locked = keepLocked ? pal.colours.filter((_, i) => pal.locked?.[i]) : [];
    const cols = await extractInWorker(img.pixels, { ...opts, locked });
    pal = { ...pal, colours: cols, locked: cols.map((c) => locked.includes(c)) };
    palSat = 1;
    palBright = 0;
    selChip = -1;
    drawChips();
  }
  // options
  el('div', 'label small', pPal, [164, 75], 'COLOURS');
  const sizeSel = new GemSelect(pPal, [210, 72, 48, 14], { label: 'Palette size', tip: 'How many colours to extract.', options: PALETTE_SIZES.map((n) => ({ value: String(n), label: String(n) })), value: String(opts.size), onChange: (v) => { opts.size = Number(v); void extract(true); } });
  el('div', 'label small', pPal, [264, 75], 'KIND');
  const charSel = new GemSelect(pPal, [292, 72, 104, 14], { label: 'Palette character', tip: 'DOMINANT: the colours with the most area. VIBRANT: the strongest colours. MUTED: the quiet ones. BALANCED: area and colourfulness together.', options: ['dominant', 'vibrant', 'muted', 'balanced'].map((c) => ({ value: c, label: c.toUpperCase() })), value: opts.character, onChange: (v) => { opts.character = v as PaletteCharacter; void extract(true); } });
  void sizeSel; void charSel;
  const optChecks = ([
    ['includeBlack', 'INCLUDE BLACK', 'Always include black.'],
    ['includeWhite', 'INCLUDE WHITE', 'Always include white.'],
    ['ignoreTransparent', 'IGNORE TRANSPARENT', 'Leave out transparent pixels.'],
    ['ignoreNearBlack', 'IGNORE NEAR-BLACK', 'Leave out a near-black background.'],
    ['ignoreNearWhite', 'IGNORE NEAR-WHITE', 'Leave out a near-white background.'],
  ] as const).map(([k, t, tip], i) => check(pPal, 164 + (i % 2) * 116, 92 + Math.floor(i / 2) * 14, 114, t, tip, () => opts[k], (v) => { opts = { ...opts, [k]: v }; void extract(true); }));
  void optChecks;
  const chipBox = el('div', 'abs', pPal, [6, 196, 390, 44]);
  function drawChips(): void {
    chipBox.replaceChildren();
    const n = pal.colours.length;
    const w = n ? Math.min(46, Math.floor((390 - (n - 1) * 3) / n)) : 0;
    pal.colours.forEach((c, i) => {
      const chip = el('div', 'pal-chip' + (i === selChip ? ' sel' : ''), chipBox, [i * (w + 3), 2, w, 26]);
      chip.style.background = c;
      if (pal.locked?.[i]) el('div', 'lock', chip, undefined, 'L');
      setTip(chip, `${c.toUpperCase()}${pal.locked?.[i] ? ' (locked)' : ''}. Click to select; double-click to edit.`);
      chip.addEventListener('pointerdown', (e) => {
        selChip = i;
        if (e.detail >= 2) editColour(i);
        drawChips();
      });
    });
    hexL.textContent = selChip >= 0 && pal.colours[selChip] ? pal.colours[selChip]!.toUpperCase() : n ? `${n} COLOURS` : 'NO PALETTE YET';
  }
  const hexL = el('div', 'label small', pPal, [6, 230, 100]);
  function editPal(f: (p: Palette) => void): void {
    const p = { ...pal, colours: pal.colours.slice(), locked: (pal.locked ?? pal.colours.map(() => false)).slice() };
    f(p);
    pal = p;
    drawChips();
  }
  function editColour(i: number): void {
    const inp = document.createElement('input');
    inp.type = 'color';
    inp.value = pal.colours[i] ?? '#ffffff';
    inp.addEventListener('input', () => editPal((p) => (p.colours[i] = inp.value)));
    inp.click();
  }
  const pb = (x: number, w: number, t: string, tip: string, f: () => void) => new Button(pPal, [x, 244, w, 14], t, { tip, onPress: f });
  pb(6, 40, 'LOCK', 'Lock the selected colour: EXTRACT keeps it.', () => editPal((p) => { if (selChip >= 0) p.locked![selChip] = !p.locked![selChip]; }));
  pb(48, 40, '◂', 'Move the selected colour left.', () => editPal((p) => { if (selChip > 0) { [p.colours[selChip - 1], p.colours[selChip]] = [p.colours[selChip]!, p.colours[selChip - 1]!]; [p.locked![selChip - 1], p.locked![selChip]] = [p.locked![selChip]!, p.locked![selChip - 1]!]; selChip--; } }));
  pb(90, 40, '▸', 'Move the selected colour right.', () => editPal((p) => { if (selChip >= 0 && selChip < p.colours.length - 1) { [p.colours[selChip + 1], p.colours[selChip]] = [p.colours[selChip]!, p.colours[selChip + 1]!]; [p.locked![selChip + 1], p.locked![selChip]] = [p.locked![selChip]!, p.locked![selChip + 1]!]; selChip++; } }));
  pb(132, 40, 'ADD', 'Add a colour (pick it).', () => { editPal((p) => { if (p.colours.length < 32) { p.colours.push('#808080'); p.locked!.push(false); selChip = p.colours.length - 1; } }); editColour(selChip); });
  pb(174, 40, 'EDIT', 'Edit the selected colour.', () => { if (selChip >= 0) editColour(selChip); });
  pb(216, 50, 'REMOVE', 'Remove the selected colour.', () => editPal((p) => { if (selChip >= 0) { p.colours.splice(selChip, 1); p.locked!.splice(selChip, 1); selChip = -1; } }));
  slider(pPal, 6, 262, 192, { label: 'PAL SATURATION', tip: 'Make the whole palette more or less colourful.', min: 0, max: 2, neutral: 1, lw: 80, get: () => palSat, set: (v) => { const k = v / Math.max(1e-3, palSat); palSat = v; editPal((p) => (p.colours = adjustPalette(p.colours, k, 0))); } });
  slider(pPal, 204, 262, 192, { label: 'PAL BRIGHTNESS', tip: 'Make the whole palette lighter or darker.', min: -0.5, max: 0.5, neutral: 0, lw: 80, get: () => palBright, set: (v) => { const d = v - palBright; palBright = v; editPal((p) => (p.colours = adjustPalette(p.colours, 1, d))); } });

  heading(pPal, 6, 282, 390, 'APPLY TO THE PICTURE (AT THIS SCOPE)');
  let method: PaletteMethod = 'map';
  const methSeg = seg<PaletteMethod>(pPal, 6, 296, 390, 14, [
    { id: 'guide', label: 'GUIDE', tip: 'Pull each colour\'s hue towards the nearest palette colour, keeping its light.' },
    { id: 'map', label: 'MAP', tip: 'Map light and dark onto the palette as a gradient (darkest to lightest).' },
    { id: 'restrict', label: 'RESTRICT', tip: 'Snap every pixel to the nearest palette colour.' },
    { id: 'dither', label: 'DITHER', tip: 'Restrict with ordered dithering between the palette colours.' },
    { id: 'tint', label: 'TINT', tip: 'Tint the picture with the palette\'s average colour.' },
  ], () => method, (v) => { method = v; if (getT()?.palette) editT('palette method', (t) => { t.palette = { ...t.palette!, method: v }; }); });
  const palStr = slider(pPal, 6, 314, 192, { label: 'STRENGTH', tip: 'How strongly the palette is applied.', min: 0, max: 1, neutral: 0, lw: 60, get: () => getT()?.palette?.strength ?? 0.8, set: (v, f) => gesture('palette strength', f, (t) => { if (t.palette) t.palette.strength = v; }) });
  const palSmooth = slider(pPal, 204, 314, 192, { label: 'SMOOTH', tip: 'MAP: 0 hard bands, 1 a smooth gradient.', min: 0, max: 1, neutral: 1, lw: 50, get: () => getT()?.palette?.smooth ?? 1, set: (v, f) => gesture('palette smoothing', f, (t) => { if (t.palette) t.palette.smooth = v; }) });
  el('div', 'label small', pPal, [6, 335], 'DITHER');
  const ditherSel = new GemSelect(pPal, [48, 332, 90, 14], { label: 'Dither pattern', tip: 'The dither pattern for DITHER: ordered Bayer 2x2, 4x4, 8x8, or a fixed noise.', options: [['bayer2', 'BAYER 2'], ['bayer4', 'BAYER 4'], ['bayer8', 'BAYER 8'], ['noise', 'NOISE']].map(([v, l]) => ({ value: v!, label: l! })), value: 'bayer4', onChange: (v) => editT('dither pattern', (t) => { if (t.palette) t.palette.dither = v as 'bayer4'; }) });
  new Button(pPal, [144, 332, 110, 15], 'APPLY PALETTE', {
    tip: 'Put this palette on the picture at this scope with the chosen method.',
    onPress: () => {
      if (!pal.colours.length) return app.say('Make a palette first: drop an image or add colours.');
      editT('apply palette', (t) => { t.palette = { colours: pal.colours.slice(), paletteId: pal.id, method, strength: t.palette?.strength ?? 0.8, dither: (ditherSel.value as 'bayer4') || 'bayer4', smooth: t.palette?.smooth ?? 1 }; });
    },
  });
  new Button(pPal, [258, 332, 138, 15], 'REMOVE FROM PICTURE', { tip: 'Take the palette off the treatment at this scope.', onPress: () => editT('remove palette', (t) => { t.palette = null; }) });

  heading(pPal, 6, 354, 390, 'PALETTES');
  const palList = el('div', 'kit-list', pPal, [6, 368, 250, 76]);
  let palListSel: { where: 'project' | 'library'; id: string } | null = null;
  function library(): Palette[] {
    return (lsGet<unknown[]>(LS_PAL, []) ?? []).map(parsePalette).filter((x): x is Palette => !!x);
  }
  function drawPalList(): void {
    palList.replaceChildren();
    const add = (p: Palette, where: 'project' | 'library') => {
      const it = el('div', 'item' + (palListSel?.id === p.id && palListSel.where === where ? ' sel' : ''), palList);
      const s = el('span', '', it);
      s.style.display = 'inline-flex';
      s.style.width = '40px';
      s.style.height = '7px';
      s.style.marginRight = '4px';
      s.style.border = '1px solid var(--ink)';
      for (const c of p.colours.slice(0, 8)) { const d = el('span', '', s); d.style.flex = '1'; d.style.background = c; }
      it.append(`${where === 'project' ? 'PROJECT' : 'LIBRARY'} · ${p.name} (${p.colours.length})`);
      it.addEventListener('pointerdown', (e) => {
        palListSel = { where, id: p.id };
        if (e.detail >= 2) { pal = { ...p, colours: p.colours.slice(), locked: (p.locked ?? p.colours.map(() => false)).slice() }; selChip = -1; drawChips(); }
        drawPalList();
      });
    };
    for (const p of app.controls.palettes) add(p, 'project');
    for (const p of library()) add(p, 'library');
  }
  const lbtn = (i: number, t: string, tip: string, f: () => void) => new Button(pPal, [262, 368 + i * 19, 134, 16], t, { tip, onPress: f });
  lbtn(0, 'SAVE IN PROJECT', 'Keep this palette in the project (it travels with the project file).', () => {
    if (!pal.colours.length) return;
    const c = structuredClone(app.controls);
    c.palettes = [...c.palettes.filter((p) => p.id !== pal.id), { ...pal }];
    app.setControls(c, 'save palette');
  });
  lbtn(1, 'SAVE IN LIBRARY', 'Keep this palette in your personal library (this browser).', () => {
    if (!pal.colours.length) return;
    lsSet(LS_PAL, [...library().filter((p) => p.id !== pal.id), pal]);
    drawPalList();
  });
  lbtn(2, 'LOAD / DELETE…', 'Double-click a palette in the list to load it. This deletes the selected one.', () => {
    const s = palListSel;
    if (!s) return app.say('Select a palette in the list (double-click loads it).');
    if (s.where === 'library') lsSet(LS_PAL, library().filter((p) => p.id !== s.id));
    else { const c = structuredClone(app.controls); c.palettes = c.palettes.filter((p) => p.id !== s.id); app.setControls(c, 'delete palette'); }
    palListSel = null;
    drawPalList();
  });
  lbtn(3, 'IMPORT / EXPORT', 'Export the library as a file; or, with shift held, import a palette file.', async () => {
    if (!library().length && !app.controls.palettes.length) {
      const [f] = await chooseFiles('.json,application/json');
      if (f) await importPalettes(f);
      return;
    }
    void saveFile('palettes.cutr-palettes.json', new Blob([JSON.stringify({ format: 'cutr-palettes', version: 1, palettes: [...library(), ...app.controls.palettes] }, null, 1)], { type: 'application/json' }), 'CUTR palettes');
  });
  async function importPalettes(f: File): Promise<void> {
    try {
      const o = JSON.parse(await f.text()) as { palettes?: unknown[] };
      const got = (o.palettes ?? []).map(parsePalette).filter((x): x is Palette => !!x);
      if (!got.length) throw new Error('none');
      lsSet(LS_PAL, [...library(), ...got.map((p) => ({ ...p, id: newId('pal') }))]);
      drawPalList();
      app.say(`Imported ${got.length} palette${got.length > 1 ? 's' : ''} into your library.`);
    } catch {
      void alertDialog(screen, 'That file has no CUTR palettes in it.');
    }
  }
  pPal.addEventListener('drop', (e) => {
    const f = e.dataTransfer?.files[0];
    if (f && /json/.test(f.type + f.name)) { e.preventDefault(); void importPalettes(f); }
  });
  void regen;

  /* ---------------------------------------------------------------- LANE */
  header(pLane);
  const lane = (): ColourLane => app.controls.colour.lane ?? newLane();
  const editLane = (label: string | null, f: (l: ColourLane) => void) => {
    const c = structuredClone(app.controls);
    const l = c.colour.lane ?? newLane();
    f(l);
    c.colour.lane = l;
    app.setControls(c, label);
  };
  const laneCx = () => ({ tempo: app.timeline.tempo, analysis: app.analysis, sections: app.project.sections, duration: app.timeline.duration, reducedFlashing: app.project.director.reducedFlashing, custom: userPers });
  heading(pLane, 6, 58, 390, 'COLOUR LANE (THE TIMELINE\'S COLOUR ROW)');
  const laneOn = check(pLane, 8, 74, 120, 'LANE ON', 'Turn the COLOUR lane on or off (its keys are kept).', () => !!app.controls.colour.lane?.enabled, (v) => editLane(v ? 'colour lane on' : 'colour lane off', (l) => (l.enabled = v)));
  el('div', 'label small', pLane, [134, 76], 'TEMPLATE');
  const tmpl = new GemSelect(pLane, [180, 72, 140, 15], { label: 'Colour template', tip: 'A ready-made colour choreography. APPLY replaces the lane\'s keys.', options: TEMPLATES.map((t) => ({ value: t.id, label: t.name })), value: 'bloom' });
  new Button(pLane, [324, 72, 72, 15], 'APPLY', {
    tip: 'Build the lane from the template (for the whole song).',
    onPress: () => {
      const t = TEMPLATES.find((x) => x.id === tmpl.value);
      if (!t) return;
      editLane(`colour template ${t.name}`, (l) => Object.assign(l, applyTemplate({ ...l, enabled: true }, t.id, laneCx())));
      app.say(`${t.name}: ${t.tip}`);
    },
  });
  const ls = (i: number, label: string, tip: string, min: number, max: number, neutral: number, get: (l: ColourLane) => number, set: (l: ColourLane, v: number) => void) =>
    slider(pLane, 6 + (i % 2) * 198, 92 + Math.floor(i / 2) * 17, 192, { label, tip, min, max, neutral, lw: 70, get: () => get(lane()), set: (v, f) => { app.beginGesture(label.toLowerCase()); editLane(null, (l) => set(l, v)); if (f) app.endGesture(); } });
  const laneSliders = [
    ls(0, 'STRENGTH', 'How much the lane changes the picture.', 0, 1, 1, (l) => l.strength, (l, v) => (l.strength = v)),
    ls(1, 'SPEED', 'How fast template movements run (SPECTRUM, CHROMATIC DRIFT).', 0, 1, 0.5, (l) => l.speed, (l, v) => (l.speed = v)),
    ls(2, 'SMOOTHING', 'Seconds a colour change takes to arrive. Never below a quarter second with REDUCED FLASHING on.', 0, 16, 1, (l) => l.smoothing, (l, v) => (l.smoothing = v)),
    ls(3, 'HUE CYCLE', 'Continuous hue movement, in turns of the colour wheel per bar.', -0.25, 0.25, 0, (l) => l.hueCycle, (l, v) => (l.hueCycle = v)),
    ls(4, 'REACT AMOUNT', 'How strongly the audio source moves saturation and light.', 0, 1, 0.5, (l) => l.reactiveAmount, (l, v) => (l.reactiveAmount = v)),
  ];
  el('div', 'label small', pLane, [204, 129], 'REACT TO');
  const react = new GemSelect(pLane, [250, 126, 146, 14], { label: 'Audio source', tip: 'Audio that moves saturation and light. DRUMS and VOCALS use the stems when the song has them analysed; otherwise CUTR\'s own band split (flux for drums, mids for vocals).', options: [['none', 'NOTHING'], ['bass', 'BASS'], ['mid', 'MIDS'], ['high', 'HIGHS'], ['rms', 'LEVEL'], ['onset', 'ONSETS'], ['kick', 'KICK'], ['drums', 'DRUMS'], ['vocals', 'VOCALS']].map(([v, l]) => ({ value: v!, label: l! })), onChange: (v) => editLane('colour reacts to ' + v, (l) => (l.reactive = v as ColourLane['reactive'])) });
  el('div', 'label small', pLane, [8, 147], 'SYNC');
  const syncSeg = seg<ColourLane['sync']>(pLane, 40, 144, 200, 14, [
    { id: 'free', label: 'FREE', tip: 'Keys where you put them.' },
    { id: 'beat', label: 'BEAT', tip: 'New keys snap to the beat.' },
    { id: 'bar', label: 'BAR', tip: 'New keys snap to the bar.' },
    { id: 'section', label: 'SECTION', tip: 'New keys snap to section starts.' },
  ], () => lane().sync, (v) => editLane('colour sync', (l) => (l.sync = v)));
  heading(pLane, 6, 164, 390, 'KEYS');
  const keyList = el('div', 'kit-list', pLane, [6, 178, 250, 250]);
  let selKey: string | null = null;
  const kb = (i: number, t: string, tip: string, f: () => void) => new Button(pLane, [262, 178 + i * 19, 134, 16], t, { tip, onPress: f });
  kb(0, 'KEY HERE: THIS LOOK', 'Add a key at the playhead holding the treatment at the current scope.', () => {
    const t = cloneTreatment(getT() ?? neutralTreatment());
    editLane('add colour key', (l) => { l.enabled = true; l.keys = [...l.keys, { id: newId('k'), time: snapKey(app.preview.time, l, laneCx()), treatment: t, curve: 'smooth' as const }].sort((a, b) => a.time - b.time); });
  });
  kb(1, 'KEY HERE: PERSONALITY', 'Add a key at the playhead with the colour personality selected on the LOOKS tab.', () => {
    if (!selPers) return app.say('Choose a colour personality on the LOOKS tab first.');
    const id = selPers;
    editLane('add colour key', (l) => { l.enabled = true; l.keys = [...l.keys, { id: newId('k'), time: snapKey(app.preview.time, l, laneCx()), preset: id, curve: 'smooth' as const }].sort((a, b) => a.time - b.time); });
  });
  kb(2, 'SMOOTH / STEP', 'Change how the selected key arrives: a smooth blend or a step.', () => editLane('key curve', (l) => { const k = l.keys.find((x) => x.id === selKey); if (k) k.curve = k.curve === 'smooth' ? 'step' : 'smooth'; }));
  kb(3, 'GO TO KEY', 'Move the playhead to the selected key.', () => { const k = lane().keys.find((x) => x.id === selKey); if (k) app.preview.seek(k.time); });
  kb(4, 'DELETE KEY', 'Delete the selected key.', () => editLane('delete colour key', (l) => { l.keys = l.keys.filter((x) => x.id !== selKey); }));
  kb(5, 'CLEAR LANE', 'Delete every key and movement (the lane stays switched on).', () => editLane('clear colour lane', (l) => Object.assign(l, { ...newLane(), enabled: l.enabled })));
  const laneNote = el('div', 'note', pLane, [262, 296, 134, 130]);
  function drawKeys(): void {
    keyList.replaceChildren();
    for (const k of lane().keys) {
      const it = el('div', 'item' + (k.id === selKey ? ' sel' : ''), keyList, undefined, `${k.time.toFixed(2)}S  ${k.curve === 'step' ? 'STEP' : 'SMOOTH'}  ${k.preset ? (personalityTreatment(k.preset, userPers)?.personality ? [...COLOUR_PERSONALITIES, ...userPers].find((p) => p.id === k.preset)?.name ?? k.preset : k.preset.toUpperCase()) : k.treatment?.personality ? k.treatment.personality.toUpperCase() : 'LOOK'}`);
      it.addEventListener('pointerdown', (e) => { selKey = k.id; if (e.detail >= 2) app.preview.seek(k.time); drawKeys(); });
    }
    if (!lane().keys.length) el('div', 'item', keyList, undefined, 'NO KEYS: APPLY A TEMPLATE OR ADD ONE.');
  }

  /* ---------------------------------------------------------------- refresh */
  function refresh(): void {
    for (const h of headers) h();
    if (!win.open) return;
    for (const s of sliders) s.update();
    const t = getT();
    swapSel.value = String(t?.swap ?? 0);
    isoSel.value = String(t?.isolate ?? 0);
    if (win.tab === 2) buildGrid();
    if (win.tab === 3) {
      if (t?.palette) method = t.palette.method;
      methSeg.update();
      palStr.update();
      palSmooth.update();
      drawChips();
      drawPalList();
    }
    if (win.tab === 4) {
      const l = lane();
      laneOn.update();
      for (const s of laneSliders) s.update();
      react.value = l.reactive;
      syncSeg.update();
      drawKeys();
      laneNote.textContent = `${l.keys.length} KEY${l.keys.length === 1 ? '' : 'S'}${l.template ? ` FROM ${l.template.toUpperCase()}` : ''}. Changes arrive over the smoothing time, so colour never flashes.`;
    }
    const tt = app.controls.colour;
    win.setTitle(tt.bypass ? 'COLOUR LAB (BYPASSED)' : 'COLOUR LAB');
  }
  app.on((c) => {
    if (c.has('project') || c.has('selection')) refresh();
  });
  refresh();
  return {
    win,
    refresh,
    setScope: (s: ColourScope) => { scope = s; refresh(); },
    showTab: (i: number) => { win.show(); win.setTab(i); refresh(); },
  };
}
