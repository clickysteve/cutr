/**
 * THE FRIDGE: a personal library of material worth keeping, across projects.
 *
 * Items hold copies, never references into a project: a shot's look, source and automation, a
 * region or loop of shots (times from 0), a BENDR patch, a still, a colour treatment and the frame
 * settings it was seen with. The thumbnail is a real frame rendered by BENDR.
 *
 * Storage (this browser only, never uploaded):
 *   cutr-fridge         IndexedDB key-value: the items (JSON)
 *   cutr-fridge-media   IndexedDB blobs, content-addressed by the same hash as the media pool:
 *                       stills, and copies of the footage and images the items use (files up to
 *                       FRIDGE_COPY_LIMIT; bigger ones are referenced by hash and found in the
 *                       media pool, or relinked)
 *
 * Deleting a project never touches the Fridge, and a project never depends on it: applying an
 * item copies what it needs into the project. Nothing is deleted without being asked.
 */
import { createZip, readZip } from '@slopfactory/core/export';
import type { BendrPatch } from '../bendr/types';
import type { ColourTreatment, FrameSettings } from '../control/types';
import { hashBlob, IndexedDbBlobStore, MemoryBlobStore, type BlobStore } from '../media/store';
import { KvStore } from '../project/kv';
import type { MediaItem, Shot } from '../project/schema';
import { newId } from '../util/rng';

export type FridgeKind = 'shot' | 'region' | 'loop' | 'patch' | 'still' | 'look' | 'bred';
export const FRIDGE_KINDS: { id: FridgeKind; label: string }[] = [
  { id: 'shot', label: 'SHOT' },
  { id: 'region', label: 'REGION' },
  { id: 'loop', label: 'LOOP' },
  { id: 'patch', label: 'PATCH' },
  { id: 'still', label: 'STILL' },
  { id: 'look', label: 'LOOK' },
  { id: 'bred', label: 'BRED' },
];

export const FRIDGE_COPY_LIMIT = 256 * 1024 * 1024;
export const FRIDGE_FORMAT = 'cutr-fridge';

export interface FridgeItem {
  id: string;
  kind: FridgeKind;
  name: string;
  tags: string[];
  favourite: boolean;
  created: number;
  modified: number;
  notes?: string;
  /** where it came from (informational) */
  origin: { project?: string; song?: string; start?: number; end?: number; personality?: string; seed?: number };
  /** seconds of material (shot, region, loop) */
  duration?: number;
  /** shot, region, loop, look, bred: shots with times from 0 */
  shots?: Shot[];
  /** patch: a BENDR patch (also kept for shots whose look came from a patch) */
  patch?: BendrPatch;
  /** the colour treatment it was seen with (master, scene and shot combined) */
  treatment?: ColourTreatment | null;
  /** the frame settings it was seen with */
  frame?: FrameSettings;
  /** the media items its shots use (copies, to add to a project that lacks them) */
  media: MediaItem[];
  /** a frame of it, rendered by BENDR (JPEG data URL, 160 x 90) */
  thumb?: string;
  /** still: blob id of the PNG in the Fridge's blob store */
  still?: string;
  /** bred: the parents' ids */
  parents?: string[];
  version: 1;
}

export interface FridgeUsage {
  items: number;
  blobs: number;
  bytes: number;
}

function sanitiseItem(raw: unknown): FridgeItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Partial<FridgeItem>;
  if (typeof o.id !== 'string' || typeof o.kind !== 'string' || !FRIDGE_KINDS.some((k) => k.id === o.kind)) return null;
  return {
    id: o.id,
    kind: o.kind,
    name: typeof o.name === 'string' ? o.name.slice(0, 80) : 'UNTITLED',
    tags: Array.isArray(o.tags) ? o.tags.filter((t): t is string => typeof t === 'string').slice(0, 20) : [],
    favourite: !!o.favourite,
    created: Number(o.created) || Date.now(),
    modified: Number(o.modified) || Date.now(),
    notes: typeof o.notes === 'string' ? o.notes : undefined,
    origin: o.origin && typeof o.origin === 'object' ? o.origin : {},
    duration: typeof o.duration === 'number' ? o.duration : undefined,
    shots: Array.isArray(o.shots) ? o.shots : undefined,
    patch: o.patch && typeof o.patch === 'object' ? o.patch : undefined,
    treatment: o.treatment ?? null,
    frame: o.frame,
    media: Array.isArray(o.media) ? o.media : [],
    thumb: typeof o.thumb === 'string' && o.thumb.startsWith('data:image/') ? o.thumb : undefined,
    still: typeof o.still === 'string' ? o.still : undefined,
    parents: Array.isArray(o.parents) ? o.parents.filter((x): x is string => typeof x === 'string') : undefined,
    version: 1,
  };
}

export class Fridge {
  readonly kv: KvStore;
  readonly blobs: BlobStore;
  private cache: FridgeItem[] | null = null;
  private listeners = new Set<() => void>();

  constructor(kvName = 'cutr-fridge', blobName = 'cutr-fridge-media') {
    this.kv = new KvStore(kvName);
    this.blobs = typeof indexedDB !== 'undefined' ? new IndexedDbBlobStore(blobName) : new MemoryBlobStore();
  }

  on(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(): void {
    for (const f of this.listeners) f();
  }

  async list(): Promise<FridgeItem[]> {
    if (!this.cache) {
      const keys = (await this.kv.keys()).filter((k) => k.startsWith('item:'));
      const items: FridgeItem[] = [];
      for (const k of keys) {
        const it = sanitiseItem(await this.kv.get(k));
        if (it) items.push(it);
      }
      this.cache = items.sort((a, b) => b.created - a.created);
    }
    return this.cache.slice();
  }

  async get(id: string): Promise<FridgeItem | null> {
    return (await this.list()).find((x) => x.id === id) ?? null;
  }

  async put(item: FridgeItem): Promise<FridgeItem> {
    const it = { ...item, modified: Date.now() };
    await this.kv.set('item:' + it.id, it);
    if (this.cache) this.cache = [it, ...this.cache.filter((x) => x.id !== it.id)].sort((a, b) => b.created - a.created);
    this.emit();
    return it;
  }

  /** Delete items (the caller has asked the user). Blobs no other item uses go too. */
  async delete(ids: string[]): Promise<void> {
    for (const id of ids) await this.kv.delete('item:' + id);
    if (this.cache) this.cache = this.cache.filter((x) => !ids.includes(x.id));
    await this.collect();
    this.emit();
  }

  async duplicate(id: string): Promise<FridgeItem | null> {
    const it = await this.get(id);
    if (!it) return null;
    return this.put({ ...structuredClone(it), id: newId('f'), name: (it.name + ' COPY').slice(0, 80), created: Date.now(), favourite: false });
  }

  /** Blobs referenced by any item: stills and media copies. */
  private async referenced(): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const it of await this.list()) {
      if (it.still) ids.add(it.still);
      for (const m of it.media) ids.add(m.hash);
    }
    return ids;
  }

  /** Remove blobs no item uses any more. */
  async collect(): Promise<number> {
    const keep = await this.referenced();
    let n = 0;
    for (const b of await this.blobs.list()) {
      if (!keep.has(b.id)) {
        await this.blobs.delete(b.id);
        n++;
      }
    }
    return n;
  }

  async usage(): Promise<FridgeUsage> {
    const items = await this.list();
    const blobs = await this.blobs.list();
    const json = items.reduce((s, it) => s + JSON.stringify(it).length, 0);
    return { items: items.length, blobs: blobs.length, bytes: json + blobs.reduce((s, b) => s + b.size, 0) };
  }

  /** Store a still PNG; returns its blob id. */
  async putStill(png: Blob, name: string): Promise<string> {
    const { id, mode } = await hashBlob(png);
    await this.blobs.put({ id, name, type: 'image/png', size: png.size, added: Date.now(), hashMode: mode }, png);
    return id;
  }

  async getBlob(id: string): Promise<Blob | null> {
    return (await this.blobs.get(id))?.blob ?? null;
  }

  /**
   * Copy the media an item uses from the media pool's store into the Fridge (files up to
   * FRIDGE_COPY_LIMIT). Returns the names of files that were too big or not found: those stay
   * references by content and are found again in the pool, or relinked.
   */
  async keepMedia(media: MediaItem[], pool: BlobStore): Promise<string[]> {
    const left: string[] = [];
    for (const m of media) {
      if (await this.blobs.has(m.hash)) continue;
      if (m.bytes > FRIDGE_COPY_LIMIT) { left.push(m.name); continue; }
      const rec = await pool.get(m.hash);
      if (!rec) { left.push(m.name); continue; }
      await this.blobs.put({ ...rec.meta }, rec.blob);
    }
    return left;
  }

  /** Media an item needs that neither the Fridge nor the pool's store has. */
  async missingMedia(item: FridgeItem, pool: BlobStore): Promise<MediaItem[]> {
    const out: MediaItem[] = [];
    for (const m of item.media) if (!(await this.blobs.has(m.hash)) && !(await pool.has(m.hash))) out.push(m);
    return out;
  }

  /** Relink: a file for a missing media item (checked by content). */
  async relink(m: MediaItem, file: File): Promise<'ok' | 'different'> {
    const { id, mode } = await hashBlob(file);
    if (id !== m.hash) return 'different';
    await this.blobs.put({ id, name: m.name, type: file.type || m.mime, size: file.size, added: Date.now(), hashMode: mode }, file);
    this.emit();
    return 'ok';
  }

  /** Copy the item's media into the pool's store (applying an item to a project). */
  async restoreMedia(item: FridgeItem, pool: BlobStore): Promise<string[]> {
    const missing: string[] = [];
    for (const m of item.media) {
      if (await pool.has(m.hash)) continue;
      const rec = await this.blobs.get(m.hash);
      if (rec) await pool.put(rec.meta, rec.blob);
      else missing.push(m.name);
    }
    return missing;
  }

  /** A portable archive: fridge.json, plus media/<hash> and stills/<id>. */
  async exportZip(ids: string[], pool?: BlobStore): Promise<{ bytes: Uint8Array; skipped: string[] }> {
    const items = (await this.list()).filter((x) => ids.includes(x.id));
    const enc = new TextEncoder();
    const entries = [{ name: 'fridge.json', data: enc.encode(JSON.stringify({ format: FRIDGE_FORMAT, version: 1, exported: new Date().toISOString(), items }, null, 1)) }];
    const done = new Set<string>();
    const skipped: string[] = [];
    for (const it of items) {
      if (it.still && !done.has(it.still)) {
        const b = await this.getBlob(it.still);
        if (b) entries.push({ name: `stills/${it.still}.png`, data: new Uint8Array(await b.arrayBuffer()) });
        done.add(it.still);
      }
      for (const m of it.media) {
        if (done.has(m.hash)) continue;
        done.add(m.hash);
        const rec = (await this.blobs.get(m.hash)) ?? (pool ? await pool.get(m.hash) : null);
        if (rec) entries.push({ name: `media/${m.hash}`, data: new Uint8Array(await rec.blob.arrayBuffer()) });
        else skipped.push(m.name);
      }
    }
    return { bytes: createZip(entries), skipped };
  }

  /** Import an archive: every item gets a new id (nothing in the Fridge is replaced). */
  async importZip(bytes: Uint8Array): Promise<{ added: number; problems: string[] }> {
    const entries = await readZip(bytes, { maxEntries: 5000, maxTotalBytes: 4 * 1024 ** 3 });
    const doc = entries.find((e) => e.name === 'fridge.json');
    if (!doc) throw new Error('not a CUTR Fridge archive (no fridge.json)');
    const o = JSON.parse(new TextDecoder().decode(doc.data)) as { format?: string; items?: unknown[] };
    if (o.format !== FRIDGE_FORMAT) throw new Error('not a CUTR Fridge archive');
    const problems: string[] = [];
    let added = 0;
    for (const raw of o.items ?? []) {
      const it = sanitiseItem(raw);
      if (!it) { problems.push('one item could not be read'); continue; }
      if (it.still) {
        const e = entries.find((x) => x.name === `stills/${it.still}.png`);
        if (e) await this.putStill(new Blob([e.data as BlobPart], { type: 'image/png' }), it.name);
      }
      for (const m of it.media) {
        const e = entries.find((x) => x.name === `media/${m.hash}`);
        if (!e) continue;
        const blob = new Blob([e.data as BlobPart], { type: m.mime });
        await this.blobs.put({ id: m.hash, name: m.name, type: m.mime, size: blob.size, added: Date.now(), hashMode: m.hashMode }, blob);
      }
      await this.put({ ...it, id: newId('f'), created: Date.now() });
      added++;
    }
    return { added, problems };
  }
}

/** Search and filter (the window's list). */
export function filterItems(items: FridgeItem[], q: { text?: string; kind?: FridgeKind | 'all' | 'fav'; tag?: string }): FridgeItem[] {
  const text = (q.text ?? '').trim().toLowerCase();
  return items.filter((it) => {
    if (q.kind === 'fav' && !it.favourite) return false;
    if (q.kind && q.kind !== 'all' && q.kind !== 'fav' && it.kind !== q.kind) return false;
    if (q.tag && !it.tags.includes(q.tag)) return false;
    if (!text) return true;
    const hay = [it.name, it.kind, ...it.tags, it.origin.project ?? '', it.origin.song ?? '', it.origin.personality ?? '', ...(it.shots ?? []).flatMap((s) => s.look.ingredients)].join(' ').toLowerCase();
    return text.split(/\s+/).every((w) => hay.includes(w));
  });
}
