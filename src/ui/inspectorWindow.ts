/**
 * SHOT: the selected shot. Change its source and transition, lock it, re-roll it (RETAKE),
 * split, delete or duplicate it, toggle its automation lanes, or edit its look in BENDR.
 */
import type { App } from '../app/app';
import { fmtTime } from '../app/app';
import { PATTERNS } from '../director/director';
import type { Shot, ShotSource, Transition, TransitionKind } from '../project/schema';
import { deleteShot, duplicateShot, findShot, replaceSource, setTransition, splitShot, updateShot } from '../timeline/edit';
import { promptDialog } from './dialogs';
import { el, setTip } from './dom';
import { GemSelect } from './gemSelect';
import { Button, NumBox, RangeBar } from './widgets';
import type { Workspace } from './workspace';

export const SHAPES = ['SCAN', 'RADIAL', 'SPIRAL', 'PLASMA', 'LISSAJOUS', 'RINGS', 'STARBURST', 'GRID', 'TUNNEL', 'CELLS', 'INTERFERE', 'POLYGON'];
export const MIXMODES = ['DISSOLVE', 'WIPE H', 'WIPE V', 'DIAGONAL', 'BOX', 'CIRCLE', 'SPLIT H', 'SPLIT V', 'BLINDS V', 'BLINDS H', 'CLOCK', 'DIAG BARS', 'BLOCKS', 'SLIDE L', 'SLIDE R', 'SLIDE U', 'SLIDE D', 'STRETCH L', 'STRETCH R', 'STRETCH U', 'STRETCH D'];
const KINDS: TransitionKind[] = ['cut', 'mix', 'wipe', 'slide', 'stretch', 'key', 'melt', 'blend'];

function transitionOf(kind: TransitionKind, old: Transition): Transition {
  const t: Transition = { ...old, kind, mixMode: 0, mixBlend: 0, mixKey: 0, meltMode: 0, params: {}, duration: kind === 'cut' ? 0 : old.duration || 0.5 };
  if (kind === 'wipe') t.mixMode = old.mixMode >= 1 && old.mixMode <= 12 ? old.mixMode : 1;
  if (kind === 'slide') t.mixMode = old.mixMode >= 13 && old.mixMode <= 16 ? old.mixMode : 13;
  if (kind === 'stretch') t.mixMode = old.mixMode >= 17 ? old.mixMode : 17;
  if (kind === 'key') {
    t.mixKey = 1;
    t.params = { mixKeyThresh: 0.5, mixKeySoft: 0.2 };
  }
  if (kind === 'blend') t.mixBlend = old.mixBlend || 1;
  if (kind === 'melt') t.meltMode = old.meltMode;
  return t;
}

export function inspectorWindow(ws: Workspace, app: App, actions: { editInBendr: (shotId: string) => void; savePatch: (shotId: string) => void }) {
  const win = ws.add({ id: 'inspector', title: 'SHOT', x: 906, y: 140, w: 300, h: 280, closable: true, open: false });
  const b = win.body;
  let shown = '';

  const cur = (): Shot | null => {
    const id = [...app.selection.shots][0];
    return id ? (findShot(app.project, id)?.shot ?? null) : null;
  };
  const apply = (fn: (id: string) => ReturnType<typeof updateShot>, label: string) => {
    const s = cur();
    if (s) app.commit(fn(s.id), label);
  };

  function build(): void {
    b.replaceChildren();
    const s = cur();
    shown = s ? s.id : '';
    if (!s) {
      el('div', 'label small wrap', b, [6, 6, 286], 'Select a shot on the timeline (click it in the SHOTS lane; double-click opens this window).');
      return;
    }
    const ts = app.timeline.shots.find((x) => x.shot.id === s.id);
    const scene = findShot(app.project, s.id)?.scene;
    const sec = app.project.sections.find((x) => x.id === scene?.sectionId);
    el('div', 'label', b, [6, 4, 286], `SHOT ${(ts?.index ?? 0) + 1}  ${sec?.label ?? ''}  ${fmtTime(s.start, app.project.output.fps)}-${fmtTime(s.end, app.project.output.fps)}  CH ${ts?.channel ?? ''}  TAKE ${s.take}`);

    // source
    let y = 20;
    el('div', 'label small', b, [6, y + 3], 'SOURCE');
    const kinds = [
      { value: 'pattern', label: 'PATTERN' },
      { value: 'synth', label: 'SYNTH' },
      { value: 'media', label: 'MEDIA', disabled: !app.project.media.some((m) => m.kind === 'video' || m.kind === 'image') },
      { value: 'text', label: 'TEXT' },
      ...(s.source.kind === 'feed' ? [{ value: 'feed', label: 'FEED' }] : []),
      ...(s.source.kind === 'glsl' ? [{ value: 'glsl', label: 'GLSL' }] : []),
    ];
    new GemSelect(b, [52, y, 80, 15], {
      label: 'Source kind',
      tip: 'What the shot shows: a BENDR test pattern, a BENDR synth generator, imported media, or text.',
      options: kinds,
      value: s.source.kind,
      onChange: (v) => {
        let src: ShotSource;
        if (v === 'pattern') src = { kind: 'pattern', pattern: 'bars' };
        else if (v === 'synth') src = { kind: 'synth', shape: 3, wave: 0, col: 1, gen: {} };
        else if (v === 'media') {
          const m = app.project.media.find((x) => (x.kind === 'video' || x.kind === 'image') && !x.excluded)!;
          src = { kind: 'media', mediaId: m.id, in: m.in, speed: m.speed, reverse: m.reverse, freeze: m.freeze };
        } else src = { kind: 'text', text: { body: app.project.name } };
        apply((id) => replaceSource(app.project, id, src), 'change source');
      },
    });
    const src = s.source;
    if (src.kind === 'pattern') {
      new GemSelect(b, [136, y, 156, 15], { label: 'Pattern', options: PATTERNS.map((p) => ({ value: p, label: p.toUpperCase() })), value: src.pattern, onChange: (v) => apply((id) => replaceSource(app.project, id, { kind: 'pattern', pattern: v }), 'pattern') });
    } else if (src.kind === 'synth') {
      new GemSelect(b, [136, y, 156, 15], { label: 'Synth shape', options: SHAPES.map((n, i) => ({ value: String(i), label: n })), value: String(src.shape), onChange: (v) => apply((id) => replaceSource(app.project, id, { ...src, shape: Number(v) }), 'synth shape') });
    } else if (src.kind === 'media') {
      new GemSelect(b, [136, y, 156, 15], {
        label: 'Media item',
        options: app.project.media.filter((m) => m.kind === 'video' || m.kind === 'image').map((m) => ({ value: m.id, label: m.name })),
        value: src.mediaId,
        onChange: (v) => {
          const m = app.project.media.find((x) => x.id === v)!;
          apply((id) => replaceSource(app.project, id, { kind: 'media', mediaId: m.id, in: m.in, speed: m.speed, reverse: m.reverse, freeze: m.freeze }), 'media');
        },
      });
    } else if (src.kind === 'text') {
      new Button(b, [136, y, 156, 15], 'EDIT TEXT…', {
        tip: 'The words BENDR\'s text source draws.',
        onPress: async () => {
          const t = await promptDialog(document.getElementById('screen')!, 'Text for this shot:', String(src.text.body ?? ''));
          if (t !== null) apply((id) => replaceSource(app.project, id, { kind: 'text', text: { ...src.text, body: t } }), 'text');
        },
      });
    }

    // transition
    y += 20;
    el('div', 'label small', b, [6, y + 3], 'IN');
    new GemSelect(b, [52, y, 80, 15], {
      label: 'Transition',
      tip: 'How this shot arrives from the previous one (BENDR\'s mixer: dissolves, wipes, slides, stretches, keys, melts, blends).',
      options: KINDS.map((k) => ({ value: k, label: k.toUpperCase() })),
      value: s.transition.kind,
      onChange: (v) => apply((id) => setTransition(app.project, id, transitionOf(v as TransitionKind, s.transition)), 'transition'),
    });
    if (s.transition.kind !== 'cut') {
      new NumBox(b, [136, y, 56, 15], {
        label: 'Transition length (ms)',
        tip: 'Transition length in milliseconds. The transition ends exactly on the cut.',
        min: 20,
        max: 8000,
        pxPerUnit: 0.05,
        get: () => Math.round((cur()?.transition.duration ?? 0) * 1000),
        set: (v) => apply((id) => setTransition(app.project, id, { ...s.transition, duration: v / 1000 }), 'transition length'),
        format: (v) => v + 'MS',
      });
      if (['wipe', 'slide', 'stretch'].includes(s.transition.kind)) {
        const range = s.transition.kind === 'wipe' ? [1, 12] : s.transition.kind === 'slide' ? [13, 16] : [17, 20];
        new GemSelect(b, [196, y, 96, 15], {
          label: 'Wipe pattern',
          options: MIXMODES.map((n, i) => ({ value: String(i), label: n })).slice(range[0], range[1]! + 1),
          value: String(s.transition.mixMode),
          onChange: (v) => apply((id) => setTransition(app.project, id, { ...s.transition, mixMode: Number(v) }), 'wipe pattern'),
        });
      }
    }

    // look
    y += 20;
    const look = el('div', 'label small wrap', b, [6, y + 2, 286, 20], `LOOK: ${s.patch ? 'BENDR PATCH (edited in BENDR)' : s.look.ingredients.join(', ').toUpperCase() || 'PLAIN'}`);
    setTip(look, 'The look\'s ingredients (combinations of BENDR parameters). MUTATE nudges them; EDIT IN BENDR replaces them with your own patch.');

    // automation lanes
    y += 24;
    el('div', 'label small', b, [6, y], 'AUTOMATION');
    y += 12;
    s.automation.slice(0, 4).forEach((a, i) => {
      const on = new Button(b, [6, y, 16, 14], '', {
        tip: 'Enable or disable this lane',
        onPress: () => apply((id) => updateShot(app.project, id, { automation: s.automation.map((x, j) => (j === i ? { ...x, enabled: !x.enabled } : x)) }), 'automation'),
      });
      on.on = a.enabled;
      el('div', 'label small', b, [26, y + 3, 150], `${a.target.replace(/^ch\./, '').replace(/^M\./, 'OUT ')} <- ${a.source}`.toUpperCase());
      new RangeBar(b, [180, y, 112, 14], {
        label: 'Automation amount',
        tip: 'How far the music moves the parameter.',
        get: () => Math.min(1, Math.abs(cur()?.automation[i]?.amount ?? 0)),
        set: (v, final) => {
          app.beginGesture('automation amount');
          const sh = cur();
          if (sh) app.commit(updateShot(app.project, sh.id, { automation: sh.automation.map((x, j) => (j === i ? { ...x, amount: Math.sign(x.amount || 1) * v } : x)) }), null);
          if (final) app.endGesture();
        },
        format: (v) => String(Math.round(v * 100)),
      });
      y += 16;
    });
    if (!s.automation.length) {
      el('div', 'label small', b, [6, y + 2], 'NONE');
      y += 14;
    }

    // actions
    const by = win.o.h - 18 - 40;
    const lock = new Button(b, [6, by, 56, 16], 'LOCK', { tip: 'Protect this shot from regeneration (K).', onPress: () => apply((id) => updateShot(app.project, id, { locked: !cur()?.locked }), 'lock') });
    lock.on = s.locked;
    new Button(b, [64, by, 56, 16], 'RETAKE', { tip: 'Re-roll this shot only (R).', onPress: () => app.command('retake') });
    new Button(b, [122, by, 56, 16], 'SPLIT', { tip: 'Split at the playhead (S on the timeline is RESHOOT; use this or EDIT > SPLIT).', onPress: () => apply((id) => splitShot(app.project, id, app.preview.time), 'split') });
    new Button(b, [180, by, 56, 16], 'DELETE', { tip: 'Delete; the neighbour takes its time.', onPress: () => apply((id) => deleteShot(app.project, id), 'delete shot') });
    new Button(b, [238, by, 54, 16], 'DUP', { tip: 'Copy this shot over the next one.', onPress: () => apply((id) => duplicateShot(app.project, id), 'duplicate') });
    new Button(b, [100, by + 20, 92, 16], 'SAVE AS PATCH…', { tip: 'Save this shot on its own as a BENDR patch file (BENDR\'s LOAD opens it).', onPress: () => actions.savePatch(s.id) });
    new Button(b, [6, by + 20, 92, 16], 'EDIT IN BENDR…', { tip: 'Open this shot\'s look in BENDR\'s own interface, then apply it back.', onPress: () => actions.editInBendr(s.id) });
    const clearB = new Button(b, [194, by + 20, 98, 16], 'CLEAR EDITS', {
      tip: 'Let regeneration replace this shot again (removes the edited mark and any BENDR patch).',
      onPress: () => {
        const sh = cur();
        if (!sh) return;
        app.commit({ ...app.project, scenes: app.project.scenes.map((sc) => ({ ...sc, shots: sc.shots.map((x) => (x.id === sh.id ? { ...x, edited: false, patch: undefined } : x)) })) }, 'clear hand edits');
      },
    });
    clearB.disabled = !s.edited && !s.patch;
    setTip(b, '');
  }

  app.on((c) => {
    if (!win.open) return;
    if (c.has('selection') || c.has('project')) {
      const s = cur();
      // rebuild unless a value in this window is being dragged
      if ((s?.id ?? '') !== shown || c.has('project')) {
        if (!b.querySelector('.editing, .range:active, .num:active')) build();
      }
    }
  });
  build();
  return {
    win,
    show: () => {
      win.show();
      build();
    },
  };
}
