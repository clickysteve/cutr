/**
 * BENDR > PERFORMANCES: the BENDR performances returned into the project. Each can be switched off
 * (the original plays), its overlay amount changed, sent back to BENDR, or removed; every change
 * is one undo step. COMPARE bypasses them all without changing the project.
 */
import type { App } from '../app/app';
import { removeOverlay, setOverlay } from '../bendr/returns';
import type { PerformanceOverlay } from '../project/schema';
import { openDialog } from './dialogs';
import { el, esc } from './dom';
import { RangeBar } from './widgets';

export interface PerformanceActions {
  /** send this performance's patch back to BENDR over the link */
  sendBack(o: PerformanceOverlay): void;
}

export async function performancesDialog(screen: HTMLElement, app: App, actions: PerformanceActions): Promise<void> {
  await openDialog<boolean>(screen, '<b>BENDR PERFORMANCES</b>', [{ label: 'Close', value: true, isDefault: true }], true, (box) => {
    const list = el('div', 'perflist', box);
    const draw = () => {
      list.textContent = '';
      const all = app.project.performances ?? [];
      if (!all.length) {
        el('div', 'dinfo', list).textContent = 'None yet. SEND TO BENDR > OPEN IN BENDR (LIVE), edit there, then press RETURN in BENDR (or open BENDR\'s saved file here).';
        return;
      }
      for (const o of all) {
        const row = el('div', 'drow perfrow', list);
        row.dataset.id = o.id;
        const on = el('input', '', row) as HTMLInputElement;
        on.type = 'checkbox';
        on.checked = o.enabled;
        on.title = 'On: the performance plays. Off: the original plays.';
        on.addEventListener('change', () => {
          app.commit(setOverlay(app.project, o.id, { enabled: on.checked }), on.checked ? 'performance on' : 'performance off');
          draw();
        });
        const name = el('span', 'pname', row);
        name.innerHTML = ` <b>${esc(o.name)}</b> ${o.start.toFixed(2)}–${o.end.toFixed(2)} s · ${o.mode === 'replace' ? 'REPLACES' : `OVERLAY (${o.keys.length})`}`;
        if (o.mode === 'overlay') {
          // CUTR's own range bar (1-bit, typeable), in a box the row can lay out
          const box = el('div', 'perfamt', row);
          let dragging = false;
          new RangeBar(box, [0, 0, 80, 14], {
            label: 'Amount',
            tip: 'AMOUNT: how far the overlay moves the controls toward BENDR\'s.',
            get: () => app.project.performances?.find((x) => x.id === o.id)?.amount ?? o.amount,
            format: (v) => `${Math.round(v * 100)}%`,
            set: (v, final) => {
              if (!dragging) { app.beginGesture('performance amount'); dragging = true; }
              app.commit(setOverlay(app.project, o.id, { amount: v }), null);
              if (final) { app.endGesture(); dragging = false; }
            },
          });
        }
        const goto = el('button', 'mbutton', row, undefined, 'GO');
        goto.title = 'Put the playhead at its start';
        goto.addEventListener('click', () => app.preview.seek(o.start));
        const back = el('button', 'mbutton', row, undefined, '→ BENDR');
        back.title = 'Open it in BENDR again to keep editing';
        back.addEventListener('click', () => actions.sendBack(o));
        const del = el('button', 'mbutton', row, undefined, 'REMOVE');
        del.title = 'Take it out (EDIT > UNDO puts it back)';
        del.addEventListener('click', () => { app.commit(removeOverlay(app.project, o.id), 'remove performance'); draw(); });
      }
    };
    const cmp = el('label', 'drow', box);
    const c = el('input', '', cmp) as HTMLInputElement;
    c.type = 'checkbox';
    c.checked = !!app.bypass.performances;
    c.addEventListener('change', () => app.setBypass('performances', c.checked));
    el('span', '', cmp, undefined, ' COMPARE: PLAY THE ORIGINAL (bypass every performance, not saved)');
    draw();
  }, 560);
}
