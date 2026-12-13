/**
 * A small IndexedDB key-value store for CUTR's own records: the autosave (crash recovery),
 * recent projects, and the song analysis cache (keyed by the song's content hash, so a song
 * is analysed once per browser). Falls back to memory when IndexedDB is unavailable.
 */
export class KvStore {
  private db: Promise<IDBDatabase> | null = null;
  private mem = new Map<string, unknown>();
  private broken = typeof indexedDB === 'undefined';
  constructor(readonly dbName = 'cutr') {}

  private open(): Promise<IDBDatabase> {
    if (!this.db) {
      this.db = new Promise((res, rej) => {
        const r = indexedDB.open(this.dbName, 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error ?? new Error('IndexedDB unavailable'));
      });
    }
    return this.db;
  }

  private async tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction('kv', mode);
      const r = fn(t.objectStore('kv'));
      t.oncomplete = () => res(r.result);
      t.onerror = () => rej(t.error ?? new Error('IndexedDB error'));
      t.onabort = () => rej(t.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async get<T>(key: string): Promise<T | null> {
    if (this.broken) return (this.mem.get(key) as T) ?? null;
    try {
      return ((await this.tx('readonly', (s) => s.get(key))) as T) ?? null;
    } catch {
      this.broken = true;
      return (this.mem.get(key) as T) ?? null;
    }
  }

  async set(key: string, value: unknown): Promise<void> {
    if (this.broken) {
      this.mem.set(key, value);
      return;
    }
    await this.tx('readwrite', (s) => s.put(value, key));
  }

  async delete(key: string): Promise<void> {
    this.mem.delete(key);
    if (this.broken) return;
    await this.tx('readwrite', (s) => s.delete(key));
  }

  async keys(): Promise<string[]> {
    if (this.broken) return [...this.mem.keys()];
    return (await this.tx('readonly', (s) => s.getAllKeys())).map(String);
  }
}
