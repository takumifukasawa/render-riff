import { describe, expect, it } from 'vitest';
import {
  applyTimelineOps,
  checkTimelineDoc,
  type DocOp,
  type TimelineAsset,
} from '@render-riff/timeline';
import { NO_MODS } from './gesture-curves';
import {
  easingDeleteSelectedOps,
  easingDragOps,
  easingPress,
  selectionAfterDelete,
} from './gesture-easing';
import { easingKeyHandles } from './easing-hit';
import { cubicKey, easingAsset, EASING_NAME as N, view } from './easing-edit-fixtures';
import { easingX, easingY } from './easing-view';

const at = (x: number, y: number, mods = NO_MODS) => ({
  px: easingX(view, x),
  py: easingY(view, y),
  mods,
});
const alt = { ...NO_MODS, alt: true };
const apply = (a: TimelineAsset, ops: DocOp[]): TimelineAsset => {
  const r = applyTimelineOps(a, ops);
  if (!r.ok) throw new Error('invalid');
  expect(checkTimelineDoc(r.timeline)).toBeNull();
  return r.timeline;
};
const keys = (a: TimelineAsset) => a.easings![N]!.keys;
const mid = () =>
  easingAsset([
    cubicKey(0, 0),
    cubicKey(0.5, 0.2, { tangentMode: 'user', tangent: 1 }),
    cubicKey(1, 1),
  ]);

describe('easingPress', () => {
  it('a key press selects it and starts a key drag', () => {
    const p = easingPress(mid(), N, view, at(0.5, 0.2), null);
    expect(p).toMatchObject({ select: 1, ops: [], gesture: { kind: 'key', index: 1 } });
  });

  it('a handle press (selected key) starts a handle drag', () => {
    const a = mid();
    const [hin] = easingKeyHandles(a.easings![N]!, view, 1);
    const p = easingPress(a, N, view, { px: hin!.x, py: hin!.y, mods: NO_MODS }, 1);
    expect(p.gesture).toEqual({ kind: 'handle', name: N, index: 1, side: 'in' });
  });

  it('a plain click on the curve does nothing; Alt+click and double-click add a key', () => {
    const a = easingAsset();
    const x = 0.5;
    const y = 0.5; // the default S curve passes (0.5, 0.5)
    expect(easingPress(a, N, view, at(x, y), null)).toMatchObject({
      select: null,
      ops: [],
      gesture: null,
    });
    for (const [mods, clicks] of [
      [alt, 1],
      [NO_MODS, 2],
    ] as const) {
      const p = easingPress(a, N, view, at(x, y, mods), null, clicks);
      expect(p.select).toBe(1);
      expect(p.gesture).toMatchObject({ kind: 'key', index: 1 });
      const b = apply(a, p.ops);
      expect(keys(b)).toHaveLength(3);
      expect(keys(b)[1]!.tangentMode).toBe('user');
    }
  });

  it('empty space clears the selection; a refusal is reported', () => {
    expect(easingPress(mid(), N, view, at(0.25, 1.4), 1)).toMatchObject({
      select: null,
      gesture: null,
    });
    const many = Array.from({ length: 64 }, (_, i) => cubicKey(i / 63, i / 63));
    const full = easingAsset(many);
    const p = easingPress(full, N, view, at(0.5 + 0.5 / 63, 0.5 + 0.5 / 63), null, 2);
    // either lands on a key (selected) or on the curve and is refused
    expect(p.refused === 'too-many-keys' || p.gesture !== null).toBe(true);
  });

  it('unknown easing: nothing', () => {
    expect(easingPress(easingAsset(), 'nope', view, at(0.5, 0.5), null, 2).gesture).toBeNull();
  });
});

describe('easingDragOps', () => {
  const a = mid();
  const keyG = { kind: 'key', name: N, index: 1 } as const;

  it('moves an inner key to the pointer (x quantized, y free) and passes validation', () => {
    const r = easingDragOps(a, keyG, view, at(0.3126, 0.9))!;
    expect(r.x).toBe(0.313);
    const b = apply(a, r.ops);
    expect(keys(b)[1]).toMatchObject({ x: 0.313 });
    expect(keys(b)[1]!.y).toBeCloseTo(0.9, 2);
  });

  it('clamps x between the neighbours and reports it', () => {
    const r = easingDragOps(a, keyG, view, at(1.4, 0.2))!;
    expect(r.clamped).toBe(true);
    expect(r.x).toBeLessThan(1);
    apply(a, r.ops);
  });

  it('overshoot is allowed (y beyond 0..1)', () => {
    const r = easingDragOps(a, keyG, view, at(0.5, 1.4))!;
    expect(keys(apply(a, r.ops))[1]!.y).toBeGreaterThan(1.3);
  });

  it('Shift locks the dominant axis', () => {
    const r = easingDragOps(a, keyG, view, at(0.8, 0.25, { ...NO_MODS, shift: true }))!;
    const b = apply(a, r.ops);
    expect(keys(b)[1]!.y).toBe(0.2);
    expect(keys(b)[1]!.x).toBeCloseTo(0.8, 2);
  });

  it('end keys do not move', () => {
    const r = easingDragOps(a, { kind: 'key', name: N, index: 0 }, view, at(0.2, 0.4))!;
    expect(r.ops).toEqual([]);
  });

  it('a handle drag sets a user slope on both sides; Alt breaks one side', () => {
    const g = { kind: 'handle', name: N, index: 1, side: 'out' } as const;
    // out handle to the right and up by the same pixel amount: screen slope -1 => dy/dx = 1 * px ratio
    const k = easingX(view, 0.5);
    const ky = easingY(view, 0.2);
    const r = easingDragOps(a, g, view, { px: k + 50, py: ky - 100, mods: NO_MODS })!;
    expect(r.slope).toBeCloseTo(2); // 100 px up per 50 px right; 1 y = 100 px, 1 x = 100 px
    expect(keys(apply(a, r.ops))[1]).toMatchObject({ tangentMode: 'user', tangent: r.slope });
    const rb = easingDragOps(a, g, view, { px: k + 50, py: ky - 100, mods: alt })!;
    expect(keys(apply(a, rb.ops))[1]).toMatchObject({
      tangentMode: 'break',
      outTangent: r.slope,
      inTangent: 1,
    });
  });

  it('a handle dragged to the wrong side of its key is clamped to a steep slope', () => {
    const g = { kind: 'handle', name: N, index: 1, side: 'out' } as const;
    const r = easingDragOps(a, g, view, {
      px: easingX(view, 0.4),
      py: easingY(view, 0.5),
      mods: NO_MODS,
    })!;
    expect(r.clamped).toBe(true);
    expect(Number.isFinite(r.slope)).toBe(true);
    apply(a, r.ops);
  });

  it('a gone key or easing gives null', () => {
    expect(easingDragOps(a, { kind: 'key', name: N, index: 9 }, view, at(0.5, 0.5))).toBeNull();
    expect(easingDragOps(a, { kind: 'key', name: 'x', index: 1 }, view, at(0.5, 0.5))).toBeNull();
  });
});

describe('delete', () => {
  it('removes the selected inner key; end keys and no selection are refused', () => {
    const a = mid();
    const r = easingDeleteSelectedOps(a, N, 1);
    expect(r.ok).toBe(true);
    if (r.ok) expect(keys(apply(a, r.ops))).toHaveLength(2);
    expect(easingDeleteSelectedOps(a, N, 0).ok).toBe(false);
    expect(easingDeleteSelectedOps(a, N, null)).toMatchObject({ ok: false });
    expect(selectionAfterDelete(1)).toBe(0);
    expect(selectionAfterDelete(0)).toBe(0);
  });
});
