/**
 * The media pool's storage side: importing files, probing them (duration, size, thumbnail,
 * animation), handing the engine object URLs, and relinking missing files.
 *
 * Footage is never read into memory to import it: the File goes into IndexedDB as a Blob and
 * the engine streams it through an object URL. Only small files are hashed whole.
 */
import type { BendrPatch } from '../bendr/types';
import type { MediaItem, MediaKind } from '../project/schema';
import type { MediaResolver } from '../playback/driver';
import { hashBlob, type BlobStore } from './store';

export type ImportKind = MediaKind | 'song' | 'lyrics' | 'project' | 'bundle' | 'personality' | 'palette' | 'unknown';

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|ogv|avi)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i;
const AUDIO_EXT = /\.(wav|wave|mp3|flac|aac|m4a|ogg|oga|opus|aif|aiff)$/i;

export function classify(file: { name: string; type: string }): ImportKind {
  const n = file.name.toLowerCase();
  if (n.endsWith('.cutr.zip')) return 'bundle';
  if (n.endsWith('.cutr')) return 'project';
  if (n.endsWith('.lrc')) return 'lyrics';
  if (n.endsWith('.cutr-personality.json')) return 'personality';
  if (n.endsWith('.palette.json') || n.endsWith('-palette.json')) return 'palette';
  if (file.type.startsWith('audio/') || AUDIO_EXT.test(n)) return 'song';
  if (file.type.startsWith('video/') || VIDEO_EXT.test(n)) return 'video';
  if (file.type.startsWith('image/') || IMAGE_EXT.test(n)) return 'image';
  if (n.endsWith('.json')) return 'patch';
  if (file.type.startsWith('text/') || n.endsWith('.txt')) return 'text';
  return 'unknown';
}

export function defaultItem(id: string, kind: MediaKind, name: string, hash: string, hashMode: 'full' | 'sampled', bytes: number, mime: string): MediaItem {
  return { id, kind, name, hash, hashMode, bytes, mime, in: 0, out: null, loop: true, speed: 1, reverse: false, freeze: false, scale: 1, x: 0, y: 0, rotation: 0, weight: 1, favourite: false, excluded: false };
}

/** Is this image animated (GIF with several frames, APNG, animated WebP)? Reads the header only. */
export async function isAnimated(b: Blob): Promise<boolean> {
  const head = new Uint8Array(await b.slice(0, Math.min(b.size, 512 * 1024)).arrayBuffer());
  const s = (o: number, n: number) => String.fromCharCode(...head.subarray(o, o + n));
  if (s(0, 3) === 'GIF') {
    let frames = 0;
    for (let i = 0; i < head.length - 1; i++) if (head[i] === 0x21 && head[i + 1] === 0xf9) if (++frames > 1) return true;
    return false;
  }
  if (head[0] === 0x89 && s(1, 3) === 'PNG') return s(0, head.length).includes('acTL');
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP') return s(12, 64).includes('ANIM') || s(0, 256).includes('ANMF');
  return false;
}

export function probeVideo(url: string): Promise<{ duration: number; width: number; height: number; thumb: string | null }> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.playsInline = true;
    const fail = () => reject(new Error('This browser cannot play this video file.'));
    const t = setTimeout(fail, 20000);
    v.addEventListener('error', () => { clearTimeout(t); fail(); });
    v.addEventListener('loadedmetadata', () => {
      const duration = Number.isFinite(v.duration) ? v.duration : 0;
      v.currentTime = Math.min(duration * 0.1, 5);
    }, { once: true });
    v.addEventListener('seeked', () => {
      clearTimeout(t);
      let thumb: string | null = null;
      try {
        const c = document.createElement('canvas');
        c.width = 64; c.height = 36;
        c.getContext('2d')!.drawImage(v, 0, 0, 64, 36);
        thumb = c.toDataURL('image/png');
      } catch { /* no thumbnail */ }
      resolve({ duration: Number.isFinite(v.duration) ? v.duration : 0, width: v.videoWidth, height: v.videoHeight, thumb });
      v.removeAttribute('src');
      v.load();
    }, { once: true });
    v.src = url;
  });
}

export async function probeImage(b: Blob): Promise<{ width: number; height: number; thumb: string | null }> {
  const bmp = await createImageBitmap(b);
  const c = document.createElement('canvas');
  c.width = 64; c.height = 36;
  const g = c.getContext('2d')!;
  const k = Math.max(64 / bmp.width, 36 / bmp.height);
  g.drawImage(bmp, (64 - bmp.width * k) / 2, (36 - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
  const out = { width: bmp.width, height: bmp.height, thumb: c.toDataURL('image/png') };
  bmp.close();
  return out;
}

export function parsePatchText(text: string): BendrPatch | null {
  try {
    const o = JSON.parse(text) as BendrPatch;
    if (o && typeof o === 'object' && (o.app === 'bendr' || (o.chan && typeof o.chan === 'object'))) return o;
  } catch { /* not JSON */ }
  return null;
}

export class MediaLibrary implements MediaResolver {
  private urls = new Map<string, string>();
  readonly thumbs = new Map<string, string>();
  private items = new Map<string, MediaItem>();

  constructor(readonly store: BlobStore) {}

  /** Keep the resolver in step with the project's media list. */
  sync(items: MediaItem[]): void {
    this.items = new Map(items.map((m) => [m.id, m]));
  }

  kind(id: string): 'video' | 'image' | null {
    const k = this.items.get(id)?.kind;
    return k === 'video' || k === 'image' ? k : null;
  }
  animated(id: string): boolean {
    return !!this.items.get(id)?.animated;
  }

  async url(id: string): Promise<string | null> {
    const have = this.urls.get(id);
    if (have) return have;
    const item = this.items.get(id);
    if (!item) return null;
    const rec = await this.store.get(item.hash);
    if (!rec) return null;
    const u = URL.createObjectURL(rec.blob);
    this.urls.set(id, u);
    return u;
  }

  /** Import footage, a still or a patch/text file. Returns the new pool item. */
  async importFile(file: File, kind: MediaKind): Promise<MediaItem> {
    const { id: hash, mode } = await hashBlob(file);
    await this.store.put({ id: hash, name: file.name, type: file.type, size: file.size, added: Date.now(), hashMode: mode }, file);
    const item = defaultItem('m' + hash.slice(0, 14), kind, file.name, hash, mode, file.size, file.type);
    await this.describe(item, file);
    return item;
  }

  /** Probe an item from its stored bytes (duration, size, thumbnail; patch and text contents). */
  async describe(item: MediaItem, blob?: Blob): Promise<void> {
    const b = blob ?? (await this.store.get(item.hash))?.blob;
    if (!b) { item.missing = true; return; }
    item.missing = false;
    if (item.kind === 'video') {
      const u = URL.createObjectURL(b);
      try {
        const p = await probeVideo(u);
        item.duration = p.duration; item.width = p.width; item.height = p.height;
        if (p.thumb) this.thumbs.set(item.id, p.thumb);
      } finally {
        URL.revokeObjectURL(u);
      }
    } else if (item.kind === 'image') {
      const p = await probeImage(b);
      item.width = p.width; item.height = p.height;
      item.animated = await isAnimated(b);
      if (p.thumb) this.thumbs.set(item.id, p.thumb);
    } else if (item.kind === 'patch') {
      const patch = parsePatchText(await b.text());
      if (!patch) throw new Error(`${item.name} is not a BENDR patch.`);
      item.patch = patch;
    } else if (item.kind === 'text') {
      item.text = (await b.text()).slice(0, 20000);
    }
  }

  /** Check which project items are missing from this browser's storage. */
  async checkMissing(items: MediaItem[]): Promise<MediaItem[]> {
    const out: MediaItem[] = [];
    for (const m of items) {
      m.missing = !(await this.store.has(m.hash));
      if (m.missing) out.push(m);
      else if (!this.thumbs.has(m.id) && (m.kind === 'video' || m.kind === 'image')) void this.describe(m).catch(() => {});
    }
    return out;
  }

  /**
   * Relink a missing item to a file. Returns 'ok' when the content matches, 'different' when
   * the file is not the same content (it is linked anyway if `force`).
   */
  async relink(item: MediaItem, file: File, force = false): Promise<'ok' | 'different'> {
    const { id: hash, mode } = await hashBlob(file);
    const same = hash === item.hash;
    if (!same && !force) return 'different';
    await this.store.put({ id: hash, name: file.name, type: file.type, size: file.size, added: Date.now(), hashMode: mode }, file);
    item.hash = hash; item.hashMode = mode; item.bytes = file.size; item.missing = false;
    const old = this.urls.get(item.id);
    if (old) { URL.revokeObjectURL(old); this.urls.delete(item.id); }
    await this.describe(item, file);
    return same ? 'ok' : 'different';
  }

  release(): void {
    for (const u of this.urls.values()) URL.revokeObjectURL(u);
    this.urls.clear();
  }
}
