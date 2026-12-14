/**
 * DIRECTOR: personality, the fourteen controls (generation inputs: they change what DIRECT and
 * the other commands make, not the picture directly), seed, reduced flashing, and the commands.
 */
import type { App } from '../app/app';
import { COMMANDS, type CommandId } from '../director/commands';
import { CONTROLS, flashRisk } from '../director/controls';
import { FEATURED } from '../director/personalities';
import { el, setTip } from './dom';
import { GemSelect } from './gemSelect';
import { Button, NumBox, RangeBar } from './widgets';
import type { Workspace } from './workspace';

export function directorWindow(ws: Workspace, app: App, extra: { editPersonality: () => void }) {
  const win = ws.add({ id: 'director', title: 'DIRECTOR', x: 906, y: 20, w: 370, h: 422 });
  const b = win.body;

  el('div', 'label', b, [6, 6], 'PERSONALITY');
  const pers = new GemSelect(b, [76, 3, 200, 15], {
    label: 'Director personality',
    tip: 'The director\'s taste: which looks, sources, transitions and rhythms it reaches for. Changing it sets the controls to its defaults; press DIRECT to generate.',
    onChange: (v) => app.setPersonality(v),
  });
  const editBtn = new Button(b, [280, 3, 84, 15], 'EDIT…', { tip: 'Edit, copy, save, import or export personalities.', onPress: () => extra.editPersonality() });
  void editBtn;
  const blurb = el('div', 'blurb', b, [6, 22, 358, 28]);

  const ranges: RangeBar[] = [];
  CONTROLS.forEach((c, i) => {
    const col = i < 7 ? 0 : 1;
    const row = i % 7;
    const x = 6 + col * 182, y = 52 + row * 22;
    const lab = el('div', 'label small ctl-label', b, [x, y + 3, 70], c.name);
    setTip(lab, c.tip + ' Double-click the bar to reset it to the personality\'s value.');
    const r = new RangeBar(b, [x + 72, y, 104, 16], {
      label: c.name,
      tip: c.tip,
      get: () => app.project.director.controls[c.id],
      set: (v, final) => {
        app.beginGesture(c.name);
        app.setControl(c.id, v);
        if (final) app.endGesture();
        refreshState();
      },
      format: (v) => String(Math.round(v * 100)),
    });
    // double-click the label resets (double-clicking the bar types a value, as everywhere)
    lab.addEventListener('dblclick', () => {
      app.beginGesture(c.name);
      app.setControl(c.id, app.personality.controls[c.id]);
      app.endGesture();
      r.update();
      refreshState();
    });
    r.el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      app.beginGesture(c.name);
      app.setControl(c.id, app.personality.controls[c.id]);
      app.endGesture();
      r.update();
    });
    ranges.push(r);
  });

  const y0 = 52 + 7 * 22 + 4;
  el('div', 'label', b, [6, y0 + 3], 'SEED');
  const seed = new NumBox(b, [40, y0, 64, 16], {
    label: 'Seed',
    tip: 'The seed. The same song, media, settings, seed and generator version always make the same video.',
    min: 1,
    max: 999999,
    get: () => app.project.director.seed,
    set: (v) => app.setSeed(v),
  });
  new Button(b, [108, y0, 40, 16], 'DICE', { tip: 'A new random seed (then press DIRECT).', onPress: () => app.setSeed(1 + Math.floor(Math.random() * 999_999)) });
  const flash = new Button(b, [154, y0, 120, 16], 'REDUCED FLASHING', {
    tip: 'On by default: no more than 3 hard cuts, flashes, strobes or inversions per second, and no full-screen white flashes. Turn off only if no viewer is sensitive to flashing.',
    onPress: () => app.setReducedFlashing(!app.project.director.reducedFlashing),
  });
  const useMedia = new Button(b, [278, y0, 86, 16], 'USE MEDIA', {
    tip: 'Use the footage and stills in the media pool. Off: only BENDR\'s own generators.',
    onPress: () => app.commit({ ...app.project, director: { ...app.project.director, useMedia: !app.project.director.useMedia } }, 'use media'),
  });

  const directBtn = new Button(b, [6, y0 + 24, 358, 34], 'DIRECT', { cls: 'direct', tip: COMMANDS[0]!.tip + ' (D)', onPress: () => app.command('direct') });
  const cmdBtns = new Map<CommandId, Button>();
  COMMANDS.slice(1).filter((c) => !c.id.startsWith('reroll')).forEach((c, i) => {
    const col = i % 5, row = Math.floor(i / 5);
    const w = 70;
    const btn = new Button(b, [6 + col * (w + 2), y0 + 62 + row * 20, w, 18], c.name === 'SURPRISE ME' ? 'SURPRISE' : c.name, { tip: c.tip + (c.key ? ` (${c.key})` : ''), onPress: () => app.command(c.id) });
    cmdBtns.set(c.id, btn);
  });
  // the independent rerolls: one domain each, everything else kept
  el('div', 'label small', b, [8, y0 + 107], 'REROLL');
  COMMANDS.filter((c) => c.id.startsWith('reroll')).forEach((c, i) => {
    const btn = new Button(b, [78 + i * 72, y0 + 104, 70, 18], c.name.replace(' REROLL', ''), { tip: c.tip, onPress: () => app.command(c.id) });
    cmdBtns.set(c.id, btn);
  });
  const note = el('div', 'note', b, [6, y0 + 126, 358, 24]);

  function refreshOptions(): void {
    const opts = app.personalities.map((p) => ({ value: p.id, label: p.name, group: p.builtIn ? (FEATURED.includes(p.id) ? 'FEATURED' : 'BUILT IN') : 'YOURS' }));
    opts.sort((a, b) => (a.group === b.group ? 0 : a.group === 'FEATURED' ? -1 : b.group === 'FEATURED' ? 1 : a.group === 'BUILT IN' ? -1 : 1));
    pers.setOptions(opts);
    pers.value = app.project.director.personality;
  }

  function refreshState(): void {
    const d = app.project.director;
    blurb.textContent = app.personality.blurb;
    flash.on = d.reducedFlashing;
    useMedia.on = d.useMedia;
    const can = app.canDirect;
    directBtn.disabled = !can;
    const hasScenes = app.project.scenes.length > 0;
    for (const [id, btn] of cmdBtns) btn.disabled = !can || (!hasScenes && id !== 'redirect' && id !== 'surprise');
    const sel = app.selection;
    const what = sel.shots.size ? `${sel.shots.size} shot${sel.shots.size > 1 ? 's' : ''}` : sel.scenes.size ? `${sel.scenes.size} scene${sel.scenes.size > 1 ? 's' : ''}` : sel.region ? 'the region' : 'everything';
    const warn = flashRisk(d.controls, d.reducedFlashing);
    note.textContent = !can ? 'Load a song: the director needs its length and structure.' : warn ? warn : app.stale ? 'Settings changed. Press DIRECT (or MUTATE / REMIX) to apply them.' : hasScenes ? `Commands act on ${what}.` : 'Press DIRECT.';
    note.classList.toggle('warn', !!warn);
    directBtn.el.classList.toggle('pulse', can && (!hasScenes || app.stale));
    directBtn.text = sel.region ? 'DIRECT REGION' : 'DIRECT';
  }

  app.on((c) => {
    if (c.has('project')) {
      refreshOptions();
      for (const r of ranges) r.update();
      seed.update?.();
    }
    if (c.has('project') || c.has('selection') || c.has('song')) refreshState();
  });
  refreshOptions();
  refreshState();
  return { win, refresh: () => { refreshOptions(); refreshState(); } };
}
