/**
 * PERSONALITIES: director personalities are data. Save the current one with your control
 * settings as a new personality, edit any personality's full definition (ingredient and source
 * weights, transitions, shot lengths, events, reactions), export it as a file to share, or
 * import one. Built-ins cannot be overwritten; editing one makes a copy.
 */
import type { App } from '../app/app';
import { parsePersonality, type Personality } from '../director/personalities';
import { alertDialog, openDialog, promptDialog } from './dialogs';
import { el, esc } from './dom';
import { chooseFiles, saveFile } from './files';

const LS = 'cutr.personalities';

export async function personalityDialog(screen: HTMLElement, app: App): Promise<void> {
  const cur = app.personality;
  const action = await openDialog<string>(
    screen,
    `<b>PERSONALITIES</b><br><br>Now: <b>${esc(cur.name)}</b>${cur.builtIn ? ' (built in)' : ' (yours)'}<br>${esc(cur.blurb)}<br><br>A personality is the director's taste, as data: which BENDR looks, sources, transitions, shot lengths and events it reaches for, and its default controls.`,
    [
      { label: 'Close', value: 'close' },
      ...(cur.builtIn ? [] : [{ label: 'Delete', value: 'delete' }]),
      { label: 'Import…', value: 'import' },
      { label: 'Export…', value: 'export' },
      { label: 'Edit…', value: 'edit' },
      { label: 'Save As New…', value: 'new', isDefault: true },
    ],
    'close',
    undefined,
    420,
  );
  if (action === 'new') {
    const name = await promptDialog(screen, 'Name for the new personality (it keeps the current controls):', `${cur.name} 2`);
    if (!name) return;
    const p: Personality = { ...structuredClone(cur), id: slug(name), name: name.toUpperCase().slice(0, 24), builtIn: false, controls: { ...app.project.director.controls } };
    app.savePersonality(p);
    app.setPersonality(p.id, true);
  } else if (action === 'edit') {
    await editJson(screen, app, cur);
  } else if (action === 'export') {
    const { builtIn: _b, ...rest } = cur;
    await saveFile(`${cur.id}.cutr-personality.json`, new Blob([JSON.stringify({ format: 'cutr-personality', version: 1, ...rest }, null, 1)], { type: 'application/json' }), 'CUTR personality');
  } else if (action === 'import') {
    const f = await chooseFiles('.json');
    if (!f[0]) return;
    try {
      const p = parsePersonality(JSON.parse(await f[0].text()));
      p.builtIn = false;
      if (app.personalities.some((x) => x.builtIn && x.id === p.id)) p.id = p.id + '-copy';
      app.savePersonality(p);
      app.setPersonality(p.id);
    } catch (e) {
      await alertDialog(screen, `Not a personality file: ${esc(e instanceof Error ? e.message : String(e))}`);
    }
  } else if (action === 'delete') {
    app.saved = app.saved.filter((x) => x.id !== cur.id);
    localStorage.setItem(LS, JSON.stringify(app.saved));
    app.commit({ ...app.project, personalities: app.project.personalities.filter((r) => (r as { id?: string }).id !== cur.id) }, `delete personality ${cur.name}`);
    app.setPersonality('public-access');
  }
}

function slug(name: string): string {
  return 'u-' + (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'personality') + '-' + Date.now().toString(36);
}

async function editJson(screen: HTMLElement, app: App, p: Personality): Promise<void> {
  let area: HTMLTextAreaElement | null = null;
  const { builtIn: _b, ...rest } = p;
  const ok = await openDialog<boolean>(
    screen,
    `<b>EDIT ${esc(p.name)}</b><br>The full definition. Weights are relative (0 never). ${p.builtIn ? 'This is built in: saving makes your own copy.' : ''}`,
    [
      { label: 'Cancel', value: false },
      { label: 'Save', value: true, isDefault: true },
    ],
    false,
    (box) => {
      area = el('textarea', 'mjson', box);
      area.value = JSON.stringify(rest, null, 1);
      area.spellcheck = false;
      area.addEventListener('keydown', (e) => e.key !== 'Escape' && e.stopPropagation());
    },
    560,
  );
  if (!ok || !area) return;
  try {
    const next = parsePersonality(JSON.parse((area as HTMLTextAreaElement).value));
    next.builtIn = false;
    if (p.builtIn && next.id === p.id) {
      next.id = slug(next.name);
      next.name = next.name + ' (MINE)';
    }
    app.savePersonality(next);
    app.setPersonality(next.id, true);
  } catch (e) {
    await alertDialog(screen, `That definition has a problem: ${esc(e instanceof Error ? e.message : String(e))}`);
  }
}
