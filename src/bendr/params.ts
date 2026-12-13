/** BENDR's parameter table, available without the engine (for the director and the timeline). */
import { PARAM_ROWS } from './params.generated';
import type { ParamInfo } from './types';

export const PARAMS: ParamInfo[] = PARAM_ROWS.map(([id, name, sec, min, max, def, master]) => ({ id, name, sec, min, max, def, master: master === 1 }));
export const PARAM: Record<string, ParamInfo> = Object.fromEntries(PARAMS.map((p) => [p.id, p]));

export function clampParam(id: string, v: number): number {
  const p = PARAM[id];
  if (!p || !Number.isFinite(v)) return p?.def ?? 0;
  return v < p.min ? p.min : v > p.max ? p.max : v;
}

export function defaultOf(id: string): number {
  return PARAM[id]?.def ?? 0;
}
