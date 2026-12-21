import { bindCustomEasing } from '@render-riff/timeline';
import { describe, expect, it } from 'vitest';
import {
  easingCubicSides,
  easingKeyHandles,
  easingScreenSlope,
  easingValueSlope,
  hitEasing,
} from './easing-hit';
import { cubicKey, easingAsset, EASING_NAME, view } from './easing-edit-fixtures';
import { easingX, easingY } from './easing-view';

const three = () =>
  easingAsset([
    cubicKey(0, 0),
    cubicKey(0.5, 0.2, { tangentMode: 'user', tangent: 1 }),
    cubicKey(1, 1),
  ]).easings![EASING_NAME]!;

describe('easing handles', () => {
  it('cubic sides: first key out only, last key in only, inner both; linear segments none', () => {
    const e = three();
    expect(easingCubicSides(e.keys, 0)).toEqual(['out']);
    expect(easingCubicSides(e.keys, 1)).toEqual(['in', 'out']);
    expect(easingCubicSides(e.keys, 2)).toEqual(['in']);
    const lin = easingAsset([
      { x: 0, y: 0, interpolation: 'linear' },
      cubicKey(0.5, 0.2),
      cubicKey(1, 1),
    ]).easings![EASING_NAME]!;
    expect(easingCubicSides(lin.keys, 1)).toEqual(['out']);
    expect(easingKeyHandles(lin, view, 0)).toEqual([]);
  });

  it('handle ends lie along the slope, half the neighbour distance when near', () => {
    const e = three();
    const [hin, hout] = easingKeyHandles(e, view, 1);
    expect(hin!.slope).toBe(1);
    // slope 1 => screen slope -(200/2)/100 = -1: out goes right and up
    expect(hout!.x).toBeGreaterThan(hout!.keyX);
    expect(hout!.y).toBeLessThan(hout!.keyY);
    expect(Math.hypot(hout!.x - hout!.keyX, hout!.y - hout!.keyY)).toBeCloseTo(25); // neighbour 50 px away (< 80): half the distance
    expect(hin!.x).toBeLessThan(hin!.keyX);
  });

  it('screen / value slope are inverses', () => {
    expect(easingValueSlope(view, easingScreenSlope(view, 1.7))).toBeCloseTo(1.7);
  });
});

describe('hitEasing', () => {
  const e = three();
  const kx = easingX(view, 0.5);
  const ky = easingY(view, 0.2);

  it('hits a key within tolerance', () => {
    expect(hitEasing(e, view, kx + 3, ky - 3, null)).toEqual({ kind: 'key', index: 1 });
    expect(hitEasing(e, view, kx + 30, ky + 60, null)).toBeNull();
  });

  it('handles of the selected key win over keys and curve', () => {
    const [hin] = easingKeyHandles(e, view, 1);
    expect(hitEasing(e, view, hin!.x, hin!.y, 1)).toEqual({ kind: 'handle', index: 1, side: 'in' });
    // not selected: the handle point is not hit as a handle
    expect(hitEasing(e, view, hin!.x, hin!.y, null)?.kind).not.toBe('handle');
  });

  it('hits the curve at the pointer x, reporting the point on it', () => {
    const f = bindCustomEasing(e);
    const x = 0.25;
    const hit = hitEasing(e, view, easingX(view, x), easingY(view, f(x)) + 2, null);
    expect(hit?.kind).toBe('curve');
    if (hit?.kind === 'curve') {
      expect(hit.x).toBeCloseTo(x);
      expect(hit.y).toBeCloseTo(f(x));
    }
  });

  it('misses far from the curve and outside x 0..1', () => {
    const f = bindCustomEasing(e);
    expect(hitEasing(e, view, easingX(view, 0.25), easingY(view, f(0.25)) + 30, null)).toBeNull();
    expect(hitEasing(e, view, easingX(view, 1.2), easingY(view, 1), null)).toBeNull();
  });
});
