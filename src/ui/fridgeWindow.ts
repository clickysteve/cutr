/**
 * THE FRIDGE: the window. Grab material from the project, browse it (grid or list), search and
 * filter, tag, favourite, rename, duplicate, delete, mutate, breed, send to BENDR, import and
 * export, apply it to the selected shot or drag it onto the timeline.
 */
import type { App } from '../app/app';
import { breed, DEFAULT_BREED } from '../control/breed';
import { mutateTreatment } from '../control/colour';
import type { DirectorIngredient } from '../control/types';
import type { Personality } from '../director/personalities';
import { FRIDGE_KINDS, filterItems, type Fridge, type FridgeItem, type FridgeKind } from '../fridge/fridge';
import { applyItem, grab, trialThumb } from '../fridge/grab';
import { formatBytes } from '../media/store';
import { Rng, newId } from '../util/rng';
import { alertDialog, confirmDialog, promptDialog } from './dialogs';
import { el, esc, setTip } from './dom';
import { chooseFiles, saveFile } from './files';
import { GemSelect } from './gemSelect';
import { Button } from './widgets';
import type { Workspace } from './workspace';

export const FRIDGE_MIME = 'application/x-cutr-fridge';

export interface FridgeHooks {
  sendToBendr: (item: FridgeItem) => void;
  breedParent: (slot: 'A' | 'B', item: FridgeItem) => void;
}

export function fridgeWindow(ws: Workspace, app: App, fridge: Fridge, screen: HTMLElement, hooks: FridgeHooks) {
  const W = 560, H = 400;
  const win = ws.add({ id: 'fridge', title: 'THE FRIDGE', x: 300, y: 60, w: W, h: H, closable: true, open: false, resizable: true, minW: 480, minH: 320 });
  const b = win.body;
  let view: 'grid' | 'list' = 'grid';
  let kind: FridgeKind | 'all' | 'fav' = 'all';
  let text = '';
  let items: FridgeItem[] = [];
  let sel: string | null = null;

  // ---- grab bar
  const grabs: [string, string, Parameters<typeof grab>[2]][] = [
    ['SHOT', 'GRAB SHOT: the selected shot (or the one at the playhead), with its colour and frame (G).', 'shot'],
    ['REGION', 'GRAB REGION: every shot in the selected region.', 'region'],
    ['LOOP', 'GRAB LOOP: the region (or one bar from the playhead) as a loop.', 'loop'],
    ['PATCH', 'GRAB PATCH: BENDR\'s whole state at the playhead.', 'patch'],
    ['STILL', 'GRAB STILL: the frame at the playhead at output size (PNG).', 'still'],
    ['LOOK', 'STORE LOOK: the look at the playhead without its source.', 'look'],
  ];
  el('div', 'label small', b, [6, 5], 'GRAB');
  grabs.forEach(([t, tip, what], i) => new Button(b, [36 + i * 50, 2, 48, 15], t, { tip, onPress: () => void doGrab(what) }));

  // ---- search and view
  const search = el('input', 'mtext', b, [6, 21, 150, 14]);
  search.placeholder = 'SEARCH';
  search.setAttribute('aria-label', 'Search the Fridge');
  search.addEventListener('input', () => { text = search.value; draw(); });
  search.addEventListener('keydown', (e) => e.stopPropagation());
  const kindSel = new GemSelect(b, [160, 21, 90, 14], {
    label: 'Show', tip: 'Show everything, favourites, or one kind.',
    options: [{ value: 'all', label: 'EVERYTHING' }, { value: 'fav', label: 'FAVOURITES' }, ...FRIDGE_KINDS.map((k) => ({ value: k.id, label: k.label }))],
    value: 'all', onChange: (v) => { kind = v as typeof kind; draw(); },
  });
  void kindSel;
  const gridBtn = new Button(b, [254, 21, 40, 14], 'GRID', { tip: 'Thumbnails.', onPress: () => { view = 'grid'; draw(); } });
  const listBtn = new Button(b, [296, 21, 40, 14], 'LIST', { tip: 'A list with details.', onPress: () => { view = 'list'; draw(); } });

  const area = el('div', 'kit-grid', b, [6, 38, 330, 300]);
  const status = el('div', 'label small', b, [6, 344, 330]);

  // ---- details panel
  const px = 342;
  const thumb = el('img', '', b, [px, 2, 160, 90]) as HTMLImageElement;
  thumb.style.background = '#000';
  thumb.style.border = '1px solid var(--ink)';
  thumb.alt = '';
  const meta = el('div', 'note', b, [px, 96, 210, 70]);
  const tags = el('input', 'mtext', b, [px, 168, 210, 14]);
  tags.placeholder = 'TAGS, COMMA SEPARATED';
  tags.setAttribute('aria-label', 'Tags');
  tags.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') tags.blur(); });
  tags.addEventListener('change', () => void edit((it) => { it.tags = tags.value.split(',').map((t) => t.trim().toUpperCase()).filter(Boolean).slice(0, 20); }));
  const bw = 69;
  const btn = (i: number, t: string, tip: string, f: () => void) => new Button(b, [px + (i % 3) * (bw + 2), 186 + Math.floor(i / 3) * 18, bw, 16], t, { tip, onPress: f });
  btn(0, 'APPLY', 'Put it on the selected shot (or the shot at the playhead). A region or loop is laid over the shots from there. One undo step.', () => void withSel(async (it) => app.say(await applyItem(app, fridge, it))));
  const favBtn = btn(1, 'FAVOURITE', 'Mark or unmark as a favourite.', () => void edit((it) => { it.favourite = !it.favourite; }));
  btn(2, 'RENAME…', 'Rename it.', () => void withSel(async (it) => { const n = await promptDialog(screen, 'Name:', it.name, 'Rename'); if (n) await edit((x) => { x.name = n.slice(0, 80); }); }));
  btn(3, 'DUPLICATE', 'Make a copy.', () => void withSel(async (it) => { const d = await fridge.duplicate(it.id); if (d) sel = d.id; }));
  btn(4, 'DELETE…', 'Delete it from the Fridge (asks first). Projects that used it keep their copy.', () => void withSel(async (it) => {
    if (await confirmDialog(screen, `Delete <b>${esc(it.name)}</b> from the Fridge? Projects that used it keep their own copy. This cannot be undone.`, 'Delete')) {
      await fridge.delete([it.id]);
      sel = null;
    }
  }));
  btn(5, 'MUTATE', 'A new item: this one with its numbers nudged (the original stays).', () => void withSel((it) => mutateItem(it)));
  btn(6, 'BREED AS A', 'Use it as parent A in the BREED window.', () => void withSel(async (it) => hooks.breedParent('A', it)));
  btn(7, 'BREED AS B', 'Use it as parent B in the BREED window.', () => void withSel(async (it) => hooks.breedParent('B', it)));
  btn(8, 'TO BENDR…', 'Send it to standalone BENDR as files.', () => void withSel(async (it) => hooks.sendToBendr(it)));
  btn(9, 'INGREDIENT', 'Give its look to the director as an ingredient for this project (copied into the project; DIRECT uses it).', () => void withSel(async (it) => useAsIngredient(it)));
  btn(10, 'PERSONALITY…', 'Build a director personality from your favourites (or the selected item): their ingredients, sources and transitions.', () => void buildPersonality());
  btn(11, 'RELINK…', 'Find missing footage for this item (checked by content).', () => void withSel((it) => relink(it)));
  btn(12, 'EXPORT…', 'Save the selected item (shift: everything shown) as a portable .cutr-fridge.zip with its media.', () => void exportItems(false));
  btn(13, 'EXPORT ALL…', 'Save everything shown as a portable .cutr-fridge.zip.', () => void exportItems(true));
  btn(14, 'IMPORT…', 'Add items from a .cutr-fridge.zip (nothing in the Fridge is replaced).', () => void importItems());
  const usageL = el('div', 'label small', b, [px, 280, 210]);
  el('div', 'note', b, [px, 294, 210, 50], 'Drag a card onto the timeline\'s shots to apply it there. Kept in this browser only; deleting a project never touches the Fridge.');

  async function withSel(f: (it: FridgeItem) => Promise<void> | void): Promise<void> {
    const it = items.find((x) => x.id === sel);
    if (!it) return app.say('Select something in the Fridge first.');
    try {
      await f(it);
    } catch (e) {
      void alertDialog(screen, esc(e instanceof Error ? e.message : String(e)));
    }
  }
  async function edit(f: (it: FridgeItem) => void): Promise<void> {
    await withSel(async (it) => {
      const c = structuredClone(it);
      f(c);
      await fridge.put(c);
    });
  }

  async function doGrab(what: Parameters<typeof grab>[2]): Promise<void> {
    app.say('Grabbing…');
    const r = await grab(app, fridge, what);
    if (typeof r === 'string') return app.say(r);
    sel = r.item.id;
    if (!win.open) win.show();
    app.say(`${r.item.name} is in the Fridge.${r.referenced.length ? ` Kept as references (too big to copy or not stored): ${r.referenced.join(', ')}.` : ''}`);
  }

  async function mutateItem(it: FridgeItem): Promise<void> {
    if (!it.shots?.length) return app.say('Only shots, regions, loops and looks can be mutated.');
    const seed = (Date.now() >>> 0) % 1_000_000;
    const parent = { name: it.name, shot: it.shots[0]!, treatment: it.treatment ?? null };
    const kid = breed(parent, parent, { ...DEFAULT_BREED, balance: 0.5, mutation: 0.45, seed }, app.controls.rulesGenerate === false ? null : app.controls.rules);
    const shots = it.shots.map((s, i) => (i === 0 ? { ...kid.shot, id: s.id, start: s.start, end: s.end } : s));
    const treatment = it.treatment ? mutateTreatment(it.treatment, new Rng(seed), 0.3) : null;
    const thumbUrl = await trialThumb(app, shots, treatment);
    const out = await fridge.put({ ...structuredClone(it), id: newId('f'), kind: it.kind === 'look' ? 'look' : 'bred', name: (it.name + ' MUTANT').slice(0, 80), shots, treatment, thumb: thumbUrl ?? it.thumb, created: Date.now(), favourite: false, parents: [it.id] });
    sel = out.id;
    app.say(`${out.name}: a mutation of ${it.name}. The original is unchanged.`);
  }

  function useAsIngredient(it: FridgeItem): void {
    const look = it.shots?.[0]?.look;
    if (!look) return app.say('That item has no look to give the director.');
    const c = structuredClone(app.controls);
    const list: DirectorIngredient[] = c.ingredients ?? [];
    if (list.some((x) => x.id === it.id)) return app.say(`${it.name} is already one of the director's ingredients.`);
    c.ingredients = [...list, { id: it.id, name: it.name, look: structuredClone(look), weight: 1 }];
    app.setControls(c, `ingredient ${it.name}`);
    app.say(`${it.name} is now a director ingredient in this project (copied in: the project does not need the Fridge). DIRECT or RESHOOT to use it.`);
  }

  async function buildPersonality(): Promise<void> {
    const pick = items.filter((x) => x.favourite);
    const use = pick.length ? pick : items.filter((x) => x.id === sel);
    const shots = use.flatMap((x) => x.shots ?? []);
    if (!shots.length) return app.say('Favourite some shots or looks (or select one) to build a personality from.');
    const name = await promptDialog(screen, `A director personality from ${use.length} Fridge item${use.length > 1 ? 's' : ''}. Name:`, 'FRIDGE', 'Build');
    if (!name) return;
    const base = app.personality;
    const p: Personality = structuredClone(base);
    p.id = 'p' + newId();
    p.name = name.toUpperCase().slice(0, 24);
    p.blurb = `Built from the Fridge: ${use.map((x) => x.name).join(', ').slice(0, 120)}`;
    p.builtIn = false;
    const ing: Record<string, number> = {};
    for (const s of shots) for (const i of s.look.ingredients) ing[i] = (ing[i] ?? 0) + 1;
    const maxI = Math.max(1, ...Object.values(ing));
    p.ingredients = Object.fromEntries(Object.entries(ing).map(([k, v]) => [k, 0.5 + (2 * v) / maxI]));
    p.otherWeight = 0.08;
    const src: Record<string, number> = {};
    for (const s of shots) src[s.source.kind] = (src[s.source.kind] ?? 0) + 1;
    for (const k of Object.keys(p.sources) as (keyof typeof p.sources)[]) p.sources[k] = (src[k] ?? 0) / shots.length + 0.05;
    const tr: Record<string, number> = {};
    for (const s of shots) tr[s.transition.kind] = (tr[s.transition.kind] ?? 0) + 1;
    p.transitions = Object.fromEntries(Object.entries(tr).map(([k, v]) => [k, v / shots.length]));
    app.savePersonality(p);
    app.setPersonality(p.id, true);
    app.say(`Personality ${p.name} saved and chosen. DIRECT to use it.`);
  }

  async function relink(it: FridgeItem): Promise<void> {
    const missing = await fridge.missingMedia(it, app.library.store);
    if (!missing.length) return app.say('Nothing is missing: every file this item uses is stored.');
    for (const m of missing) {
      const [f] = await chooseFiles(m.kind === 'video' ? 'video/*' : 'image/*');
      if (!f) return;
      const r = await fridge.relink(m, f);
      if (r === 'different') void alertDialog(screen, `${esc(f.name)} is not the same file as ${esc(m.name)} (different content).`);
    }
    await draw();
  }

  async function exportItems(all: boolean): Promise<void> {
    const ids = all ? shown().map((x) => x.id) : sel ? [sel] : [];
    if (!ids.length) return app.say('Nothing to export.');
    app.setBusy({ label: 'Packing the Fridge', fraction: 0.3 });
    try {
      const { bytes, skipped } = await fridge.exportZip(ids, app.library.store);
      app.setBusy(null);
      const ok = await saveFile(`fridge-${ids.length}.cutr-fridge.zip`, new Blob([bytes as BlobPart], { type: 'application/zip' }), 'CUTR Fridge');
      if (ok) app.say(`Exported ${ids.length} item${ids.length > 1 ? 's' : ''} (${formatBytes(bytes.byteLength)}).${skipped.length ? ` Not included (not stored here): ${skipped.join(', ')}.` : ''}`);
    } finally {
      app.setBusy(null);
    }
  }

  async function importItems(file?: File): Promise<void> {
    const f = file ?? (await chooseFiles('.zip,application/zip'))[0];
    if (!f) return;
    try {
      const r = await fridge.importZip(new Uint8Array(await f.arrayBuffer()));
      app.say(`Imported ${r.added} item${r.added === 1 ? '' : 's'} into the Fridge.${r.problems.length ? ' ' + r.problems.join('; ') : ''}`);
    } catch (e) {
      void alertDialog(screen, `Could not import ${esc(f.name)}: ${esc(e instanceof Error ? e.message : String(e))}`);
    }
  }

  const shown = () => filterItems(items, { text, kind });

  function card(it: FridgeItem): HTMLElement {
    const c = el('div', 'kit-card' + (it.id === sel ? ' sel' : ''), area);
    c.draggable = true;
    const im = el('img', 'thumb', c) as HTMLImageElement;
    im.alt = '';
    if (it.thumb) im.src = it.thumb;
    el('div', 'cap', c, undefined, it.name.toUpperCase().startsWith(it.kind.toUpperCase()) ? it.name : `${it.kind.toUpperCase()} ${it.name}`);
    if (it.favourite) el('div', 'star', c, undefined, '*');
    setTip(c, `${it.name} (${it.kind})${it.tags.length ? ' · ' + it.tags.join(' ') : ''}. Click to select, double-click to apply, drag onto the timeline.`);
    hook(c, it);
    return c;
  }
  function row(it: FridgeItem): HTMLElement {
    const r = el('div', 'item' + (it.id === sel ? ' sel' : ''), area, undefined, `${it.favourite ? '* ' : ''}${it.kind.toUpperCase().padEnd(6)} ${it.name}  ${it.duration ? it.duration.toFixed(1) + 'S ' : ''}${it.tags.join(' ')}  ${new Date(it.created).toLocaleDateString()}`);
    r.draggable = true;
    r.style.width = '100%';
    hook(r, it);
    return r;
  }
  function hook(e: HTMLElement, it: FridgeItem): void {
    e.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      sel = it.id;
      if (ev.detail >= 2) void withSel(async (x) => app.say(await applyItem(app, fridge, x)));
      void draw();
    });
    e.addEventListener('dragstart', (ev) => {
      ev.dataTransfer?.setData(FRIDGE_MIME, it.id);
      ev.dataTransfer?.setData('text/plain', it.name);
      if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copy';
    });
  }

  async function draw(): Promise<void> {
    items = await fridge.list();
    if (!win.open) return;
    gridBtn.on = view === 'grid';
    listBtn.on = view === 'list';
    area.className = view === 'grid' ? 'kit-grid' : 'kit-list';
    area.replaceChildren();
    const list = shown();
    for (const it of list) (view === 'grid' ? card : row)(it);
    if (!list.length) el('div', 'note', area, undefined, items.length ? 'Nothing matches.' : 'The Fridge is empty. GRAB a shot, region, loop, patch or still (or press G) to keep it here.');
    status.textContent = `${list.length} OF ${items.length} ITEM${items.length === 1 ? '' : 'S'}`;
    const it = items.find((x) => x.id === sel);
    if (it) {
      thumb.src = it.thumb ?? '';
      thumb.style.visibility = it.thumb ? 'visible' : 'hidden';
      const missing = await fridge.missingMedia(it, app.library.store);
      meta.innerHTML = `<b>${esc(it.name)}</b><br>${it.kind.toUpperCase()}${it.duration ? ` · ${it.duration.toFixed(2)} S` : ''}${it.shots ? ` · ${it.shots.length} SHOT${it.shots.length > 1 ? 'S' : ''}` : ''}<br>FROM ${esc(it.origin.project ?? '?')}${it.origin.song ? ' / ' + esc(it.origin.song) : ''}${it.origin.start !== undefined ? ` @ ${it.origin.start.toFixed(1)} S` : ''}<br>${it.shots?.[0] ? esc(it.shots[0].look.ingredients.join(' ').toUpperCase()) : ''}${missing.length ? `<br><b>MISSING: ${esc(missing.map((m) => m.name).join(', '))}</b> (RELINK)` : ''}`;
      if (document.activeElement !== tags) tags.value = it.tags.join(', ');
      favBtn.on = it.favourite;
    } else {
      thumb.style.visibility = 'hidden';
      meta.textContent = 'Select an item.';
      tags.value = '';
      favBtn.on = false;
    }
    const u = await fridge.usage();
    usageL.textContent = `STORED: ${u.items} ITEM${u.items === 1 ? '' : 'S'}, ${formatBytes(u.bytes)}`;
  }

  // drop a .cutr-fridge.zip on the window to import it
  win.el.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); } });
  win.el.addEventListener('drop', (e) => {
    const f = e.dataTransfer?.files[0];
    if (f && /\.zip$/i.test(f.name)) { e.preventDefault(); e.stopPropagation(); void importItems(f); }
  });

  ws.onResize('fridge', (w, h) => {
    area.style.height = Math.max(120, h - 18 - 38 - 62) + 'px';
    status.style.top = Math.max(160, h - 18 - 56) + 'px';
    void w;
  });
  fridge.on(() => void draw());
  const show = () => { win.show(); void draw(); };
  const origShow = win.show.bind(win);
  win.show = () => { origShow(); void draw(); };
  return { win, show, draw, grab: doGrab, get selected() { return items.find((x) => x.id === sel) ?? null; }, applyById: async (id: string, shotId: string | null) => { const it = await fridge.get(id); if (it) app.say(await applyItem(app, fridge, it, shotId)); } };
}
