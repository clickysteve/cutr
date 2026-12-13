/**
 * Where media bytes live: IndexedDB in this browser, keyed by content hash, so the same file
 * imported twice is stored once and a project can find its media again.
 *
 *   songs                       Core's IndexedDbSampleStore (the bytes are read for decoding
 *                               anyway; Core hashes them with SHA-256)
 *   footage, stills, patches    CUTR's blob store below: the File is stored as a Blob, which
 *                               IndexedDB keeps on disk without reading it into memory. Files
 *                               up to HASH_FULL_LIMIT are hashed whole; larger ones by a
 *                               sample (size + three 2 MB slices), noted as hashMode 'sampled'.
 */
import { IndexedDbSampleStore, MemorySampleStore, sha256Hex, type SampleStore } from '@slopfactory/core/storage';

export const HASH_FULL_LIMIT = 64 * 1024 * 1024;
const SLICE = 2 * 1024 * 1024;

export interface BlobMeta {
  id: string;
  name: string;
  type: string;
  size: number;
  added: number;
  hashMode: 'full' | 'sampled';
}

export interface BlobStore {
  put(meta: BlobMeta, blob: Blob): Promise<void>;
  get(id: string): Promise<{ meta: BlobMeta; blob: Blob } | null>;
  has(id: string): Promise<boolean>;
  delete(id: string): Promise<void>;
  list(): Promise<BlobMeta[]>;
}

export async function hashBlob(b: Blob): Promise<{ id: string; mode: 'full' | 'sampled' }> {
  if (b.size <= HASH_FULL_LIMIT) return { id: await sha256Hex(await b.arrayBuffer()), mode: 'full' };
  const parts: BlobPart[] = [new TextEncoder().encode(`cutr-sampled:${b.size}:`)];
  for (const at of [0, Math.floor(b.size / 2 - SLICE / 2), b.size - SLICE]) parts.push(await b.slice(at, at + SLICE).arrayBuffer());
  return { id: 's' + (await sha256Hex(await new Blob(parts).arrayBuffer())), mode: 'sampled' };
}

export class IndexedDbBlobStore implements BlobStore {
  private db: Promise<IDBDatabase> | null = null;
  constructor(readonly dbName = 'cutr-media') {}

  private open(): Promise<IDBDatabase> {
    if (!this.db) {
      this.db = new Promise((res, rej) => {
        const r = indexedDB.open(this.dbName, 1);
        r.onupgradeneeded = () => {
          r.result.createObjectStore('blobs', { keyPath: 'meta.id' });
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error ?? new Error('IndexedDB unavailable'));
      });
    }
    return this.db;
  }
  private async run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise((res, rej) => {
      const tx = db.transaction('blobs', mode);
      const req = fn(tx.objectStore('blobs'));
      tx.oncomplete = () => res(req.result);
      tx.onerror = () => rej(tx.error ?? req.error ?? new Error('IndexedDB error'));
      tx.onabort = () => rej(tx.error ?? new Error('IndexedDB transaction aborted (storage full?)'));
    });
  }
  async put(meta: BlobMeta, blob: Blob): Promise<void> {
    if (await this.has(meta.id)) return;
    await this.run('readwrite', (s) => s.put({ meta, blob }));
  }
  async get(id: string): Promise<{ meta: BlobMeta; blob: Blob } | null> {
    return ((await this.run('readonly', (s) => s.get(id))) as { meta: BlobMeta; blob: Blob } | undefined) ?? null;
  }
  async has(id: string): Promise<boolean> {
    return (await this.run('readonly', (s) => s.count(id))) > 0;
  }
  async delete(id: string): Promise<void> {
    await this.run('readwrite', (s) => s.delete(id));
  }
  async list(): Promise<BlobMeta[]> {
    const all = (await this.run('readonly', (s) => s.getAll())) as { meta: BlobMeta }[];
    return all.map((x) => x.meta);
  }
}

export class MemoryBlobStore implements BlobStore {
  private items = new Map<string, { meta: BlobMeta; blob: Blob }>();
  async put(meta: BlobMeta, blob: Blob): Promise<void> { this.items.set(meta.id, { meta, blob }); }
  async get(id: string) { return this.items.get(id) ?? null; }
  async has(id: string) { return this.items.has(id); }
  async delete(id: string) { this.items.delete(id); }
  async list() { return [...this.items.values()].map((x) => x.meta); }
}

export function songStore(): SampleStore {
  try {
    if (typeof indexedDB !== 'undefined') return new IndexedDbSampleStore('cutr-songs');
  } catch {
    /* fall through */
  }
  return new MemorySampleStore();
}

export function blobStore(): BlobStore {
  return typeof indexedDB !== 'undefined' ? new IndexedDbBlobStore() : new MemoryBlobStore();
}

/** Storage use and quota for the status bar and the storage dialog. */
export async function storageEstimate(): Promise<{ usage: number; quota: number; persisted: boolean } | null> {
  if (!navigator.storage?.estimate) return null;
  const e = await navigator.storage.estimate();
  const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
  return { usage: e.usage ?? 0, quota: e.quota ?? 0, persisted };
}

export function formatBytes(n: number): string {
  if (n < 1024) return n + ' B';
  if (n < 1024 ** 2) return (n / 1024).toFixed(0) + ' KB';
  if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(1) + ' MB';
  return (n / 1024 ** 3).toFixed(2) + ' GB';
}
