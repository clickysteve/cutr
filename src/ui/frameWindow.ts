/**
 * FRAME CONTROL: the window. Mode (FREE / PROTECTED / STRICT), edge fill and the individual
 * features, for the whole project, a scene or a shot (an override; INHERIT removes it). BYPASS
 * is saved with the project; COMPARE shows the picture without Frame Control while it is on.
 * The report says what Frame Control is changing on the frame at the playhead.
 */
import type { App } from '../app/app';
import { allowed, EDGE_FILLS, FRAME_FEATURES, FRAME_MODES, frameChanges, resolveFrame } from '../control/frame';
import type { EdgeFill, FrameFeature, FrameMode, FrameOverride, FrameSettings, ProjectControls } from '../control/types';
import { buildTimeline, evaluate } from '../timeline/evaluate';
import { el, setTip } from './dom';
import { check, heading, seg } from './kit';
import { Button } from './widgets';
import type { Workspace } from './workspace';

type Scope = 'project' | 'scene' | 'shot';

export function frameWindow(ws: Workspace, app: App) {
  const win = ws.add({ id: 'frame', title: 'FRAME CONTROL', x: 520, y: 40, w: 372, h: 330, closable: true, open: false });
  const b = win.body;
  let scope: Scope = 'project';

  const target = () => {
    if (scope === 'scene') {
      const id = [...app.selection.scenes][0] ?? app.timeline.shots.find((s) => app.preview.time >= s.shot.start && app.preview.time < s.shot.end)?.scene.id;
      return id ?? null;
    }
    if (scope === 'shot') return [...app.selection.shots][0] ?? app.shotAt(app.preview.time);
    return 'project';
  };
  const sceneOfShot = (shotId: string) => app.project.scenes.find((sc) => sc.shots.some((s) => s.id === shotId))?.id;

  /** The settings in force at the current scope (the chain above it resolved). */
  function effective(): FrameSettings {
    const c = app.controls;
    const id = target();
    if (scope === 'project' || !id) return c.frame;
    if (scope === 'scene') return resolveFrame(c.frame, c.frameScenes[id]);
    return resolveFrame(c.frame, c.frameScenes[sceneOfShot(id) ?? ''], c.frameShots[id]);
  }
  function override(): FrameOverride | null {
    const id = target();
    if (scope === 'project' || !id) return null;
    return (scope === 'scene' ? app.controls.frameScenes[id] : app.controls.frameShots[id]) ?? {};
  }
  function edit(label: string, fn: (c: ProjectControls, id: string) => void): void {
    const id = target();
    if (!id) return app.say(`Select a ${scope} first (or put the playhead on one).`);
    const c = structuredClone(app.controls);
    fn(c, id);
    app.setControls(c, label);
  }
  function writeOverride(c: ProjectControls, id: string, f: (o: FrameOverride) => void): void {
    const map = scope === 'scene' ? c.frameScenes : c.frameShots;
    const o = { ...(map[id] ?? {}) };
    f(o);
    if (o.allow && !Object.keys(o.allow).length) delete o.allow;
    if (!o.mode && !o.allow && !o.edgeFill) delete map[id];
    else map[id] = o;
  }

  el('div', 'label small', b, [6, 7], 'APPLIES TO');
  const scopeSeg = seg<Scope>(b, 70, 4, 180, 14, [
    { id: 'project', label: 'PROJECT', tip: 'Settings for the whole video.' },
    { id: 'scene', label: 'SCENE', tip: 'An override for the selected scene (or the one at the playhead).' },
    { id: 'shot', label: 'SHOT', tip: 'An override for the selected shot (or the one at the playhead).' },
  ], () => scope, (v) => { scope = v; refresh(); });
  const tgt = el('div', 'label small', b, [256, 7, 110]);

  el('div', 'label small', b, [6, 25], 'MODE');
  const modeOpts = [...FRAME_MODES.map((m) => ({ id: m.id as FrameMode | 'inherit', label: m.label, tip: m.tip })), { id: 'inherit' as const, label: 'INHERIT', tip: 'No override: use the settings above this scope.' }];
  const modeSeg = seg<FrameMode | 'inherit'>(b, 70, 22, 296, 14, modeOpts, () => (scope === 'project' ? app.controls.frame.mode : override()?.mode ?? 'inherit'), (v) => {
    if (scope === 'project') {
      if (v === 'inherit') return;
      edit('frame mode', (c) => (c.frame = { mode: v, allow: {}, edgeFill: v === 'free' ? 'black' : c.frame.edgeFill === 'black' ? 'overscan' : c.frame.edgeFill }));
    } else edit('frame mode', (c, id) => writeOverride(c, id, (o) => { if (v === 'inherit') delete o.mode; else { o.mode = v; delete o.allow; } }));
  });

  el('div', 'label small', b, [6, 43], 'EDGE FILL');
  const fillSeg = seg<EdgeFill>(b, 70, 40, 296, 14, EDGE_FILLS.map((f) => ({ id: f.id, label: f.label, tip: f.tip })), () => effective().edgeFill, (v) => {
    if (scope === 'project') edit('edge fill', (c) => (c.frame.edgeFill = v));
    else edit('edge fill', (c, id) => writeOverride(c, id, (o) => (o.edgeFill = v)));
  });

  heading(b, 6, 60, 360, 'MAY REACH THE FRAME (TICKED) · SWITCHED OFF (CLEAR)');
  const checks = FRAME_FEATURES.map((f, i) => {
    const col = i % 2, row = Math.floor(i / 2);
    return check(b, 8 + col * 182, 76 + row * 14, 176, f.label, f.tip, () => allowed(effective(), f.id), (v) => {
      if (scope === 'project') edit(`${f.label.toLowerCase()}`, (c) => { if (c.frame.mode === 'free' && !v) c.frame = { ...c.frame, mode: 'protected', allow: Object.fromEntries(FRAME_FEATURES.map((x) => [x.id, true])) as Record<FrameFeature, boolean>, edgeFill: 'overscan' }; c.frame.allow = { ...c.frame.allow, [f.id]: v }; });
      else edit(`${f.label.toLowerCase()}`, (c, id) => writeOverride(c, id, (o) => {
        const eff = effective();
        if (eff.mode === 'free' && !v) { o.mode = 'protected'; o.allow = Object.fromEntries(FRAME_FEATURES.map((x) => [x.id, true])) as Record<FrameFeature, boolean>; }
        o.allow = { ...(o.allow ?? {}), [f.id]: v };
      }));
    });
  });

  const by = 76 + 10 * 14 + 4;
  new Button(b, [6, by, 70, 16], 'RESET', {
    tip: 'Back to the defaults: PROJECT returns to PROTECTED with every switch at its default; SCENE and SHOT remove their override.',
    onPress: () => {
      if (scope === 'project') edit('reset frame control', (c) => (c.frame = { mode: 'protected', allow: {}, edgeFill: 'overscan' }));
      else edit('reset frame override', (c, id) => { delete (scope === 'scene' ? c.frameScenes : c.frameShots)[id]; });
    },
  });
  new Button(b, [80, by, 82, 16], 'ALL OFF', {
    tip: 'Switch every outer-frame feature off at this scope.',
    onPress: () => {
      const all = Object.fromEntries(FRAME_FEATURES.map((x) => [x.id, false])) as Record<FrameFeature, boolean>;
      if (scope === 'project') edit('all frame features off', (c) => (c.frame = { mode: c.frame.mode === 'free' ? 'protected' : c.frame.mode, allow: all, edgeFill: c.frame.edgeFill === 'black' ? 'overscan' : c.frame.edgeFill }));
      else edit('all frame features off', (c, id) => writeOverride(c, id, (o) => { o.mode = effective().mode === 'free' ? 'protected' : effective().mode; o.allow = all; }));
    },
  });
  const bypassB = new Button(b, [166, by, 96, 16], 'BYPASS', {
    tip: 'Turn Frame Control off for the whole project without losing its settings (saved with the project, in renders too).',
    onPress: () => edit(app.controls.frameBypass ? 'frame control on' : 'bypass frame control', (c) => (c.frameBypass = !c.frameBypass)),
  });
  const cmpB = new Button(b, [266, by, 100, 16], 'COMPARE', {
    tip: 'Show the picture without Frame Control while this is on (the monitor only: not saved, not rendered).',
    onPress: () => app.setBypass('frame', !app.bypass.frame),
  });
  const report = el('div', 'note', b, [6, by + 22, 360, 60]);
  setTip(report, 'What Frame Control is changing on the frame at the playhead.');

  let reportTimer = 0;
  function updateReport(): void {
    window.clearTimeout(reportTimer);
    reportTimer = window.setTimeout(() => {
      const t = app.preview.time;
      if (!app.timeline.shots.length) {
        report.textContent = 'Direct a video to see what Frame Control changes.';
        return;
      }
      const a = evaluate(buildTimeline(app.project, app.analysis, { frame: true }), t);
      const p = evaluate(buildTimeline(app.project, app.analysis, {}), t);
      const ch = a.live.findIndex((l) => !l.key.startsWith('title:'));
      const changed = [...(ch >= 0 ? frameChanges(a.live[ch]!.params, p.live[ch]!.params) : []), ...frameChanges(a.master, p.master).map((k) => 'M.' + k)];
      const rel = changed.filter((k) => !/^(M\.)?(abMix|cdMix|busMix)$/.test(k));
      const fs = effective();
      const head = app.controls.frameBypass ? 'BYPASSED. ' : app.bypass.frame ? 'COMPARING (OFF). ' : '';
      report.textContent = head + (fs.mode === 'free' ? 'FREE: the picture is exactly as generated.' : rel.length ? `AT THE PLAYHEAD ${fs.mode.toUpperCase()} CHANGES: ${rel.join(', ')}. Edge fill ${fs.edgeFill.toUpperCase()}${p.globals.edgeMode ? ` (BENDR edge mode ${p.globals.edgeMode})` : ''}.` : `${fs.mode.toUpperCase()}: nothing at the playhead needed changing.`);
    }, 120);
  }

  function refresh(): void {
    scopeSeg.update();
    modeSeg.update();
    fillSeg.update();
    modeSeg.buttons[3]!.disabled = scope === 'project';
    const id = target();
    tgt.textContent = scope === 'project' ? '' : id ? (scope === 'scene' ? app.project.sections.find((s) => app.project.scenes.find((sc) => sc.id === id)?.sectionId === s.id)?.label ?? id : `SHOT ${app.timeline.shots.findIndex((s) => s.baseId === id) + 1}`) : 'NOTHING SELECTED';
    for (const c of checks) c.update();
    bypassB.on = app.controls.frameBypass;
    cmpB.on = !!app.bypass.frame;
    win.setTitle(`FRAME CONTROL · ${app.controls.frameBypass ? 'BYPASSED' : app.controls.frame.mode.toUpperCase()}`);
    if (win.open) updateReport();
  }
  app.on((c) => {
    if (c.has('project') || c.has('selection')) refresh();
    else if (c.has('transport') && win.open && !app.preview.playing) updateReport();
  });
  refresh();
  return { win, refresh };
}
