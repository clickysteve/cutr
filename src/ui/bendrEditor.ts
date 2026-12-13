/**
 * BENDR EDITOR: BENDR's own full interface, running in its own window (a second, separate
 * engine instance in editor mode), for detailed editing of a shot's look. CUTR loads the shot
 * into BENDR's channel A (its source, parameters at the shot's start, and the output section),
 * you edit with all of BENDR's controls, and APPLY TO SHOT stores the result as a BENDR patch
 * on the shot (BENDR's own patch format; CUTR's notes are kept beside it, never inside it).
 */
import type { App } from '../app/app';
import { BendrEngine } from '../bendr/adapter';
import { evaluate } from '../timeline/evaluate';
import { findShot, updateShot } from '../timeline/edit';
import { el } from './dom';
import { Button } from './widgets';
import type { Workspace } from './workspace';

export function bendrEditor(ws: Workspace, app: App) {
  const win = ws.add({ id: 'bendr', title: 'BENDR', x: 40, y: 40, w: 1200, h: 680, closable: true, open: false, resizable: true, minW: 640, minH: 400 });
  win.el.classList.add('bendr-editor');
  const tools = el('div', 'bendr-tools', win.body, [0, 0]);
  const host = el('div', 'bendr-host', win.body);
  const label = el('div', 'label small', tools, [300, 5, 600]);
  let engine: BendrEngine | null = null;
  let shotId: string | null = null;

  const applyBtn = new Button(tools, [2, 2, 120, 15], 'APPLY TO SHOT', {
    tip: 'Store BENDR\'s current state as this shot\'s look (a BENDR patch on channel A). The shot is marked as hand-edited so regeneration keeps it.',
    onPress: () => applyToShot(),
  });
  new Button(tools, [126, 2, 80, 15], 'REVERT', { tip: 'Load the shot into BENDR again.', onPress: () => void load() });
  new Button(tools, [210, 2, 80, 15], 'CLOSE', { tip: 'Close BENDR (unapplied changes are lost).', onPress: () => close() });

  function layout(): void {
    const w = win.o.w - 2, h = win.o.h - 18;
    tools.style.width = w + 'px';
    Object.assign(host.style, { left: '0px', top: '20px', width: w + 'px', height: h - 20 + 'px' });
  }
  ws.onResize('bendr', layout);
  layout();

  async function ensure(): Promise<BendrEngine> {
    if (engine) return engine;
    label.textContent = 'STARTING BENDR…';
    engine = await BendrEngine.create({ host, mode: 'editor' });
    return engine;
  }

  async function load(): Promise<void> {
    const e = await ensure();
    const b = e.bridge;
    b.resetAll();
    if (!shotId) {
      label.textContent = 'BENDR, AS IT IS. EXPORT PATCHES WITH BENDR\'S OWN SAVE.';
      applyBtn.disabled = true;
      return;
    }
    const found = findShot(app.project, shotId);
    if (!found) {
      label.textContent = 'THAT SHOT IS GONE.';
      applyBtn.disabled = true;
      return;
    }
    applyBtn.disabled = false;
    const { shot } = found;
    if (shot.patch) {
      b.applyPatch(shot.patch);
    } else {
      // the shot as the director made it, at its start
      const f = evaluate(app.timeline, Math.min(shot.end - 1e-3, shot.start + 1e-3));
      const st = f.live.find((l) => l.key === shot.id);
      if (st) {
        const src = st.source;
        if (src.kind === 'media') {
          const url = await app.library.url(src.mediaId);
          const kind = app.library.kind(src.mediaId);
          if (url && kind) await b.setSource('A', kind === 'video' ? { kind: 'video', url } : { kind: 'image', url, animated: app.library.animated(src.mediaId) });
        } else if (src.kind === 'pattern') await b.setSource('A', { kind: 'pattern', pattern: src.pattern });
        else if (src.kind === 'synth') await b.setSource('A', { kind: 'synth', genMode: { shape: src.shape, wave: src.wave, col: src.col } });
        else if (src.kind === 'text') await b.setSource('A', { kind: 'text', text: src.text });
        b.setChannelParams('A', st.params);
      }
      b.setMasterParams(f.master);
      b.setGlobals({ ...f.globals, bus1: ['A', 'B'], bus2: ['C', 'D'] });
    }
    const idx = app.timeline.shots.findIndex((x) => x.shot.id === shot.id);
    label.textContent = `SHOT ${idx + 1}: EDIT CHANNEL A AND THE OUTPUT SECTION, THEN APPLY TO SHOT.`;
  }

  function applyToShot(): void {
    if (!engine || !shotId) return;
    const patch = engine.bridge.capturePatch();
    patch.cutrChannel = 'A';
    app.commit(updateShot(app.project, shotId, { patch }), 'BENDR edit');
    app.say('Applied the BENDR patch to the shot. CLEAR HAND EDITS in the shot inspector gives it back to the director.');
  }

  function close(): void {
    win.close();
    engine?.bridge.pauseVideos();
  }

  return {
    win,
    async open(id: string | null): Promise<void> {
      shotId = id;
      win.show();
      try {
        await load();
      } catch (e) {
        label.textContent = `BENDR COULD NOT START: ${e instanceof Error ? e.message : String(e)}`;
      }
    },
    /** Apply a patch item from the media pool to the selected shot. */
    applyPoolPatch(): void {
      const id = [...app.selection.shots][0];
      const items = app.project.media.filter((m) => m.kind === 'patch' && m.patch);
      if (!id || !items.length) return;
      const m = items[0]!;
      const patch = { ...m.patch!, cutrChannel: typeof m.patch!.cutrChannel === 'string' ? m.patch!.cutrChannel : 'A' };
      app.commit(updateShot(app.project, id, { patch }), `apply ${m.name}`);
      app.say(`Applied ${m.name} to the shot (its channel A look).`);
    },
  };
}
