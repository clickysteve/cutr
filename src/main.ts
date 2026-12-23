/**
 * CUTR: application entry. Builds the 1-bit screen (the Slop Factory look), the menus and
 * windows, keyboard commands and drag-and-drop, and connects them to the App (src/app/app.ts).
 * It opens straight into the workspace: LOAD SONG. PRESS DIRECT. GET A MUSIC VIDEO.
 */
import './ui/style.css';
import './ui/cutr.css';
import { applyPalette, importPalette } from '@slopfactory/core/palette';
import { App } from './app/app';
import { COMMANDS, type CommandId } from './director/commands';
import { classify } from './media/library';
import { formatBytes, storageEstimate } from './media/store';
import { makeBundle, openBundle } from './project/bundle';
import { parseLyrics, placeUntimed } from './project/lyrics';
import { projectFileName, serializeProject } from './project/io';
import { parsePersonality } from './director/personalities';
import type { MediaItem } from './project/schema';
import { deleteShot, splitShot } from './timeline/edit';
import { bendrEditor } from './ui/bendrEditor';
import { alertDialog, closeDialog, confirmDialog, dialogOpen, openDialog, promptDialog } from './ui/dialogs';
import { directorWindow } from './ui/directorWindow';
import { el, esc, setTip, view } from './ui/dom';
import { chooseFiles, saveFile } from './ui/files';
import { inspectorWindow } from './ui/inspectorWindow';
import { monitorWindow, stepBeats, stepFrames, togglePlay } from './ui/monitor';
import { paletteLibrary, paletteWindow } from './ui/palette';
import { personalityDialog } from './ui/personalityDialog';
import { poolWindow } from './ui/poolWindow';
import { renderDialog, rendering } from './ui/renderDialog';
import { songWindow } from './ui/songWindow';
import { timelineWindow, type TimelineTarget } from './ui/timelineWindow';
import { colourLab } from './ui/colourLab';
import { frameWindow } from './ui/frameWindow';
import { rulesWindow } from './ui/rulesWindow';
import { breedWindow } from './ui/breedWindow';
import { fridgeWindow, FRIDGE_MIME } from './ui/fridgeWindow';
import { sendDialog, type SendKind } from './ui/sendDialog';
import { returnDialog } from './ui/returnDialog';
import { performancesDialog } from './ui/performancesDialog';
import { BendrLink } from './bendr/link';
import { mediaBlob } from './bendr/handoff';
import { spanFingerprint } from './timeline/performance';
import type { BendrPatch } from './bendr/types';
import type { PerformanceOverlay } from './project/schema';
import { holdDialog, holdFor, releaseHold } from './ui/holdDialog';
import type { CtxItem } from './ui/kit';
import { Fridge } from './fridge/fridge';
import { installTooltips } from './ui/tooltip';
import { Button, typing } from './ui/widgets';
import { buildMenubar, Workspace, type Menu } from './ui/workspace';

const W = 1280;
const H = 760;
const REPO = 'https://github.com/clickysteve/cutr';
const VERSION = '0.1.0';

// ------------------------------------------------------------------ palette (before anything is drawn)
const palettes = paletteLibrary();
applyPalette(palettes.config, palettes.selected.colors);

// ------------------------------------------------------------------ preferences
interface Prefs {
  reducedMotion: boolean;
  tooltips: boolean;
  preroll: number;
  /** look at new shots after a director command and retake broken ones */
  pictureCheck: boolean;
}
const prefs: Prefs = { reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches, tooltips: true, preroll: 1, pictureCheck: true, ...(JSON.parse(localStorage.getItem('cutr.prefs') ?? '{}') as Partial<Prefs>) };
const savePrefs = () => localStorage.setItem('cutr.prefs', JSON.stringify(prefs));

// ------------------------------------------------------------------ screen
const stage = el('div', '', document.body);
stage.id = 'stage';
const screen = el('div', '', stage);
screen.id = 'screen';
screen.style.width = W + 'px';
screen.style.height = H + 'px';
function fit(): void {
  const s = Math.min(window.innerWidth / W, window.innerHeight / H);
  view.scale = s;
  screen.style.transform = `scale(${s})`;
  screen.style.left = Math.max(0, Math.round((window.innerWidth - W * s) / 2)) + 'px';
  screen.style.top = Math.max(0, Math.round((window.innerHeight - H * s) / 2)) + 'px';
}
window.addEventListener('resize', fit);
fit();
document.body.classList.toggle('reduced-motion', prefs.reducedMotion);

// ------------------------------------------------------------------ model
const app = new App();
app.preview.prerollSeconds = prefs.preroll;
app.pictureCheck = prefs.pictureCheck;
(window as unknown as { cutr: App }).cutr = app; // for the browser tests and the curious
const alertBox = (html: string) => void alertDialog(screen, html);

// ------------------------------------------------------------------ windows
const ws = new Workspace(screen, W, H);
const pool = poolWindow(ws, app, { importMedia: () => void importDialog(), relink: (m) => void relinkMedia(m) });
const monitor = monitorWindow(ws, app);
let inspector: ReturnType<typeof inspectorWindow>;
const director = directorWindow(ws, app, { editPersonality: () => void personalityDialog(screen, app) });
const timeline = timelineWindow(ws, app, {
  openInspector: () => inspector.show(),
  contextItems: (target, t) => contextItems(target, t),
  dropType: FRIDGE_MIME,
  dropItem: (data, _t, shotId) => {
    const id = data.getData(FRIDGE_MIME);
    if (!id) return false;
    if (shotId) app.selectShot(shotId);
    void fridgeWin.applyById(id, shotId);
    return true;
  },
});
const song = songWindow(ws, app, { loadSong: () => void loadSongDialog(), importLyrics: () => void lyricsDialog() });
const editor = bendrEditor(ws, app);
inspector = inspectorWindow(ws, app, { editInBendr: (id) => void editor.open(id), savePatch: (id) => void sendDialog(screen, app, { kind: 'scene', shotId: id, version: VERSION }) });
const wPalette = paletteWindow(screen, palettes, { x: 380, y: 60 }, () => timeline.repaint());
const fridge = new Fridge();
const colour = colourLab(ws, app, screen);
const frameWin = frameWindow(ws, app);
const rulesWin = rulesWindow(ws, app, screen);
const breedWin = breedWindow(ws, app, fridge);
// the live link to standalone BENDR (src/bendr/link.ts): created once, opened on request
const link = new BendrLink({
  onReturn: (patch) => void returnDialog(screen, app, patch, fridge),
  onState: (_s, note) => { if (note) app.say(note); },
  media: (hash) => mediaBlob(app, hash),
});
(window as unknown as { cutrLink: BendrLink }).cutrLink = link; // for the browser tests
const send = (kind?: SendKind) => void sendDialog(screen, app, { kind, version: VERSION, link });
/** Open a returned performance in BENDR again, to keep editing it. */
function sendBack(o: PerformanceOverlay): void {
  try {
    if (!link.connect()) return;
  } catch (e) {
    return void alertDialog(screen, esc(e instanceof Error ? e.message : String(e)));
  }
  const patch: BendrPatch = structuredClone(o.patch);
  const ext = (patch.ext ?? {}) as Record<string, Record<string, unknown>>;
  ext.cutr = { ...(ext.cutr ?? {}), v: 1, project: app.project.id, projectName: app.project.name, span: { start: o.start, end: o.end }, origin: o.origin ?? o.start, base: spanFingerprint(app.project, o.start, o.end), ref: 'cutr-' + Math.random().toString(36).slice(2, 10), sentAt: new Date().toISOString() };
  patch.ext = ext;
  link.send(patch, o.name).then((r) => app.say(`"${o.name}" is in BENDR again${r.sent ? ` (${r.sent} file${r.sent === 1 ? '' : 's'} sent)` : ''}. RETURN in BENDR brings the edit back.`), (e: Error) => app.say(e.message));
}
/** A BENDR file chosen or dropped: a performance comes back through RETURN, a look goes in the pool. */
async function isReturnedPerformance(f: File): Promise<BendrPatch | null> {
  try {
    const o = JSON.parse(await f.text()) as BendrPatch;
    return o && o.app === 'bendr' && Array.isArray(o.perfTake) && o.perfTake.length ? o : null;
  } catch {
    return null;
  }
}
const fridgeWin = fridgeWindow(ws, app, fridge, screen, {
  sendToBendr: (item) => void sendDialog(screen, app, { item, fridge, version: VERSION, link }),
  breedParent: (slot, item) => breedWin.setParent(slot, item),
});
breedWin.setFridgeSource(() => fridgeWin.selected);
(window as unknown as { cutrFridge: Fridge }).cutrFridge = fridge; // for the browser tests
void pool; void monitor; void director; void frameWin; void rulesWin;

// ------------------------------------------------------------------ status bar
const bar = el('div', '', screen);
bar.id = 'statusbar';
const statusText = el('div', 'stext', bar);
statusText.setAttribute('role', 'status');
statusText.setAttribute('aria-live', 'polite');
const busyEl = el('div', 'busy', bar);
const busyFill = el('div', 'fill fill-grey', busyEl);
const storageEl = el('div', 'storage', bar);
setTip(storageEl, 'Browser storage used by CUTR (songs, media, autosave) of what this browser allows. FILE > STORAGE… for details.');
const renderBtn = new Button(bar, [W - 86, 2, 82, 16], 'RENDER…', { cls: 'renderbtn', tip: 'Export the video with the original song (MP4 or WebM), a region, a test, or a still.', onPress: () => void renderDialog(screen, app) });

function updateStatus(): void {
  statusText.textContent = app.status;
  setTip(statusText, app.status);
  busyEl.hidden = !app.busy;
  if (app.busy) {
    busyFill.style.width = `${Math.round(app.busy.fraction * 100)}%`;
    busyEl.title = app.busy.label;
    statusText.textContent = app.busy.label + '…';
  }
  renderBtn.disabled = !app.project.scenes.length || !app.audio;
  document.title = `${app.project.name}${app.dirty ? ' *' : ''} · CUTR`;
}
async function updateStorage(): Promise<void> {
  const e = await storageEstimate();
  storageEl.textContent = e ? `STORAGE ${formatBytes(e.usage)} / ${formatBytes(e.quota)}` : 'STORAGE ?';
}
app.on((c) => {
  if (c.has('status') || c.has('busy') || c.has('project') || c.has('song')) updateStatus();
  if (c.has('song')) void updateStorage();
});
updateStatus();
void updateStorage();

// ------------------------------------------------------------------ files

async function importFiles(files: File[]): Promise<void> {
  const added: MediaItem[] = [];
  const notes: string[] = [];
  for (const f of files) {
    const kind = classify(f);
    try {
      if (kind === 'song') await app.loadSong(f);
      else if (kind === 'patch' && (await isReturnedPerformance(f))) await returnDialog(screen, app, (await isReturnedPerformance(f))!, fridge);
      else if (kind === 'video' || kind === 'image' || kind === 'patch' || kind === 'text') {
        app.setBusy({ label: `Importing ${f.name}`, fraction: added.length / files.length });
        if (app.project.media.some((m) => m.name === f.name && m.bytes === f.size)) {
          notes.push(`${f.name} is already in the pool.`);
          continue;
        }
        added.push(await app.library.importFile(f, kind));
      } else if (kind === 'lyrics') await importLyricsFile(f);
      else if (kind === 'project') await app.parseAndOpen(await f.text());
      else if (kind === 'bundle') await openBundleFile(f);
      else if (kind === 'personality') {
        const p = parsePersonality(JSON.parse(await f.text()));
        app.savePersonality(p);
        notes.push(`Personality ${p.name} added.`);
      } else if (kind === 'palette') {
        const pal = palettes.addImported(importPalette(palettes.config, await f.text()));
        palettes.select(pal.id);
        applyPalette(palettes.config, palettes.selected.colors);
        timeline.repaint();
        notes.push(`Palette added (CUTR > PALETTE).`);
      } else notes.push(`${f.name}: not a file CUTR can use.`);
    } catch (e) {
      notes.push(`${f.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  app.setBusy(null);
  if (added.length) {
    app.commit({ ...app.project, media: [...app.project.media, ...added] }, `import ${added.length} file${added.length > 1 ? 's' : ''}`);
    app.say(`Added ${added.map((m) => m.name).join(', ')} to the media pool.${app.project.scenes.length ? ' Press DIRECT (or REMIX) to use it.' : ''} ${notes.join(' ')}`);
  } else if (notes.length) app.say(notes.join(' '));
}

async function loadSongDialog(): Promise<void> {
  const f = await chooseFiles('audio/*,.wav,.mp3,.flac,.aac,.m4a,.ogg,.oga,.opus');
  if (f[0]) await app.loadSong(f[0]);
}

async function importDialog(): Promise<void> {
  const files = await chooseFiles('video/*,image/*,.json,.bendr,.txt,.md,.lrc,.cutr,.zip', true);
  await importFiles(files);
}

async function importLyricsFile(f: File): Promise<void> {
  const { lines, timed } = parseLyrics(await f.text());
  if (!lines.length) return app.say(`${f.name} has no lyrics in it.`);
  const placed = timed ? lines : placeUntimed(lines, app.project.sections, app.project.song?.duration ?? 180);
  app.commit({ ...app.project, lyrics: placed }, 'import lyrics');
  app.say(`${lines.length} lyric lines${timed ? ' with times' : ', spread over the song (plain text has no times)'}. Press DIRECT to make titles from them.`);
}

async function lyricsDialog(): Promise<void> {
  const f = await chooseFiles('.txt,.lrc,text/plain');
  if (f[0]) await importLyricsFile(f[0]);
}

async function openDialogFile(): Promise<void> {
  if (app.dirty && !(await confirmDialog(screen, 'Open another project? Unsaved changes to this one are kept only in the autosave.', 'Open'))) return;
  const f = await chooseFiles('.cutr,.zip,.json');
  if (!f[0]) return;
  try {
    if (/\.zip$/i.test(f[0].name)) await openBundleFile(f[0]);
    else await app.parseAndOpen(await f[0].text());
  } catch (e) {
    alertBox(`Could not open ${esc(f[0].name)}: ${esc(e instanceof Error ? e.message : String(e))}`);
  }
}

async function openBundleFile(f: File): Promise<void> {
  app.setBusy({ label: `Unpacking ${f.name}`, fraction: 0.2 });
  try {
    const { project, warnings } = await openBundle(new Uint8Array(await f.arrayBuffer()), app.songs, app.library.store);
    await app.openProject(project, warnings);
  } finally {
    app.setBusy(null);
  }
}

async function save(): Promise<void> {
  const ok = await saveFile(projectFileName(app.project), new Blob([serializeProject(app.project)], { type: 'application/json' }), 'CUTR project');
  if (ok) {
    app.dirty = false;
    await app.autosave();
    app.say(`Saved ${projectFileName(app.project)}. It refers to the song and media by content; FILE > SAVE PORTABLE packs them in.`);
  }
}

async function saveAs(): Promise<void> {
  const name = await promptDialog(screen, 'Project name:', app.project.name, 'Save');
  if (name === null) return;
  app.rename(name);
  await save();
}

async function savePortable(): Promise<void> {
  app.setBusy({ label: 'Packing the project, song and media', fraction: 0.1 });
  try {
    const { bytes, missing } = await makeBundle(app.project, app.songs, app.library.store, (s) => app.setBusy({ label: s, fraction: 0.5 }));
    app.setBusy(null);
    const ok = await saveFile(projectFileName(app.project, '.cutr.zip'), new Blob([bytes as BlobPart], { type: 'application/zip' }), 'Portable CUTR project');
    if (ok) app.say(`Saved a portable project (${formatBytes(bytes.byteLength)}).${missing.length ? ` Not included (missing): ${missing.join(', ')}.` : ''}`);
  } catch (e) {
    alertBox(`Could not pack the project: ${esc(e instanceof Error ? e.message : String(e))}`);
  } finally {
    app.setBusy(null);
  }
}

async function relinkMedia(m: MediaItem): Promise<void> {
  const f = await chooseFiles(m.kind === 'video' ? 'video/*' : m.kind === 'image' ? 'image/*' : '*/*');
  if (!f[0]) return;
  const item = { ...m };
  let r = await app.library.relink(item, f[0]);
  if (r === 'different') {
    if (!(await confirmDialog(screen, `${esc(f[0].name)} is not the same file as ${esc(m.name)} (different content). Use it anyway?`, 'Use it'))) return;
    r = await app.library.relink(item, f[0], true);
  }
  app.commit({ ...app.project, media: app.project.media.map((x) => (x.id === m.id ? item : x)) }, `relink ${m.name}`);
  app.driver?.invalidate();
  app.say(`Relinked ${m.name}.`);
}

async function relinkMissing(): Promise<void> {
  const missing = app.project.media.filter((m) => m.missing);
  if (!missing.length) return app.say('No media is missing.');
  for (const m of missing) await relinkMedia(m);
}

async function relinkSong(): Promise<void> {
  const s = app.project.song;
  if (!s) return void loadSongDialog();
  const f = await chooseFiles('audio/*,.wav,.mp3,.flac,.aac,.m4a,.ogg');
  if (!f[0]) return;
  await app.loadSong(f[0]);
}

async function recover(): Promise<void> {
  const a = await app.loadAutosave().catch(() => null);
  if (!a) return;
  let name = 'a project';
  try {
    const p = JSON.parse(a.text) as { name?: string; song?: unknown; scenes?: unknown[] };
    if (!p.song && !p.scenes?.length) return;
    name = p.name ?? name;
  } catch {
    return;
  }
  const ago = Math.max(1, Math.round((Date.now() - a.at) / 60000));
  if (await confirmDialog(screen, `Pick up where you left off? <b>${esc(name)}</b> was autosaved ${ago} minute${ago > 1 ? 's' : ''} ago.`, 'Restore')) {
    await app.parseAndOpen(a.text);
  }
}

async function recentDialog(): Promise<void> {
  const list = await app.recent();
  if (!list.length) return alertBox('No recent projects in this browser yet.');
  const pick = await new Promise<string | null>((res) => {
    void openDialog<string | null>(screen, '<b>RECENT PROJECTS</b> (kept in this browser)', [{ label: 'Cancel', value: null }], null, (box) => {
        for (const r of list) {
          const row = el('div', 'recent-row', box);
          row.textContent = `${r.name}  ${r.song ? '(' + r.song + ')' : ''}  ${new Date(r.modified).toLocaleString()}`;
          row.tabIndex = 0;
          row.addEventListener('click', () => {
            closeDialog();
            res(r.id);
          });
        }
      }).then((v) => res(v));
  });
  if (pick && !(await app.openRecent(pick))) alertBox('That project is no longer in this browser\'s storage.');
}

async function storageDialog(): Promise<void> {
  const e = await storageEstimate();
  const songs = await app.songs.list().catch(() => []);
  const media = await app.library.store.list().catch(() => []);
  const sum = (a: { size: number }[]) => a.reduce((s, x) => s + x.size, 0);
  alertBox(
    `<b>STORAGE</b><br><br>Songs: ${songs.length} (${formatBytes(sum(songs))})<br>Media: ${media.length} (${formatBytes(sum(media))})<br>${e ? `In use: ${formatBytes(e.usage)} of ${formatBytes(e.quota)} this browser allows CUTR${e.persisted ? ' (persistent)' : ' (the browser may clear it when space runs low: save portable projects you care about)'}.` : 'This browser does not report storage use.'}<br><br>Everything stays in this browser. Nothing is uploaded.`,
  );
}

// ------------------------------------------------------------------ help

function about(): void {
  alertBox(
    `<b>CUTR</b> ${VERSION} · generative music video director.<br><br>LOAD SONG. PRESS DIRECT. GET A MUSIC VIDEO.<br><br>CUTR listens to a song (tempo, beats, bars, sections, drops, builds, energy), then a director personality cuts a whole music video to it, shot by shot, using the real <b>BENDR</b> video engine (its generators, effects, feedback, mixer and transitions) and any footage or stills you give it. Then regenerate any part, edit by hand, and render offline with the original song.<br><br>Everything runs in your browser. Nothing is uploaded. No accounts.<br><br>Video engine: BENDR (MIT). Shared audio, storage and palette code: Slop Factory Core (MIT). Interface widgets adapted from The Breakery (MIT).<br><a href="${REPO}" target="_blank" rel="noopener">${REPO.replace('https://', '')}</a>`,
  );
}

function keysHelp(): void {
  alertBox(
    '<b>KEYS</b><br><br>SPACE play / pause · HOME to the start · LEFT / RIGHT one frame · SHIFT+LEFT / RIGHT one beat<br>L loop the region (shift-drag on the ruler to set one; double-click the ruler to clear)<br>D DIRECT · M MUTATE · R RETAKE · S RESHOOT · K LOCK · G GRAB THE SHOT INTO THE FRIDGE<br>Right-click the timeline for the commands of a shot, scene or region. Every command is also in the menus.<br>F fit the timeline · + / - zoom · DEL delete the selected shot · ESC clear the selection<br>CMD/CTRL+Z undo · SHIFT+CMD/CTRL+Z redo · CMD/CTRL+S save<br><br>No key fires while you are typing in a field. Range bars: drag, arrows, or double-click to type. Double-click a control\'s name to reset it to the personality\'s value.',
  );
}

function compatibility(): string[] {
  const out: string[] = [];
  const c = document.createElement('canvas');
  if (!c.getContext('webgl2')) out.push('WebGL 2 (BENDR needs it to draw anything)');
  if (typeof VideoEncoder === 'undefined') out.push('WebCodecs (needed to export video)');
  if (typeof AudioContext === 'undefined') out.push('Web Audio');
  if (typeof indexedDB === 'undefined') out.push('IndexedDB (projects and media will not be kept)');
  return out;
}

// ------------------------------------------------------------------ menus

const cmd = (id: CommandId) => () => app.command(id);
const cmdItem = (id: CommandId) => {
  const c = COMMANDS.find((x) => x.id === id)!;
  return { label: c.name, key: c.key, tip: c.tip, action: cmd(id), disabled: () => !app.canDirect };
};
const firstShot = () => [...app.selection.shots][0] ?? null;

const MENUS: Menu[] = [
  {
    title: 'CUTR',
    cls: 'logo',
    items: () => [
      { label: 'About CUTR…', action: about },
      { label: 'Keys…', action: keysHelp },
      { label: 'Palette…', checked: () => wPalette.win.open, action: () => wPalette.toggle() },
      { sep: true },
      { label: 'Source code', action: () => window.open(REPO, '_blank', 'noopener') },
    ],
  },
  {
    title: 'FILE',
    items: () => [
      { label: 'New Project', action: () => void (async () => { if (!app.dirty || (await confirmDialog(screen, 'Start a new project? This one is kept in the autosave and in recent projects.', 'New'))) app.newProject(); })() },
      { label: 'Open…', action: () => void openDialogFile() },
      { label: 'Open Recent…', action: () => void recentDialog() },
      { sep: true },
      { label: 'Save', key: '⌘S', action: () => void save() },
      { label: 'Save As…', action: () => void saveAs() },
      { label: 'Save Portable (.cutr.zip)…', tip: 'The project with its song and media packed in, to move to another browser or machine.', action: () => void savePortable() },
      { sep: true },
      { label: 'Render…', disabled: () => !app.project.scenes.length, action: () => void renderDialog(screen, app) },
      { label: 'Test Render (10 s)…', disabled: () => !app.project.scenes.length, action: () => void renderDialog(screen, app, 'test') },
      { sep: true },
      { label: 'Rename Project…', action: () => void promptDialog(screen, 'Project name:', app.project.name).then((n) => n !== null && app.rename(n)) },
      { label: 'Storage…', action: () => void storageDialog() },
    ],
  },
  {
    title: 'EDIT',
    items: () => [
      { label: app.history.undoLabel ? `Undo ${app.history.undoLabel}` : 'Undo', key: '⌘Z', disabled: () => !app.history.canUndo, action: () => app.undo() },
      { label: app.history.redoLabel ? `Redo ${app.history.redoLabel}` : 'Redo', key: '⇧⌘Z', disabled: () => !app.history.canRedo, action: () => app.redo() },
      { sep: true },
      { label: 'Split Shot at Playhead', disabled: () => !firstShot(), action: () => app.commit(splitShot(app.project, firstShot()!, app.preview.time), 'split') },
      { label: 'Delete Shot', key: 'DEL', disabled: () => !firstShot(), action: () => app.commit(deleteShot(app.project, firstShot()!), 'delete shot') },
      { label: 'Shot Inspector…', action: () => inspector.show() },
      { sep: true },
      { label: 'Add Marker at Playhead', action: () => app.commit({ ...app.project, markers: [...app.project.markers, { id: 'mk' + Date.now(), time: app.preview.time, label: 'M' + (app.project.markers.length + 1) }] }, 'marker') },
      { label: 'Clear Markers', disabled: () => !app.project.markers.length, action: () => app.commit({ ...app.project, markers: [] }, 'clear markers') },
      { label: 'Select None', key: 'ESC', action: () => { app.clearSelection(); app.setRegion(null); } },
    ],
  },
  {
    title: 'SONG',
    items: () => [
      { label: 'Load Song…', action: () => void loadSongDialog() },
      { label: 'Relink Song…', disabled: () => !app.project.song, action: () => void relinkSong() },
      { label: 'Song & Tempo…', checked: () => song.win.open, action: () => (song.win.open ? song.win.close() : song.show()) },
      { label: 'Import Lyrics…', action: () => void lyricsDialog() },
      { label: 'Clear Lyrics', disabled: () => !app.project.lyrics.length, action: () => app.commit({ ...app.project, lyrics: [] }, 'clear lyrics') },
      { sep: true },
      { label: 'Re-analyse', disabled: () => !app.audio, action: () => void app.reanalyse(true) },
    ],
  },
  {
    title: 'MEDIA',
    items: () => [
      { label: 'Import…', action: () => void importDialog() },
      { label: 'Relink Missing…', disabled: () => !app.project.media.some((m) => m.missing), action: () => void relinkMissing() },
      { label: 'Use Media', checked: () => app.project.director.useMedia, action: () => app.commit({ ...app.project, director: { ...app.project.director, useMedia: !app.project.director.useMedia } }, 'use media') },
    ],
  },
  {
    title: 'DIRECT',
    items: () => [
      cmdItem('direct'),
      cmdItem('redirect'),
      cmdItem('mutate'),
      { label: 'Director Rules…', checked: () => ws.get('rules')?.open ?? false, tip: 'Which kinds of effect the director may use, and how much.', action: () => ws.toggle('rules') },
      { sep: true },
      cmdItem('reroll-colour'),
      cmdItem('reroll-fx'),
      cmdItem('reroll-cut'),
      cmdItem('reroll-source'),
      { sep: true },
      { label: 'Breed…', tip: 'Make an offspring from two shots or Fridge items.', action: () => breedWin.show() },
      { label: 'Hold…', tip: 'Carry the selected shot across more of the song.', disabled: () => !app.project.scenes.length, action: () => void holdDialog(screen, app) },
      { label: 'Release Hold', disabled: () => !holdFor(app, firstShot()), action: () => { if (!releaseHold(app, firstShot())) app.say('No hold here.'); } },
      { sep: true },
      cmdItem('remix'),
      cmdItem('retake'),
      cmdItem('reshoot'),
      cmdItem('lock'),
      { sep: true },
      cmdItem('more'),
      cmdItem('less'),
      cmdItem('evolve'),
      cmdItem('surprise'),
      { sep: true },
      {
        label: 'Check Picture',
        disabled: () => !app.project.scenes.length || !app.driver,
        action: () => {
          const sel = app.selection.shots.size ? [...app.selection.shots] : app.project.scenes.flatMap((sc) => sc.shots.map((s) => s.id));
          void app.checkPicture(sel);
        },
      },
      { label: 'Check Picture After Each Command', checked: () => prefs.pictureCheck, action: () => { prefs.pictureCheck = !prefs.pictureCheck; app.pictureCheck = prefs.pictureCheck; savePrefs(); } },
      { sep: true },
      { label: 'Personalities…', action: () => void personalityDialog(screen, app) },
      { label: 'Reduced Flashing', checked: () => app.project.director.reducedFlashing, action: () => app.setReducedFlashing(!app.project.director.reducedFlashing) },
    ],
  },
  {
    title: 'BENDR',
    items: () => [
      { label: 'Edit Current Shot…', disabled: () => !(firstShot() ?? app.shotAt(app.preview.time)) || !app.engine, action: () => void editor.open((firstShot() ?? app.shotAt(app.preview.time))!) },
      { label: 'Open BENDR…', disabled: () => !app.engine, action: () => void editor.open(null) },
      { sep: true },
      { label: 'Grab Patch', tip: 'BENDR\'s whole state at the playhead, into the Fridge.', disabled: () => !app.engine, action: () => void fridgeWin.grab('patch') },
      { label: 'Grab Shot', key: 'G', tip: 'The selected shot (or the one at the playhead), into the Fridge.', action: () => void fridgeWin.grab('shot') },
      { label: 'Grab Region', disabled: () => !app.selection.region, action: () => void fridgeWin.grab('region') },
      { label: 'Grab Loop', action: () => void fridgeWin.grab('loop') },
      { label: 'Grab Still', disabled: () => !app.engine, action: () => void fridgeWin.grab('still') },
      { label: 'Store Look', action: () => void fridgeWin.grab('look') },
      { sep: true },
      { label: 'Open in BENDR (Live Link)…', disabled: () => !app.engine, tip: 'The selected region or shot as an editable performance in BENDR\'s own window. RETURN in BENDR brings the edit back.', action: () => send('live') },
      { label: 'Send to BENDR…', disabled: () => !app.engine, tip: 'A scene as a patch, the look, a shot or region as a performance, a clip, a still or a package, as files BENDR opens.', action: () => send() },
      { label: 'Return from BENDR File…', tip: 'Open a performance BENDR saved (its SAVE button) and choose what to keep.', action: () => void (async () => { const [f] = await chooseFiles('.json,application/json'); const p = f ? await isReturnedPerformance(f) : null; if (f && !p) void alertDialog(screen, 'That file has no BENDR performance in it.'); else if (p) await returnDialog(screen, app, p, fridge); })() },
      { label: 'Performances…', tip: 'BENDR performances in this project: switch off, compare, send back, remove.', action: () => void performancesDialog(screen, app, { sendBack }) },
      { label: 'Compare: Bypass Performances', checked: () => !!app.bypass.performances, action: () => app.setBypass('performances', !app.bypass.performances) },
      { label: 'Export BENDR Patch…', disabled: () => !app.engine, tip: 'The engine\'s full state at the playhead, as a patch standalone BENDR opens (checked in BENDR first).', action: () => send('look') },
      { label: 'Apply Patch from Pool to Shot', disabled: () => !firstShot() || !app.project.media.some((m) => m.kind === 'patch'), action: () => editor.applyPoolPatch() },
      { sep: true },
      { label: `Engine: BENDR ${app.engine?.info.version ?? '(not running)'}`, disabled: () => true },
    ],
  },
  {
    title: 'COLOUR',
    items: () => [
      { label: 'Colour Lab…', checked: () => colour.win.open, action: () => colour.showTab(0) },
      { label: 'Colour Personalities…', action: () => colour.showTab(2) },
      { label: 'Palette from Image…', action: () => colour.showTab(3) },
      { label: 'Colour Choreography…', action: () => colour.showTab(4) },
      { sep: true },
      cmdItem('reroll-colour'),
      { label: 'Bypass Colour Processing', checked: () => app.controls.colour.bypass, tip: 'All colour treatments off (saved; they are kept).', action: () => { const c = structuredClone(app.controls); c.colour.bypass = !c.colour.bypass; app.setControls(c, c.colour.bypass ? 'bypass colour' : 'colour on'); } },
    ],
  },
  {
    title: 'VIEW',
    items: () => [
      ...['pool', 'monitor', 'director', 'timeline', 'inspector', 'song'].map((id) => ({ label: ws.get(id)?.o.title ?? id, checked: () => !!ws.get(id)?.open, action: () => ws.toggle(id) })),
      { sep: true },
      ...([['fridge', 'The Fridge'], ['frame', 'Frame Control'], ['colour', 'Colour Lab'], ['rules', 'Director Rules'], ['breed', 'Breed']] as const).map(([id, label]) => ({ label, checked: () => !!ws.get(id)?.open, action: () => (id === 'fridge' ? (ws.get(id)?.open ? ws.toggle(id) : fridgeWin.show()) : ws.toggle(id)) })),
      { sep: true },
      { label: 'Fit Timeline', key: 'F', action: () => timeline.fit() },
      { label: 'Zoom In', key: '+', action: () => timeline.zoom(1.5) },
      { label: 'Zoom Out', key: '-', action: () => timeline.zoom(1 / 1.5) },
      { sep: true },
      { label: 'Reset Workspace', action: () => ws.reset() },
    ],
  },
  {
    title: 'OPTIONS',
    items: () => [
      { label: 'Reduced Flashing (project)', checked: () => app.project.director.reducedFlashing, action: () => app.setReducedFlashing(!app.project.director.reducedFlashing) },
      { label: 'Reduced Motion (interface)', checked: () => prefs.reducedMotion, action: () => { prefs.reducedMotion = !prefs.reducedMotion; document.body.classList.toggle('reduced-motion', prefs.reducedMotion); savePrefs(); } },
      { label: 'Tooltips', checked: () => prefs.tooltips, action: () => { prefs.tooltips = !prefs.tooltips; tips.enabled = prefs.tooltips; savePrefs(); } },
      { sep: true },
      { label: 'Seek Accuracy: Fast (0.5 s pre-roll)', checked: () => prefs.preroll === 0.5, action: () => setPreroll(0.5) },
      { label: 'Seek Accuracy: Normal (1 s)', checked: () => prefs.preroll === 1, action: () => setPreroll(1) },
      { label: 'Seek Accuracy: Exact (4 s)', checked: () => prefs.preroll === 4, action: () => setPreroll(4) },
    ],
  },
  {
    title: 'HELP',
    items: () => [
      { label: 'Keys…', action: keysHelp },
      { label: 'Getting Started…', action: () => alertBox('<b>GETTING STARTED</b><br><br>1. Drop a song anywhere (or SONG > LOAD SONG). CUTR analyses it: tempo, beats, sections.<br>2. Optional: drop footage or stills into the MEDIA pool. Without any, CUTR uses BENDR\'s generators.<br>3. Pick a PERSONALITY in DIRECTOR and press DIRECT.<br>4. Press SPACE to watch. Select shots or scenes on the timeline and RETAKE, RESHOOT, MUTATE, LOCK what you like.<br>5. RENDER exports the video with the original song.') },
      { label: 'Browser Requirements…', action: () => { const miss = compatibility(); alertBox(`<b>BROWSER</b><br><br>CUTR is built for desktop Chrome or Edge (WebGL 2, WebCodecs, the File System Access API). Firefox and Safari may preview but may not export.<br><br>${miss.length ? 'Missing here: ' + miss.join(', ') + '.' : 'Everything CUTR needs is available in this browser.'}`); } },
      { label: 'Known Limitations…', action: () => window.open(`${REPO}/blob/main/docs/LIMITATIONS.md`, '_blank', 'noopener') },
    ],
  },
];

function setPreroll(s: number): void {
  prefs.preroll = s;
  app.preview.prerollSeconds = s;
  savePrefs();
}

const menubar = buildMenubar(screen, MENUS);
menubar.status.textContent = '';
const tips = installTooltips(screen, () => view.scale, prefs.tooltips);

// ------------------------------------------------------------------ keyboard

window.addEventListener('pointerup', () => setTimeout(() => app.endGesture(), 0), true);

window.addEventListener('keydown', (e) => {
  if (dialogOpen()) {
    if (e.key === 'Escape') closeDialog();
    return;
  }
  const t = e.target as HTMLElement;
  if (t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement || t.isContentEditable || typing.active) return;
  if (t.closest?.('.bendr-editor')) return; // BENDR's own window keeps its keys
  const k = e.key;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.altKey && k.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) app.redo();
    else app.undo();
    return;
  }
  if (mod && !e.altKey && k.toLowerCase() === 'y') {
    e.preventDefault();
    app.redo();
    return;
  }
  if (mod && k.toLowerCase() === 's') {
    e.preventDefault();
    void save();
    return;
  }
  if (mod || e.altKey) return;
  // sliders and number boxes keep their arrow keys
  const onControl = !!t.closest?.('.range, .num, .msel, [role="slider"], [role="spinbutton"]');
  if (rendering) return;
  switch (k) {
    case ' ':
      e.preventDefault();
      if (!e.repeat) void togglePlay(app);
      return;
    case 'Home':
      e.preventDefault();
      app.preview.seek(0);
      return;
    case 'ArrowLeft':
    case 'ArrowRight':
      if (onControl) return;
      e.preventDefault();
      if (e.shiftKey) stepBeats(app, k === 'ArrowLeft' ? -1 : 1);
      else stepFrames(app, k === 'ArrowLeft' ? -1 : 1);
      return;
    case 'Escape':
      app.clearSelection();
      return;
    case 'Delete':
    case 'Backspace':
      if (firstShot()) {
        e.preventDefault();
        app.commit(deleteShot(app.project, firstShot()!), 'delete shot');
      }
      return;
    case '+':
    case '=':
      timeline.zoom(1.5);
      return;
    case '-':
    case '_':
      timeline.zoom(1 / 1.5);
      return;
  }
  switch (k.toLowerCase()) {
    case 'l':
      if (!app.selection.region) app.say('Shift-drag on the timeline ruler to choose a region to loop.');
      app.setLoop(!app.loopOn);
      return;
    case 'd':
      app.command('direct');
      return;
    case 'm':
      app.command('mutate');
      return;
    case 'r':
      if (!app.selection.shots.size) return app.say('RETAKE re-rolls the selected shots: select some on the timeline first.');
      app.command('retake');
      return;
    case 's':
      if (!app.selection.scenes.size && !app.selection.shots.size) return app.say('RESHOOT re-rolls the selected scenes: select a scene (or a shot in it) first.');
      app.command('reshoot');
      return;
    case 'k':
      if (!app.hasSelection) return app.say('LOCK protects the selection: select shots or scenes first.');
      app.command('lock');
      return;
    case 'f':
      timeline.fit();
      return;
    case 'g':
      void fridgeWin.grab('shot');
      return;
  }
});

// ------------------------------------------------------------------ timeline right-click

function contextItems(target: TimelineTarget, t: number): CtxItem[] {
  const c = (id: CommandId, label?: string): CtxItem => ({ label: label ?? COMMANDS.find((x) => x.id === id)!.name, tip: COMMANDS.find((x) => x.id === id)!.tip, disabled: !app.canDirect, action: () => app.command(id) });
  const common: CtxItem[] = [
    { sep: true },
    { label: 'COLOUR LAB…', action: () => colour.showTab(0) },
    { label: 'FRAME CONTROL…', action: () => frameWin.win.show() },
  ];
  if (target.kind === 'shot') {
    const sh = app.project.scenes.flatMap((s) => s.shots).find((s) => s.id === target.id);
    const hold = holdFor(app, target.id);
    return [
      c('retake'),
      c('reroll-colour'),
      c('reroll-fx'),
      c('reroll-source'),
      c('mutate'),
      c('lock', sh?.locked ? 'UNLOCK' : 'LOCK'),
      { sep: true },
      { label: hold ? 'CHANGE HOLD…' : 'HOLD…', action: () => void holdDialog(screen, app) },
      ...(hold ? [{ label: 'RELEASE HOLD', action: () => void releaseHold(app, target.id) }] : []),
      { sep: true },
      { label: 'GRAB SHOT (FRIDGE)', action: () => void fridgeWin.grab('shot') },
      { label: 'STORE LOOK (FRIDGE)', action: () => void fridgeWin.grab('look') },
      { label: 'BREED AS PARENT A', action: () => { breedWin.show(); breedWin.setParentFromShot('A'); } },
      { label: 'BREED AS PARENT B', action: () => { breedWin.show(); breedWin.setParentFromShot('B'); } },
      { sep: true },
      { label: 'EDIT IN BENDR…', disabled: !app.engine, action: () => void editor.open(target.id) },
      { label: 'SEND TO BENDR…', disabled: !app.engine, action: () => send('shot') },
      { label: 'SHOT INSPECTOR…', action: () => inspector.show() },
      ...common,
      { label: 'COLOUR THIS SHOT…', action: () => { colour.setScope('shot'); colour.showTab(0); } },
    ];
  }
  if (target.kind === 'scene') {
    const sc = app.project.scenes.find((s) => s.id === target.id);
    return [
      c('reshoot'),
      c('reroll-colour'),
      c('reroll-fx'),
      c('reroll-cut'),
      c('reroll-source'),
      c('more'),
      c('less'),
      c('lock', sc?.locked ? 'UNLOCK' : 'LOCK'),
      ...common,
      { label: 'COLOUR THIS SCENE…', action: () => { colour.setScope('scene'); colour.showTab(0); } },
    ];
  }
  if (target.kind === 'region') {
    return [
      { label: 'DIRECT REGION', disabled: !app.canDirect, action: () => app.command('direct') },
      c('reroll-colour'),
      c('reroll-fx'),
      c('reroll-cut'),
      c('reroll-source'),
      { sep: true },
      { label: 'GRAB REGION (FRIDGE)', action: () => void fridgeWin.grab('region') },
      { label: 'GRAB LOOP (FRIDGE)', action: () => void fridgeWin.grab('loop') },
      { label: 'SEND REGION TO BENDR…', disabled: !app.engine, action: () => send('region') },
      { label: 'COLOUR THIS REGION…', action: () => { colour.setScope('region'); colour.showTab(0); } },
      { label: 'CLEAR REGION', action: () => app.setRegion(null) },
    ];
  }
  return [
    { label: 'ADD MARKER HERE', action: () => app.commit({ ...app.project, markers: [...app.project.markers, { id: 'mk' + Date.now(), time: t, label: 'M' + (app.project.markers.length + 1) }] }, 'marker') },
    { label: 'GRAB LOOP HERE (FRIDGE)', action: () => { app.preview.seek(t); void fridgeWin.grab('loop'); } },
    { label: 'GRAB STILL HERE (FRIDGE)', disabled: !app.engine, action: () => { app.preview.seek(t); void fridgeWin.grab('still'); } },
  ];
}

// ------------------------------------------------------------------ drag and drop

screen.addEventListener('dragover', (e) => {
  e.preventDefault();
  screen.classList.add('dropping');
});
screen.addEventListener('dragleave', (e) => {
  if (e.target === screen || !screen.contains(e.relatedTarget as Node)) screen.classList.remove('dropping');
});
screen.addEventListener('drop', (e) => {
  e.preventDefault();
  screen.classList.remove('dropping');
  const files = [...(e.dataTransfer?.files ?? [])];
  if (files.length) void importFiles(files);
});
window.addEventListener('beforeunload', (e) => {
  if (rendering || app.dirty) {
    void app.autosave();
    if (rendering) {
      e.preventDefault();
      e.returnValue = '';
    }
  }
});

// ------------------------------------------------------------------ start

const missing = compatibility();
if (missing.length) app.say(`This browser is missing ${missing.join(', ')}. CUTR is built for desktop Chrome or Edge.`);
const engineHost = el('div', 'engine-host', document.body);
void app.startEngine(engineHost).then(async () => {
  updateStatus();
  await recover();
  // ?demo loads the synthetic test song (development and browser tests)
  const q = new URLSearchParams(location.search);
  const demo = q.get('song');
  if (demo) {
    const r = await fetch(demo);
    if (r.ok) await app.loadSong({ name: demo.split('/').pop() ?? 'song.wav', type: 'audio/wav', bytes: await r.arrayBuffer() });
  }
});
