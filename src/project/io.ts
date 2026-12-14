/**
 * Project files: .cutr is the project JSON (media referenced by content hash); .cutr.zip is
 * a portable bundle with the media bytes (see src/project/bundle.ts).
 */
import { sanitiseControls } from '../director/controls';
import { legacyControls, parseControls } from '../control/defaults';
import { newProject } from './create';
import { PROJECT_FORMAT, PROJECT_VERSION, PROJECT_VERSION_BASE, type MediaItem, type PerformanceOverlay, type Project } from './schema';

export class ProjectFormatError extends Error {}

/**
 * The format a project needs: 3 only when it holds returned BENDR performances, so a project
 * that does not use them still opens in a CUTR that reads version 2.
 */
export function projectVersionOf(p: Project): number {
  return p.performances?.length ? PROJECT_VERSION : PROJECT_VERSION_BASE;
}

export function serializeProject(p: Project): string {
  const clean: Project = { ...p, version: projectVersionOf(p), media: p.media.map(({ missing: _m, ...m }) => m as MediaItem) };
  if (!clean.performances?.length) delete clean.performances;
  return JSON.stringify(clean, null, 1);
}

/** Keep only well-formed performances (a damaged entry is dropped with a warning, never guessed). */
function parsePerformances(raw: unknown, warnings: string[]): PerformanceOverlay[] {
  if (!Array.isArray(raw)) return [];
  const out: PerformanceOverlay[] = [];
  for (const o of raw as Record<string, unknown>[]) {
    const ok = o && typeof o === 'object' && typeof o.id === 'string' && Number.isFinite(o.start) && Number.isFinite(o.end) && (o.end as number) > (o.start as number)
      && o.patch && typeof o.patch === 'object' && Array.isArray((o.patch as Record<string, unknown>).perfTake);
    if (!ok) { warnings.push('A BENDR performance in this project was damaged and has been left out.'); continue; }
    out.push({
      id: o.id as string,
      name: typeof o.name === 'string' ? o.name : 'BENDR performance',
      start: o.start as number,
      end: o.end as number,
      ...(Number.isFinite(o.origin) ? { origin: o.origin as number } : {}),
      mode: o.mode === 'overlay' ? 'overlay' : 'replace',
      keys: Array.isArray(o.keys) ? (o.keys as unknown[]).filter((k): k is string => typeof k === 'string') : [],
      amount: typeof o.amount === 'number' ? Math.max(0, Math.min(1, o.amount)) : 1,
      enabled: o.enabled !== false,
      patch: o.patch as PerformanceOverlay['patch'],
      from: (o.from && typeof o.from === 'object' ? o.from : { returnedAt: '' }) as PerformanceOverlay['from'],
    });
  }
  return out;
}

/** Parse and validate a project file. Unknown future versions are refused rather than guessed. */
export function parseProject(text: string): { project: Project; warnings: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProjectFormatError('This is not a CUTR project file (it is not JSON).');
  }
  if (!raw || typeof raw !== 'object') throw new ProjectFormatError('This is not a CUTR project file.');
  const o = raw as Record<string, unknown>;
  if (o.format !== PROJECT_FORMAT) throw new ProjectFormatError('This is not a CUTR project file (no "format": "cutr").');
  const version = typeof o.version === 'number' ? o.version : 0;
  if (version > PROJECT_VERSION) throw new ProjectFormatError(`This project was saved by a newer CUTR (format ${version}; this one reads up to ${PROJECT_VERSION}).`);
  if (version < 1) throw new ProjectFormatError('This project file has no format version.');
  const base = newProject();
  const warnings: string[] = [];
  const p = { ...base, ...(o as Partial<Project>) } as Project;
  // version 1 had no creative controls: it opens FREE (exactly as it looked) and is saved as 2
  if (version < 2) p.controls = legacyControls();
  else p.controls = parseControls(o.controls, 'free');
  if (version < 2) warnings.push('Opened a version 1 project: FRAME CONTROL is FREE, so it looks exactly as before.');
  // version 3 adds returned BENDR performances; older projects have none
  if (version >= 3) p.performances = parsePerformances(o.performances, warnings);
  else delete p.performances;
  p.version = projectVersionOf(p);
  if (!Array.isArray(p.colourPersonalities)) p.colourPersonalities = [];
  p.director = { ...base.director, ...(p.director ?? {}) };
  p.director.controls = sanitiseControls(p.director.controls as unknown as Record<string, unknown>);
  if (typeof p.director.seed !== 'number' || !Number.isFinite(p.director.seed)) {
    p.director.seed = base.director.seed;
    warnings.push('The project had no valid seed; a new one was chosen.');
  }
  p.output = { ...base.output, ...(p.output ?? {}) };
  for (const k of ['sections', 'media', 'scenes', 'titles', 'markers', 'lyrics', 'stems', 'personalities'] as const) {
    if (!Array.isArray(p[k])) (p as unknown as Record<string, unknown[]>)[k] = [];
  }
  if (!p.notes || typeof p.notes !== 'object') p.notes = {};
  if (!p.tempo || typeof p.tempo.bpm !== 'number') p.tempo = base.tempo;
  // scenes: make sure every shot has the fields the evaluator needs
  for (const sc of p.scenes) {
    sc.adjust ??= 0;
    sc.events ??= [];
    sc.master ??= {};
    for (const s of sc.shots) {
      s.automation ??= [];
      s.look ??= { ingredients: [], params: {}, master: {}, globals: {} };
      s.look.master ??= {};
      s.look.globals ??= {};
      s.clock ??= 0;
      s.take ??= 0;
    }
  }
  return { project: p, warnings };
}

export function projectFileName(p: Project, ext = '.cutr'): string {
  const base = (p.name || 'untitled').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'untitled';
  return base + ext;
}
