/**
 * HOLD…: carry the selected shot (or the one at the playhead) across more of the song.
 * Length, behaviour and what happens when footage runs out; the result shows on the timeline as
 * a bar over the shots it holds across. RELEASE gives back exactly what was there.
 */
import type { App } from '../app/app';
import { holdEnd, HOLD_BEHAVIOURS, HOLD_RUNOUTS } from '../control/hold';
import type { Hold, HoldBehaviour, HoldRunout } from '../control/types';
import { newId } from '../util/rng';
import { openDialog } from './dialogs';
import { el, setTip } from './dom';

type Length = 1 | 2 | 4 | 8 | 16 | 'section' | 'song' | 'region' | 'custom';
const LENGTHS: { id: Length; label: string; tip: string }[] = [
  { id: 1, label: '1 BAR', tip: 'Hold for one bar.' },
  { id: 2, label: '2 BARS', tip: 'Hold for two bars.' },
  { id: 4, label: '4 BARS', tip: 'Hold for four bars.' },
  { id: 8, label: '8 BARS', tip: 'Hold for eight bars.' },
  { id: 16, label: '16 BARS', tip: 'Hold for sixteen bars.' },
  { id: 'section', label: 'END OF SECTION', tip: 'Hold to the end of the section the shot is in.' },
  { id: 'song', label: 'END OF SONG', tip: 'Hold to the end of the song.' },
  { id: 'region', label: 'THE REGION', tip: 'Hold across the selected region (shift-drag the ruler).' },
  { id: 'custom', label: 'SECONDS…', tip: 'Hold for a number of seconds.' },
];

/** The shot a hold would carry: the selected one, or the one at the playhead. */
export function holdShot(app: App): string | null {
  return [...app.selection.shots][0] ?? app.shotAt(app.preview.time);
}

/** Work out the hold's span from the shot and the chosen length. */
export function holdSpan(app: App, shotId: string, len: Length, seconds = 4): { start: number; end: number } | null {
  const sh = app.project.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
  if (!sh) return null;
  const tl = app.timeline;
  const dur = tl.duration;
  if (len === 'region') {
    const r = app.selection.region;
    if (!r) return null;
    return { start: Math.min(sh.start, r.start), end: Math.max(r.end, sh.end) };
  }
  if (len === 'custom') return { start: sh.start, end: Math.min(dur, sh.start + Math.max(0.1, seconds)) };
  const what = len === 'section' || len === 'song' ? len : len;
  const tempo = tl.tempo;
  let end = holdEnd(app.project, (t) => tempo.barAt(t), (b) => tempo.barTime(b), tempo.free, sh.start, what, dur);
  // a hold is longer than the shot: count from where the shot ends if it already covers it
  if (end <= sh.end + 0.05 && typeof what === 'number') end = holdEnd(app.project, (t) => tempo.barAt(t), (b) => tempo.barTime(b), tempo.free, sh.end, what, dur);
  return { start: sh.start, end: Math.max(end, sh.end) };
}

export function addHold(app: App, h: Omit<Hold, 'id'>): void {
  const c = structuredClone(app.controls);
  c.holds = [...c.holds.filter((x) => x.shotId !== h.shotId), { ...h, id: newId('hold') }].sort((a, b) => a.start - b.start);
  app.setControls(c, `hold ${h.behaviour}`);
}

/** RELEASE: the shots under the hold come back exactly as they were. */
export function releaseHold(app: App, shotId: string | null): boolean {
  const c = structuredClone(app.controls);
  const t = app.preview.time;
  const before = c.holds.length;
  c.holds = c.holds.filter((h) => (shotId ? h.shotId !== shotId : !(t >= h.start && t < h.end)));
  if (c.holds.length === before) return false;
  app.setControls(c, 'release hold');
  return true;
}

export function holdFor(app: App, shotId: string | null): Hold | null {
  const t = app.preview.time;
  return app.controls.holds.find((h) => (shotId ? h.shotId === shotId : t >= h.start && t < h.end)) ?? null;
}

export async function holdDialog(screen: HTMLElement, app: App): Promise<void> {
  const shotId = holdShot(app);
  if (!shotId) return app.say('Select a shot to hold (or put the playhead on one).');
  const existing = holdFor(app, shotId);
  let len = 4 as Length;
  let behaviour: HoldBehaviour = existing?.behaviour ?? 'continue';
  let runout: HoldRunout = existing?.runout ?? 'loop';
  let protect = existing?.protect ?? true;
  const ui: { secs: HTMLInputElement | null } = { secs: null };
  const i = app.timeline.shots.findIndex((s) => s.baseId === shotId);
  const ok = await openDialog<boolean>(screen, `<b>HOLD</b> SHOT ${i + 1}<br>Carry this shot across more of the song. The shots it covers are kept: RELEASE brings them back.`, [{ label: 'Cancel', value: false }, { label: existing ? 'Change Hold' : 'Hold', value: true, isDefault: true }], false, (box) => {
    const group = <T,>(title: string, opts: { id: T; label: string; tip: string }[], get: () => T, set: (v: T) => void) => {
      el('div', 'kit-head', box, undefined, title).style.position = 'static';
      const row = el('div', 'hold-row', box);
      Object.assign(row.style, { display: 'flex', flexWrap: 'wrap', gap: '3px', margin: '2px 0 6px' });
      const btns: HTMLButtonElement[] = [];
      const upd = () => btns.forEach((b, k) => b.classList.toggle('on', opts[k]!.id === get()));
      for (const o of opts) {
        const b = el('button', 'mbutton small', row, undefined, o.label);
        b.type = 'button';
        setTip(b, o.tip);
        b.addEventListener('click', () => { set(o.id); upd(); });
        btns.push(b);
      }
      upd();
      return row;
    };
    const lr = group('LENGTH', LENGTHS, () => len, (v) => { len = v; if (ui.secs) ui.secs.disabled = v !== 'custom'; });
    const secs = (ui.secs = el('input', 'mtext', lr));
    secs.type = 'number';
    secs.min = '0.1';
    secs.step = '0.5';
    secs.value = '8';
    secs.style.width = '50px';
    secs.disabled = true;
    secs.setAttribute('aria-label', 'Hold length in seconds');
    group('BEHAVIOUR', HOLD_BEHAVIOURS, () => behaviour, (v) => (behaviour = v));
    group('WHEN FOOTAGE RUNS OUT', HOLD_RUNOUTS, () => runout, (v) => (runout = v));
    group('PROTECT', [{ id: true, label: 'PROTECTED', tip: 'Rerolls and regeneration leave the held shot alone (like LOCK).' }, { id: false, label: 'NOT PROTECTED', tip: 'Rerolls may change the held shot; the hold stays.' }], () => protect, (v) => (protect = v));
  }, 360);
  if (!ok) return;
  const span = holdSpan(app, shotId, len, Number(ui.secs?.value ?? 8));
  if (!span) return app.say(len === 'region' ? 'Choose a region first (shift-drag the ruler).' : 'That shot is gone.');
  addHold(app, { shotId, start: span.start, end: span.end, behaviour, runout, protect });
  app.say(`Holding shot ${i + 1} to ${span.end.toFixed(2)} s (${behaviour.toUpperCase()}). RELEASE HOLD gives the covered shots back.`);
}
