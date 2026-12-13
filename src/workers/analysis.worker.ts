/// <reference lib="webworker" />
/** Runs the song analysis off the main thread. */
import { analyse } from '../analysis/analyse';
import type { SongAnalysis } from '../analysis/model';

export interface AnalysisRequest {
  id: number;
  channels: Float32Array[];
  sampleRate: number;
  beatsPerBar?: number;
}

export type AnalysisMessage =
  | { id: number; type: 'progress'; stage: string; fraction: number }
  | { id: number; type: 'done'; analysis: SongAnalysis }
  | { id: number; type: 'error'; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<AnalysisRequest>) => {
  const { id, channels, sampleRate, beatsPerBar } = ev.data;
  try {
    let last = 0;
    const analysis = analyse(channels, sampleRate, {
      beatsPerBar,
      progress: (stage, fraction) => {
        const now = Date.now();
        if (now - last < 100 && fraction < 1) return;
        last = now;
        ctx.postMessage({ id, type: 'progress', stage, fraction } satisfies AnalysisMessage);
      },
    });
    const f = analysis.features;
    ctx.postMessage({ id, type: 'done', analysis } satisfies AnalysisMessage, [f.rms.buffer, f.bass.buffer, f.mid.buffer, f.high.buffer, f.centroid.buffer, f.flux.buffer, f.loudness.buffer, f.density.buffer] as ArrayBuffer[]);
  } catch (e) {
    ctx.postMessage({ id, type: 'error', message: e instanceof Error ? e.message : String(e) } satisfies AnalysisMessage);
  }
};
