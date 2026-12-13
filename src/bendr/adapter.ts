/**
 * The BENDR adapter: loads the real BENDR engine (the pinned upstream build, with CUTR's bridge
 * injected; see scripts/build-engine.mjs) into an isolated, same-origin iframe and exposes it
 * as a typed object. BENDR keeps its own window, globals, DOM and WebGL context; CUTR talks to
 * it only through `window.__cutr` (src/bendr/engine/bridge.js).
 *
 * Two modes:
 *  - engine: hidden; CUTR renders every frame with render(now, dt) and copies the canvas.
 *  - editor: BENDR's full interface, running its own loop, for detailed patch editing.
 */
import { BRIDGE_API_VERSION, type BendrBridge, type EngineInfo } from './types';

export class EngineError extends Error {
  constructor(
    message: string,
    public code: 'load' | 'contract' | 'version' | 'webgl' | 'timeout',
  ) {
    super(message);
  }
}

export interface EngineOptions {
  /** where the iframe lives (it is hidden in engine mode) */
  host: HTMLElement;
  mode?: 'engine' | 'editor';
  /** default: engine/bendr-engine.html next to the application */
  url?: string;
  timeoutMs?: number;
}

export const ENGINE_URL = 'engine/bendr-engine.html';

export class BendrEngine {
  private constructor(
    readonly frame: HTMLIFrameElement,
    readonly bridge: BendrBridge,
    readonly info: EngineInfo,
  ) {}

  static async create(o: EngineOptions): Promise<BendrEngine> {
    const mode = o.mode ?? 'engine';
    const f = document.createElement('iframe');
    f.title = mode === 'engine' ? 'BENDR engine (hidden renderer)' : 'BENDR';
    f.setAttribute('aria-hidden', mode === 'engine' ? 'true' : 'false');
    if (mode === 'engine') {
      // off-screen but laid out: BENDR's panel builds normally, and nobody sees it
      Object.assign(f.style, { position: 'fixed', left: '-4000px', top: '0', width: '960px', height: '540px', border: '0', visibility: 'hidden', pointerEvents: 'none' });
    } else {
      Object.assign(f.style, { width: '100%', height: '100%', border: '0', display: 'block', background: '#000' });
    }
    const url = (o.url ?? ENGINE_URL) + (mode === 'editor' ? '?mode=editor' : '?mode=engine');
    const loaded = new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new EngineError('The BENDR engine did not start in time.', 'timeout')), o.timeoutMs ?? 30000);
      f.addEventListener('load', () => {
        clearTimeout(t);
        res();
      });
      f.addEventListener('error', () => {
        clearTimeout(t);
        rej(new EngineError('The BENDR engine could not be loaded.', 'load'));
      });
    });
    f.src = url;
    o.host.appendChild(f);
    try {
      await loaded;
    } catch (e) {
      f.remove();
      throw e;
    }
    const w = f.contentWindow as (Window & { __cutr?: BendrBridge }) | null;
    const bridge = w?.__cutr;
    if (!bridge) {
      f.remove();
      throw new EngineError('The BENDR engine loaded without its CUTR bridge (is public/engine/bendr-engine.html generated?).', 'load');
    }
    if (bridge.apiVersion !== BRIDGE_API_VERSION) {
      f.remove();
      throw new EngineError(`The BENDR bridge is version ${bridge.apiVersion}; CUTR needs ${BRIDGE_API_VERSION}.`, 'version');
    }
    if (!bridge.ready) {
      f.remove();
      throw new EngineError(`This BENDR build is missing what CUTR relies on: ${bridge.missing.join(', ')}.`, 'contract');
    }
    const info = bridge.describe();
    const eng = new BendrEngine(f, bridge, info);
    if (mode === 'engine' && eng.bridge.stats().ctxLost) throw new EngineError('BENDR could not get a WebGL 2 context.', 'webgl');
    return eng;
  }

  get canvas(): HTMLCanvasElement {
    return this.bridge.canvas();
  }

  /** Release the engine: its GPU memory, decoders and window. */
  dispose(): void {
    try {
      this.bridge.pauseVideos();
      const gl = this.bridge.canvas().getContext('webgl2');
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      /* already gone */
    }
    this.frame.src = 'about:blank';
    this.frame.remove();
  }
}
