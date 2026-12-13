import { describe, expect, it } from 'vitest';
import { applyFraming } from '../src/timeline/evaluate';
import type { ParamMap } from '../src/bendr/types';

const none = { scale: 1, x: 0, y: 0, rotation: 0 };

describe('footage framing', () => {
  it('leaves the look alone when the framing is neutral', () => {
    const out: ParamMap = { srcZoom: 0.2 };
    applyFraming(out, none);
    expect(out).toEqual({ srcZoom: 0.2 });
  });

  it('maps size, position and rotation onto BENDR source transform params', () => {
    const out: ParamMap = {};
    applyFraming(out, { scale: 8, x: 0.75, y: -0.3, rotation: 90 });
    expect(out.srcZoom).toBeCloseTo(1);
    expect(out.srcX).toBeCloseTo(0.5);
    expect(out.srcY).toBeCloseTo(-0.2);
    expect(out.srcRot).toBeCloseTo(0.5);
  });

  it('adds to what the look already does and stays in range', () => {
    const out: ParamMap = { srcZoom: 0.5, srcRot: 0.9 };
    applyFraming(out, { scale: 64, x: 0, y: 0, rotation: 90 });
    expect(out.srcZoom).toBe(1);
    expect(out.srcRot).toBe(1);
  });

  it('treats a missing or zero size as 100 percent', () => {
    const out: ParamMap = {};
    applyFraming(out, { ...none, scale: 0 });
    expect(out.srcZoom).toBeUndefined();
  });
});
