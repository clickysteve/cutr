/**
 * The live link to standalone BENDR (protocol "bendr-link/1", BENDR's docs/API.md).
 *
 * CUTR opens BENDR in a window of its own at BENDR's address with #link=SESSION&from=ORIGIN in the
 * fragment (which never leaves the browser). From then on the two talk only by postMessage, and
 * every message is checked three ways, on both sides:
 *
 *   origin    CUTR only answers BENDR's own origin, which it chose when it opened the window, and
 *             addresses every message to exactly that origin
 *   window    the message must come from the very window CUTR opened (event.source)
 *   session   the random session id CUTR made for this link, on every message
 *
 * clickysteve.github.io is one origin shared by every GitHub Pages project under it, so there the
 * window and the session are what tie the link to BENDR. Nothing is kept in shared storage and no
 * same-site assumption is made. Media goes by content hash: CUTR asks which files BENDR already
 * holds and sends only the others, as Blobs straight to that window (never to any server). The
 * file route (SEND saves a file, BENDR's LOAD opens it; BENDR's SAVE, CUTR opens it) works with or
 * without a link.
 */
import type { MediaRef } from '../../vendor/bendr/bendr-interchange.mjs';
import type { BendrPatch } from './types';

export const LINK_PROTOCOL = 'bendr-link/1';
const MESSAGES = ['hello', 'welcome', 'media-have', 'media-want', 'media-put', 'patch-load', 'patch-return', 'status', 'bye'];

/** Where BENDR is actually served (checked: the GitHub Pages address redirects to the custom domain). */
export const BENDR_PROD_URL = 'https://bendr.allmyfriendsaresynths.com/';
const BENDR_ORIGINS_PROD = ['https://bendr.allmyfriendsaresynths.com', 'https://clickysteve.github.io'];
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{2,5}$/;

const devBuild = () => typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

/** May CUTR link to BENDR at this origin? Localhost only from a development build of CUTR. */
export function bendrOriginAllowed(origin: string): boolean {
  if (BENDR_ORIGINS_PROD.includes(origin)) return true;
  return devBuild() && LOCAL.test(origin);
}

/**
 * BENDR's address: the production one, or (development builds only) one given in the page
 * address as ?bendr=http://localhost:PORT/ for testing against a local BENDR.
 */
export function bendrUrl(): string {
  try {
    const q = new URLSearchParams(location.search).get('bendr');
    if (q && devBuild()) {
      const u = new URL(q);
      if (bendrOriginAllowed(u.origin)) return u.href;
    }
  } catch { /* fall through */ }
  return BENDR_PROD_URL;
}

export type LinkState = 'off' | 'opening' | 'on';

export interface LinkHooks {
  /** a performance came back from BENDR */
  onReturn(patch: BendrPatch): void;
  /** the link changed state */
  onState?(state: LinkState, note?: string): void;
  /** the bytes of a media file by content hash (null if CUTR does not have it) */
  media(hash: string): Promise<Blob | null>;
}

interface Pending {
  patch: BendrPatch;
  label: string;
  resolve: (r: { sent: number; skipped: number; missing: string[] }) => void;
  reject: (e: Error) => void;
}

function sessionId(): string {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export class BendrLink {
  state: LinkState = 'off';
  /** what BENDR said it can do (its hello) */
  caps: Record<string, unknown> | null = null;
  build = '';
  private session = '';
  private origin = '';
  private peer: Window | null = null;
  private pending: Pending | null = null;
  private asks = new Map<string, (have: string[]) => void>();
  private watch: ReturnType<typeof setInterval> | null = null;
  /** hashes BENDR is known to hold this session (asked once, never sent again) */
  private held = new Set<string>();
  private readonly onMessage = (e: MessageEvent) => this.receive(e);

  constructor(private hooks: LinkHooks) {
    window.addEventListener('message', this.onMessage);
  }

  get open(): boolean {
    return this.state !== 'off' && !!this.peer && !this.peer.closed;
  }

  /** Open BENDR linked to CUTR (or bring the linked window forward). Must run from a user gesture. */
  connect(url = bendrUrl()): boolean {
    if (this.open) { this.peer!.focus(); return true; }
    const u = new URL(url);
    if (!bendrOriginAllowed(u.origin)) throw new Error(`CUTR does not link to ${u.origin}.`);
    this.session = sessionId();
    this.origin = u.origin;
    this.held.clear();
    u.hash = `link=${this.session}&from=${encodeURIComponent(location.origin)}`;
    // a named window, with an opener (BENDR checks the opener is who it talks to)
    const w = window.open(u.href, 'bendr-from-cutr');
    if (!w) { this.reset('BENDR\'s window was blocked by the browser. Allow pop-ups for CUTR, or use SAVE and BENDR\'s LOAD.'); return false; }
    this.peer = w;
    this.setState('opening');
    this.watch = setInterval(() => { if (this.peer?.closed) this.reset('BENDR\'s window was closed.'); }, 1000);
    return true;
  }

  /** Send a performance (or look) to BENDR, with the media it names that BENDR does not hold. */
  send(patch: BendrPatch, label: string): Promise<{ sent: number; skipped: number; missing: string[] }> {
    if (this.pending) this.pending.reject(new Error('Replaced by a newer send.'));
    return new Promise((resolve, reject) => {
      this.pending = { patch, label, resolve, reject };
      if (this.state === 'on') void this.flush();
    });
  }

  close(): void {
    if (this.state !== 'off') this.post('bye', {});
    this.reset();
  }

  dispose(): void {
    this.close();
    window.removeEventListener('message', this.onMessage);
  }

  private setState(s: LinkState, note?: string): void {
    this.state = s;
    this.hooks.onState?.(s, note);
  }

  private reset(note?: string): void {
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
    this.peer = null;
    this.session = '';
    this.caps = null;
    this.pending?.reject(new Error(note ?? 'The link to BENDR closed.'));
    this.pending = null;
    for (const f of this.asks.values()) f([]);
    this.asks.clear();
    this.setState('off', note);
  }

  private post(type: string, body: Record<string, unknown>): boolean {
    if (!this.peer || this.peer.closed) return false;
    try {
      this.peer.postMessage({ proto: LINK_PROTOCOL, session: this.session, type, ...body }, this.origin);
      return true;
    } catch (e) {
      console.warn('CUTR link: send failed', e);
      return false;
    }
  }

  private receive(e: MessageEvent): void {
    const d = e.data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object' || d.proto !== LINK_PROTOCOL) return;
    // origin, window and session, every message
    if (this.state === 'off' || e.origin !== this.origin || e.source !== this.peer || d.session !== this.session) return;
    if (typeof d.type !== 'string' || !MESSAGES.includes(d.type)) return;
    switch (d.type) {
      case 'hello': {
        if (this.state !== 'opening') return;
        this.caps = (d.caps && typeof d.caps === 'object' ? d.caps : {}) as Record<string, unknown>;
        this.build = typeof d.build === 'string' ? d.build.slice(0, 32) : '';
        const link = (this.caps.link ?? {}) as { messages?: string[] };
        const take = (this.caps.take ?? {}) as { version?: number };
        // capability negotiation: CUTR needs take version 2 and the media and patch messages
        const need = ['media-want', 'media-put', 'patch-load', 'patch-return'];
        if ((take.version ?? 0) < 2 || !need.every((m) => link.messages?.includes(m))) {
          this.post('bye', {});
          this.reset(`This BENDR (${this.build || 'unknown'}) cannot take a CUTR performance over a link. SAVE and BENDR's LOAD still work.`);
          return;
        }
        this.post('welcome', { app: 'cutr', caps: { link: { protocol: LINK_PROTOCOL, messages: MESSAGES }, take: { version: 2 }, media: { hash: 'sha256' } } });
        this.setState('on', `Linked to BENDR ${this.build}`);
        void this.flush();
        return;
      }
      case 'media-have': {
        const f = this.asks.get(String(d.ask));
        if (!f) return;
        this.asks.delete(String(d.ask));
        f(Array.isArray(d.have) ? d.have.filter((h): h is string => typeof h === 'string') : []);
        return;
      }
      case 'patch-return': {
        const p = d.patch as BendrPatch | undefined;
        if (p && typeof p === 'object') this.hooks.onReturn(p);
        return;
      }
      case 'status':
        if (typeof d.error === 'string') this.hooks.onState?.(this.state, `BENDR: ${d.error.slice(0, 200)}`);
        return;
      case 'bye':
        this.reset('BENDR closed the link.');
        return;
    }
  }

  private want(hashes: string[]): Promise<string[]> {
    const ask = Math.random().toString(36).slice(2);
    return new Promise((resolve) => {
      this.asks.set(ask, resolve);
      this.post('media-want', { ask, hashes });
      setTimeout(() => { if (this.asks.delete(ask)) resolve([]); }, 10000);
    });
  }

  /** Send what is waiting: the media BENDR lacks, then the patch. */
  private async flush(): Promise<void> {
    const job = this.pending;
    if (!job || this.state !== 'on') return;
    this.pending = null;
    try {
      const refs = ((job.patch.media as MediaRef[] | undefined) ?? []).filter((r) => r && typeof r.hash === 'string' && r.hash);
      const ask = refs.map((r) => r.hash).filter((h) => !this.held.has(h));
      const have = new Set(ask.length ? await this.want(ask) : []);
      let sent = 0, skipped = refs.length - ask.length;
      const missing: string[] = [];
      for (const r of refs) {
        if (this.held.has(r.hash)) continue;
        if (have.has(r.hash)) { this.held.add(r.hash); skipped++; continue; }
        const blob = await this.hooks.media(r.hash);
        if (!blob) { missing.push(r.name); continue; }
        this.post('media-put', { ref: r, blob });
        this.held.add(r.hash);
        sent++;
      }
      const ref = ((job.patch.ext as Record<string, { ref?: string }> | undefined)?.cutr?.ref) ?? '';
      if (!this.post('patch-load', { patch: job.patch, ref, label: job.label })) throw new Error('BENDR\'s window is gone.');
      job.resolve({ sent, skipped, missing });
    } catch (e) {
      job.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }
}
