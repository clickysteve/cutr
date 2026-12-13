/**
 * MEDIA: the pool of footage, stills, BENDR patches and text the director can use. Files are
 * kept in this browser's storage by content hash (never in the project file). Select an item to
 * set how it is used: weighting, favourite, excluded, in point, speed, reverse, freeze, loop.
 */
import type { App } from '../app/app';
import { fmtTime } from '../app/app';
import { formatBytes } from '../media/store';
import type { MediaItem } from '../project/schema';
import { replaceSource } from '../timeline/edit';
import { el, esc, setTip } from './dom';
import { Button, NumBox, RangeBar } from './widgets';
import type { Workspace } from './workspace';

export function poolWindow(ws: Workspace, app: App, actions: { importMedia: () => void; relink: (m: MediaItem) => void }) {
  const win = ws.add({ id: 'pool', title: 'MEDIA', x: 4, y: 20, w: 250, h: 400, resizable: true, minW: 200, minH: 220 });
  const b = win.body;
  const tools = el('div', 'pool-tools', b, [0, 0]);
  new Button(tools, [2, 2, 64, 15], 'IMPORT…', { tip: 'Add video, stills, animated images, BENDR patches or text files (or drop them anywhere).', onPress: () => actions.importMedia() });
  const remove = new Button(tools, [68, 2, 56, 15], 'REMOVE', { tip: 'Remove the selected item from this project (its file stays in this browser\'s storage).', onPress: () => removeSel() });
  const assign = new Button(tools, [126, 2, 60, 15], 'TO SHOT', { tip: 'Use the selected item as the source of the selected shots.', onPress: () => assignSel() });
  const list = el('div', 'pool-list', b);
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Media pool');
  list.tabIndex = 0;
  const props = el('div', 'pool-props', b);
  let selected: string | null = null;

  const item = (): MediaItem | null => app.project.media.find((m) => m.id === selected) ?? null;

  function setItem(patch: Partial<MediaItem>, label: string | null): void {
    const id = selected;
    if (!id) return;
    app.commit({ ...app.project, media: app.project.media.map((m) => (m.id === id ? { ...m, ...patch } : m)) }, label);
  }

  function removeSel(): void {
    const m = item();
    if (!m) return;
    const used = app.project.scenes.some((sc) => sc.shots.some((s) => s.source.kind === 'media' && s.source.mediaId === m.id));
    app.commit({ ...app.project, media: app.project.media.filter((x) => x.id !== m.id) }, `remove ${m.name}`);
    selected = null;
    app.say(`Removed ${m.name}.${used ? ' Shots that used it now show static: RETAKE them or press DIRECT.' : ''}`);
  }

  function assignSel(): void {
    const m = item();
    if (!m || (m.kind !== 'video' && m.kind !== 'image')) return app.say('Choose a video or still in the pool first.');
    if (!app.selection.shots.size) return app.say('Select shots on the timeline first.');
    let p = app.project;
    for (const id of app.selection.shots) p = replaceSource(p, id, { kind: 'media', mediaId: m.id, in: m.in, speed: m.speed, reverse: m.reverse, freeze: m.freeze });
    app.commit(p, `use ${m.name}`);
  }

  // properties (rebuilt on selection)
  const PROPS_H = 124;
  const rows: { update(): void }[] = [];
  function buildProps(): void {
    props.replaceChildren();
    rows.length = 0;
    const m = item();
    if (!m) {
      el('div', 'label small', props, [4, 4, 230], app.project.media.length ? 'Select an item.' : 'No media yet. CUTR works from audio alone with BENDR\'s generators; add footage or stills for the director to use too.').classList.add('wrap');
      return;
    }
    el('div', 'label small', props, [4, 3, 232], `${m.kind.toUpperCase()}  ${m.width ? `${m.width}x${m.height}  ` : ''}${m.duration ? fmtTime(m.duration) + '  ' : ''}${formatBytes(m.bytes)}${m.missing ? '  MISSING' : ''}`);
    let y = 18;
    el('div', 'label small', props, [4, y + 3], 'WEIGHT');
    const w = new RangeBar(props, [54, y, 120, 15], {
      label: 'Weight',
      tip: 'How often the director picks this item (0 never, 100 normal, 200 twice as often).',
      get: () => (item()?.weight ?? 1) / 2,
      set: (v, final) => {
        app.beginGesture('weight');
        setItem({ weight: Math.round(v * 200) / 100 }, null);
        if (final) app.endGesture();
      },
      format: (v) => String(Math.round(v * 200)),
    });
    rows.push(w);
    const fav = new Button(props, [178, y, 56, 15], 'FAV', { tip: 'Favourite: the director uses it for the big moments.', onPress: () => setItem({ favourite: !item()?.favourite }, 'favourite') });
    fav.on = m.favourite;
    y += 19;
    const ex = new Button(props, [4, y, 60, 15], 'EXCLUDE', { tip: 'Keep it in the pool but never use it.', onPress: () => setItem({ excluded: !item()?.excluded }, 'exclude') });
    ex.on = m.excluded;
    if (m.kind === 'video') {
      const rev = new Button(props, [66, y, 40, 15], 'REV', { tip: 'Play backwards.', onPress: () => setItem({ reverse: !item()?.reverse }, 'reverse') });
      rev.on = m.reverse;
      const frz = new Button(props, [108, y, 50, 15], 'FREEZE', { tip: 'Hold one frame (the in point).', onPress: () => setItem({ freeze: !item()?.freeze }, 'freeze') });
      frz.on = m.freeze;
      const lp = new Button(props, [160, y, 40, 15], 'LOOP', { tip: 'Loop between in and out (off: hold the last frame).', onPress: () => setItem({ loop: !item()?.loop }, 'loop') });
      lp.on = m.loop;
      y += 19;
      el('div', 'label small', props, [4, y + 3], 'IN');
      rows.push(new NumBox(props, [22, y, 56, 15], { label: 'In point (seconds x10)', tip: 'In point, tenths of a second. Drag up/down or type.', min: 0, max: Math.floor((m.duration ?? 0) * 10), get: () => Math.round((item()?.in ?? 0) * 10), set: (v) => setItem({ in: v / 10 }, 'in point'), format: (v) => (v / 10).toFixed(1) }));
      el('div', 'label small', props, [84, y + 3], 'SPEED');
      rows.push(new NumBox(props, [120, y, 50, 15], { label: 'Speed (percent)', tip: 'Playback speed, percent.', min: 10, max: 400, get: () => Math.round((item()?.speed ?? 1) * 100), set: (v) => setItem({ speed: v / 100 }, 'speed'), format: (v) => v + '%' }));
    }
    if (m.kind === 'video' || m.kind === 'image') {
      // framing, through BENDR's own frame transform (it adds to what the look does)
      y += 19;
      el('div', 'label small', props, [4, y + 3], 'SIZE');
      rows.push(new NumBox(props, [30, y, 44, 15], { label: 'Size (percent)', tip: 'Scale the picture in the frame, percent. Above 100 crops in; below 100 shows the edges.', min: 13, max: 800, get: () => Math.round((item()?.scale ?? 1) * 100), set: (v) => setItem({ scale: v / 100 }, 'size'), format: (v) => v + '%' }));
      el('div', 'label small', props, [78, y + 3], 'X');
      rows.push(new NumBox(props, [88, y, 40, 15], { label: 'Position X (percent of the frame)', tip: 'Move the picture sideways, percent of the frame width (plus is right).', min: -100, max: 100, get: () => Math.round((item()?.x ?? 0) * 100), set: (v) => setItem({ x: v / 100 }, 'position') }));
      el('div', 'label small', props, [132, y + 3], 'Y');
      rows.push(new NumBox(props, [142, y, 40, 15], { label: 'Position Y (percent of the frame)', tip: 'Move the picture up or down, percent of the frame height (plus is up).', min: -100, max: 100, get: () => Math.round((item()?.y ?? 0) * 100), set: (v) => setItem({ y: v / 100 }, 'position') }));
      el('div', 'label small', props, [186, y + 3], 'ROT');
      rows.push(new NumBox(props, [206, y, 30, 15], { label: 'Rotation (degrees)', tip: 'Rotate the picture, degrees (plus is anticlockwise).', min: -180, max: 180, get: () => Math.round(item()?.rotation ?? 0), set: (v) => setItem({ rotation: v }, 'rotation') }));
    }
    if (m.missing) new Button(props, [4, y + 22, 90, 15], 'RELINK…', { tip: 'Point at the file again.', onPress: () => actions.relink(m) });
  }

  function renderList(): void {
    list.replaceChildren();
    for (const m of app.project.media) {
      const row = el('div', 'pool-row' + (m.id === selected ? ' sel' : '') + (m.excluded ? ' excluded' : '') + (m.missing ? ' missing' : ''), list);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(m.id === selected));
      const th = el('div', 'thumb', row);
      const url = app.library.thumbs.get(m.id);
      if (url) th.style.backgroundImage = `url(${url})`;
      else th.textContent = m.kind === 'patch' ? 'PATCH' : m.kind === 'text' ? 'TEXT' : m.missing ? '?' : '';
      const meta = el('div', 'meta', row);
      meta.innerHTML = `<b>${esc(m.name)}</b><br>${m.kind.toUpperCase()}${m.duration ? ' ' + fmtTime(m.duration) : ''}${m.favourite ? ' FAV' : ''}${m.excluded ? ' EXCL' : ''}${m.missing ? ' MISSING' : ''}`;
      setTip(row, `${m.name}. Click to select; drag the weight to change how often the director uses it.`);
      row.addEventListener('pointerdown', () => {
        selected = m.id;
        renderList();
        buildProps();
      });
    }
    remove.disabled = !selected;
    assign.disabled = !selected || !app.selection.shots.size;
  }

  function layout(): void {
    const w = win.o.w - 2, h = win.o.h - 18;
    tools.style.width = w + 'px';
    Object.assign(list.style, { left: '0px', top: '20px', width: w + 'px', height: Math.max(40, h - 20 - PROPS_H) + 'px' });
    Object.assign(props.style, { left: '0px', top: h - PROPS_H + 'px', width: w + 'px', height: PROPS_H + 'px' });
  }
  ws.onResize('pool', layout);
  app.on((c) => {
    if (c.has('project')) {
      if (selected && !item()) selected = null;
      renderList();
      buildProps();
    } else if (c.has('selection')) assign.disabled = !selected || !app.selection.shots.size;
  });
  layout();
  renderList();
  buildProps();
  return { win, refresh: () => { renderList(); buildProps(); } };
}
