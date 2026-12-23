/**
 * RETURN FROM BENDR: what came back, what changed, what conflicts with edits made in CUTR since it
 * was sent, and how to bring it in (REPLACE, OVERLAY, MERGE, or THE FRIDGE). One undo step.
 * See src/bendr/returns.ts.
 */
import type { App } from '../app/app';
import { applyReturn, fridgeItemFor, readReturn, type ReturnChoice, type ReturnInfo } from '../bendr/returns';
import type { BendrPatch } from '../bendr/types';
import type { Fridge } from '../fridge/fridge';
import { alertDialog, confirmDialog, openDialog } from './dialogs';
import { el, esc } from './dom';

const CHOICES: { id: ReturnChoice; label: string; tip: string }[] = [
  { id: 'replace', label: 'REPLACE SELECTED TREATMENT', tip: 'The BENDR performance plays the span in full, as BENDR plays it. The shots underneath stay as they were: bypass it to compare.' },
  { id: 'overlay', label: 'APPLY AS PERFORMANCE OVERLAY', tip: 'Only what you changed in BENDR plays over the span; everything else stays CUTR\'s own.' },
  { id: 'merge', label: 'MERGE COMPATIBLE CHANGES', tip: 'Steady changes go into the shots, the Colour Lab and Frame Control as ordinary CUTR edits; movement plays as an overlay.' },
  { id: 'fridge', label: 'SAVE RETURNED TREATMENT TO THE FRIDGE', tip: 'Keep it in THE FRIDGE as a patch. The project does not change.' },
];

export async function returnDialog(screen: HTMLElement, app: App, patch: BendrPatch, fridge: Fridge): Promise<void> {
  const info = readReturn(app.project, app.analysis, patch, app.selection.region);
  if (!info.ok) return void alertDialog(screen, `<b>RETURN FROM BENDR</b><br>${esc(info.problem ?? 'This is not a performance CUTR can use.')}`);
  let choice = (info.edited ? 'merge' : 'replace') as ReturnChoice;
  let bendrWins = false;
  const n = info.changed.length;
  const lines: string[] = [];
  lines.push(`${info.start.toFixed(2)} to ${info.end.toFixed(2)} s · ${info.frames} keyframes${info.provenance?.preroll ? ` · ${info.provenance.preroll.toFixed(2)} s pre-roll` : ''}`);
  lines.push(info.changeUnknown ? 'BENDR did not send the take as it was sent, so every control counts as changed.'
    : n ? `Changed in BENDR: ${changedParts(info).join(', ')}.` : 'Nothing was changed in BENDR.');
  if (info.provenance && !info.sameProject) lines.push(`<b>It was sent from another project${info.provenance.projectName ? ` (${esc(info.provenance.projectName)})` : ''}.</b> It goes at the same times here.`);
  if (!info.provenance) lines.push('It did not come from CUTR: it goes at the selected region.');
  if (info.edited) lines.push(`<b>CONFLICT:</b> this span was edited in CUTR after it was sent.${info.conflicts.length ? ` ${info.conflicts.length} control${info.conflicts.length === 1 ? ' was' : 's were'} changed on both sides: ${esc(info.conflicts.slice(0, 8).join(', '))}${info.conflicts.length > 8 ? '…' : ''}.` : ' No control was changed on both sides.'} CUTR keeps its own edits unless you say otherwise.`);
  const go = await openDialog<boolean>(screen, `<b>RETURN FROM BENDR</b> · ${esc(info.name)}`, [{ label: 'Cancel', value: false }, { label: 'Apply', value: true, isDefault: true }], false, (box) => {
    el('div', 'dinfo', box).innerHTML = lines.join('<br>');
    for (const c of CHOICES) {
      const row = el('label', 'drow', box);
      const r = el('input', '', row) as HTMLInputElement;
      r.type = 'radio';
      r.name = 'retchoice';
      r.value = c.id;
      r.checked = c.id === choice;
      r.addEventListener('change', () => (choice = c.id));
      el('span', '', row, undefined, ' ' + c.label).title = c.tip;
    }
    if (info.conflicts.length) {
      const row = el('label', 'drow', box);
      const cb = el('input', '', row) as HTMLInputElement;
      cb.type = 'checkbox';
      cb.name = 'bendrwins';
      cb.addEventListener('change', () => (bendrWins = cb.checked));
      el('span', '', row, undefined, ' WHERE BOTH CHANGED, BENDR\'S VERSION WINS');
    }
    el('div', 'dinfo', box).textContent = 'The arrangement underneath is never changed by REPLACE or OVERLAY: switch the performance off (BENDR > PERFORMANCES) to hear and see the original. EDIT > UNDO takes the whole return back.';
  }, 460);
  if (!go) return;
  if (choice === 'fridge') {
    await fridge.put(fridgeItemFor(app.project, patch, info));
    app.say(`"${info.name}" is in THE FRIDGE. The project is unchanged.`);
    return;
  }
  if (choice === 'replace' && info.conflicts.length && !bendrWins) {
    const ok = await confirmDialog(screen, `REPLACE plays BENDR's performance in full, so it covers ${info.conflicts.length} edit${info.conflicts.length === 1 ? '' : 's'} you made in CUTR since sending. They are kept underneath and come back when the performance is switched off.`, 'Replace');
    if (!ok) return;
  }
  const r = applyReturn(app.project, app.analysis, patch, info, choice, { keepCutr: !bendrWins });
  app.commit(r.project, 'return from BENDR');
  app.say(r.report.join(' '));
}

/** What BENDR changed, in words: "3 controls, the GRADE". */
function changedParts(info: ReturnInfo): string[] {
  const a = info.areas;
  const out: string[] = [];
  if (a.controls) out.push(`${a.controls} control${a.controls === 1 ? '' : 's'}`);
  if (a.grade) out.push('the GRADE');
  if (a.guard) out.push('the FRAME GUARD');
  if (a.sources) out.push('sources');
  return out;
}
