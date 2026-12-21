import { describe, expect, it } from 'vitest';
import { bindCustomEasing } from './easing-custom';
import {
  addEasingKeyOps,
  createEasingOps,
  deleteEasingKeyOps,
  deleteEasingOps,
  easingReferences,
  easingTangentModeOps,
  MAX_EASING_KEYS,
  moveEasingKeyOps,
  nextEasingName,
  renameEasingOps,
  setEasingKeyInterpolationOps,
  setEasingTangentOps,
  type EasingEditResult,
} from './easing-edit';
import { fullTimeline } from './test-fixtures';
import { applyTimelineOps, checkTimelineDoc } from './timeline-doc';
import type { CustomEasing, EasingKey, TimelineAsset } from './types';

/** Apply an ok result and require a valid timeline (every ok result must keep the file valid). */
function apply(t: TimelineAsset, r: EasingEditResult): TimelineAsset {
  if (!r.ok) throw new Error(`refused: ${r.reason} ${r.message}`);
  const a = applyTimelineOps(t, r.ops);
  if (!a.ok) throw new Error(`invalid: ${JSON.stringify(a.error)}`);
  expect(checkTimelineDoc(a.timeline)).toBeNull();
  return a.timeline;
}
function refused(r: EasingEditResult): string {
  if (r.ok) throw new Error('expected a refusal');
  expect(r.message.length).toBeGreaterThan(0);
  return r.reason;
}

/** The fixture plus a curve key that references `custom:snap` and a clip easeIn on it. */
function withRefs(): TimelineAsset {
  const t = fullTimeline();
  const clip = (t.tracks[0] as Extract<TimelineAsset['tracks'][number], { kind: 'property' }>)
    .clips[0]!;
  clip.curves[0]!.keys[0] = {
    tick: 0,
    value: 0,
    interpolation: 'ease',
    ease: 'custom:snap',
  };
  expect(checkTimelineDoc(t)).toBeNull();
  return t;
}
const easing = (t: TimelineAsset, name: string): CustomEasing => t.easings![name]!;
const sKeys = (t: TimelineAsset): EasingKey[] => easing(t, 'snap').keys;

describe('createEasingOps', () => {
  it('adds a smooth S (two cubic auto keys) under the next free name', () => {
    const t = { ...fullTimeline(), tracks: [] };
    delete t.easings;
    const r = createEasingOps(t);
    expect(r.ok && r.name).toBe('ease');
    let next = apply(t, r);
    expect(easing(next, 'ease').keys).toEqual([
      { x: 0, y: 0, interpolation: 'cubic' },
      { x: 1, y: 1, interpolation: 'cubic' },
    ]);
    const r2 = createEasingOps(next);
    expect(r2.ok && r2.name).toBe('ease-2');
    next = apply(next, r2);
    expect(nextEasingName(next)).toBe('ease-3');
  });

  it('takes a name and keys', () => {
    const t = fullTimeline();
    const keys: EasingKey[] = [
      { x: 0, y: 0, interpolation: 'linear' },
      { x: 0.3, y: 1.2, interpolation: 'linear' },
      { x: 1, y: 1, interpolation: 'linear' },
    ];
    const next = apply(t, createEasingOps(t, { name: 'back', keys }));
    expect(easing(next, 'back').keys).toEqual(keys);
  });

  it('refuses bad, reserved and existing names and invalid keys', () => {
    const t = fullTimeline();
    expect(refused(createEasingOps(t, { name: 'snap' }))).toBe('name-exists');
    expect(refused(createEasingOps(t, { name: 'a b' }))).toBe('bad-name');
    expect(refused(createEasingOps(t, { name: '' }))).toBe('bad-name');
    expect(refused(createEasingOps(t, { name: 'x'.repeat(65) }))).toBe('bad-name');
    for (const n of ['__proto__', 'constructor', 'prototype'])
      expect(refused(createEasingOps(t, { name: n }))).toBe('reserved-name');
    expect(
      refused(
        createEasingOps(t, {
          keys: [
            { x: 0, y: 0, interpolation: 'linear' },
            { x: 0.9, y: 1, interpolation: 'linear' },
          ],
        }),
      ),
    ).toBe('bad-keys');
    expect(
      refused(
        createEasingOps(t, {
          keys: [
            { x: 0, y: 0, interpolation: 'ease', ease: 'custom:snap' as never },
            { x: 1, y: 1, interpolation: 'linear' },
          ],
        }),
      ),
    ).toBe('bad-keys');
    const many: EasingKey[] = Array.from({ length: MAX_EASING_KEYS + 1 }, (_, i) => ({
      x: i / MAX_EASING_KEYS,
      y: i / MAX_EASING_KEYS,
      interpolation: 'linear',
    }));
    expect(refused(createEasingOps(t, { keys: many }))).toBe('too-many-keys');
  });
});

describe('key edits', () => {
  it('adds a key on the curve with a user tangent equal to the slope there', () => {
    const t = fullTimeline();
    const before = bindCustomEasing(easing(t, 'snap'));
    const r = addEasingKeyOps(t, 'snap', 0.25);
    expect(r.ok && r.index).toBe(1);
    const next = apply(t, r);
    const k = sKeys(next)[1]!;
    expect(k.x).toBe(0.25);
    expect(k.y).toBeCloseTo(before(0.25), 9);
    expect(k.tangentMode).toBe('user');
    const e = 1e-4;
    expect(k.tangent!).toBeCloseTo((before(0.25 + e) - before(0.25 - e)) / (2 * e), 3);
    expect(k.interpolation).toBe('cubic');
  });

  it('a key added in an ease segment keeps the segment ease', () => {
    const t = fullTimeline();
    const next = apply(t, addEasingKeyOps(t, 'snap', 0.75));
    expect(sKeys(next)[2]).toMatchObject({ x: 0.75, interpolation: 'ease', ease: 'quadOut' });
  });

  it('refuses keys outside (0, 1), on an existing x, over the cap, on a missing easing', () => {
    const t = fullTimeline();
    expect(refused(addEasingKeyOps(t, 'snap', 0))).toBe('x-out-of-range');
    expect(refused(addEasingKeyOps(t, 'snap', 1))).toBe('x-out-of-range');
    expect(refused(addEasingKeyOps(t, 'snap', Number.NaN))).toBe('x-out-of-range');
    expect(refused(addEasingKeyOps(t, 'snap', 0.5))).toBe('key-exists');
    expect(refused(addEasingKeyOps(t, 'nope', 0.5))).toBe('no-easing');
    let cur = t;
    for (let i = 3; i < MAX_EASING_KEYS; i++)
      cur = apply(cur, addEasingKeyOps(cur, 'snap', i / 1000));
    expect(sKeys(cur)).toHaveLength(MAX_EASING_KEYS);
    expect(refused(addEasingKeyOps(cur, 'snap', 0.999))).toBe('too-many-keys');
  });

  it('moves an inner key, clamped strictly between neighbours on the 0.001 quantum', () => {
    const t = fullTimeline();
    let next = apply(t, moveEasingKeyOps(t, 'snap', 1, 0.31234, -0.4));
    expect(sKeys(next)[1]).toMatchObject({ x: 0.312, y: -0.4 });
    next = apply(next, moveEasingKeyOps(next, 'snap', 1, 2, 1.5));
    expect(sKeys(next)[1]).toMatchObject({ x: 0.999, y: 1.5 });
    next = apply(next, moveEasingKeyOps(next, 'snap', 1, -1, 0));
    expect(sKeys(next)[1]!.x).toBe(0.001);
  });

  it('refuses moving end keys, non-finite values, a missing key or no room', () => {
    const t = fullTimeline();
    expect(refused(moveEasingKeyOps(t, 'snap', 0, 0.1, 0))).toBe('end-key');
    expect(refused(moveEasingKeyOps(t, 'snap', 2, 1, 0.5))).toBe('end-key');
    expect(refused(moveEasingKeyOps(t, 'snap', 1, 0.5, Number.POSITIVE_INFINITY))).toBe(
      'bad-value',
    );
    expect(refused(moveEasingKeyOps(t, 'snap', 7, 0.5, 0))).toBe('no-key');
    const tight = fullTimeline();
    tight.easings!['snap']!.keys[1]!.x = 0.0005;
    tight.easings!['snap']!.keys.splice(1, 0, { x: 0.0002, y: 0, interpolation: 'linear' });
    expect(checkTimelineDoc(tight)).toBeNull();
    expect(refused(moveEasingKeyOps(tight, 'snap', 1, 0.0003, 0))).toBe('no-room');
    // An end key "moved" to where it is is a no-op, not a refusal.
    const same = moveEasingKeyOps(t, 'snap', 0, 0, 0);
    expect(same.ok && same.ops).toEqual([]);
  });

  it('deletes inner keys only', () => {
    const t = fullTimeline();
    const next = apply(t, deleteEasingKeyOps(t, 'snap', 1));
    expect(sKeys(next).map((k) => k.x)).toEqual([0, 1]);
    expect(refused(deleteEasingKeyOps(t, 'snap', 0))).toBe('end-key');
    expect(refused(deleteEasingKeyOps(t, 'snap', 2))).toBe('end-key');
    expect(refused(deleteEasingKeyOps(t, 'snap', 5))).toBe('no-key');
  });

  it('sets interpolation (named easings only inside an easing)', () => {
    const t = fullTimeline();
    let next = apply(t, setEasingKeyInterpolationOps(t, 'snap', 1, 'cubic'));
    expect(sKeys(next)[1]).toEqual({ x: 0.5, y: 1.1, interpolation: 'cubic' });
    next = apply(next, setEasingKeyInterpolationOps(next, 'snap', 1, 'ease'));
    expect(sKeys(next)[1]).toMatchObject({ interpolation: 'ease', ease: 'sineInOut' });
    next = apply(next, setEasingKeyInterpolationOps(next, 'snap', 1, 'ease', 'expoIn'));
    expect(sKeys(next)[1]!.ease).toBe('expoIn');
    expect(
      refused(setEasingKeyInterpolationOps(t, 'snap', 1, 'ease', 'custom:snap' as never)),
    ).toBe('bad-ease');
    expect(refused(setEasingKeyInterpolationOps(t, 'snap', 1, 'smooth' as never))).toBe(
      'bad-interpolation',
    );
  });
});

describe('tangents (rules of tangentModeOps, x in place of ticks)', () => {
  const sKeysOf = (keys: EasingKey[]): TimelineAsset => {
    const t = fullTimeline();
    t.easings!['s'] = { keys };
    return t;
  };
  const three = (): TimelineAsset =>
    sKeysOf([
      { x: 0, y: 0, interpolation: 'cubic' },
      { x: 0.5, y: 0.8, interpolation: 'cubic' },
      { x: 1, y: 1, interpolation: 'cubic' },
    ]);

  it('auto -> user keeps the resolved slope; end keys resolve to 0', () => {
    const t = three();
    const shapeBefore = bindCustomEasing(easing(t, 's'));
    const next = apply(t, easingTangentModeOps(t, 's', [0, 1, 2], 'user'));
    const ks = easing(next, 's').keys;
    expect(ks[0]).toMatchObject({ tangentMode: 'user', tangent: 0 });
    expect(ks[2]).toMatchObject({ tangentMode: 'user', tangent: 0 });
    const after = bindCustomEasing(easing(next, 's'));
    for (const s of [0.1, 0.3, 0.6, 0.9]) expect(after(s)).toBeCloseTo(shapeBefore(s), 12);
  });

  it('user -> break copies, break -> user keeps the cubic side, auto removes numbers, flat = 0', () => {
    let t = three();
    t = apply(t, setEasingTangentOps(t, 's', 1, 'both', 2));
    expect(easing(t, 's').keys[1]).toMatchObject({ tangentMode: 'user', tangent: 2 });
    t = apply(t, easingTangentModeOps(t, 's', [1], 'break'));
    expect(easing(t, 's').keys[1]).toMatchObject({
      tangentMode: 'break',
      inTangent: 2,
      outTangent: 2,
    });
    expect(easing(t, 's').keys[1]).not.toHaveProperty('tangent');
    t = apply(t, setEasingTangentOps(t, 's', 1, 'out', -1));
    expect(easing(t, 's').keys[1]).toMatchObject({ inTangent: 2, outTangent: -1 });
    t = apply(t, easingTangentModeOps(t, 's', [1], 'user'));
    expect(easing(t, 's').keys[1]).toEqual({
      x: 0.5,
      y: 0.8,
      interpolation: 'cubic',
      tangentMode: 'user',
      tangent: 0.5,
    });
    t = apply(t, easingTangentModeOps(t, 's', [1], 'flat'));
    expect(easing(t, 's').keys[1]!.tangent).toBe(0);
    t = apply(t, easingTangentModeOps(t, 's', [1], 'auto'));
    expect(easing(t, 's').keys[1]).toEqual({ x: 0.5, y: 0.8, interpolation: 'cubic' });
    const none = easingTangentModeOps(t, 's', [1], 'auto');
    expect(none.ok && none.ops).toEqual([]);
  });

  it('a one-side handle drag on an auto / user key breaks it, keeping the other side', () => {
    const t = three();
    const next = apply(t, setEasingTangentOps(t, 's', 1, 'in', 3));
    const k = easing(next, 's').keys[1]!;
    expect(k.tangentMode).toBe('break');
    expect(k.inTangent).toBe(3);
    const auto = bindCustomEasing(easing(t, 's'));
    const e = 1e-6;
    expect(k.outTangent!).toBeCloseTo((auto(0.5 + e) - auto(0.5 - e)) / (2 * e), 4);
  });

  it('refuses non-finite slopes, missing keys and sides', () => {
    const t = three();
    expect(refused(setEasingTangentOps(t, 's', 1, 'both', Number.NaN))).toBe('bad-value');
    expect(refused(setEasingTangentOps(t, 's', 9, 'both', 1))).toBe('no-key');
    expect(refused(easingTangentModeOps(t, 's', [9], 'user'))).toBe('no-key');
    expect(refused(easingTangentModeOps(t, 'nope', [0], 'user'))).toBe('no-easing');
  });
});

describe('rename / delete with references', () => {
  it('lists the references of an easing', () => {
    const refs = easingReferences(withRefs(), 'snap');
    expect(refs).toEqual([
      ['tracks', 'cam-move', 'clips', 'c1', 'easeOut', 'ease'],
      ['tracks', 'cam-move', 'clips', 'c1', 'curves', 0, 'keys', 0, 'ease'],
    ]);
  });

  it('rename rewrites every reference, keeps the easing order', () => {
    const t = withRefs();
    t.easings!['other'] = { keys: [...sKeys(t)] };
    const next = apply(t, renameEasingOps(t, 'snap', 'pop'));
    expect(Object.keys(next.easings!)).toEqual(['pop', 'other']);
    expect(easingReferences(next, 'snap')).toEqual([]);
    expect(easingReferences(next, 'pop')).toHaveLength(2);
    const same = renameEasingOps(t, 'snap', 'snap');
    expect(same.ok && same.ops).toEqual([]);
  });

  it('rename refuses bad, reserved and existing names, and a missing easing', () => {
    const t = withRefs();
    t.easings!['other'] = { keys: [...sKeys(t)] };
    expect(refused(renameEasingOps(t, 'snap', 'other'))).toBe('name-exists');
    expect(refused(renameEasingOps(t, 'snap', 'bad name'))).toBe('bad-name');
    const r = renameEasingOps(t, 'snap', '__proto__');
    expect(refused(r)).toBe('reserved-name');
    expect(!r.ok && r.message).toContain('constructor');
    expect(refused(renameEasingOps(t, 'nope', 'x'))).toBe('no-easing');
  });

  it('delete replaces references with the chosen easing in the same ops (default sineInOut)', () => {
    const t = withRefs();
    const next = apply(t, deleteEasingOps(t, 'snap'));
    expect(next.easings).toBeUndefined();
    const clip = (next.tracks[0] as Extract<TimelineAsset['tracks'][number], { kind: 'property' }>)
      .clips[0]!;
    expect(clip.easeOut!.ease).toBe('sineInOut');
    expect(clip.curves[0]!.keys[0]!.ease).toBe('sineInOut');

    const t2 = withRefs();
    t2.easings!['other'] = { keys: [...sKeys(t2)] };
    const next2 = apply(t2, deleteEasingOps(t2, 'snap', 'custom:other'));
    expect(Object.keys(next2.easings!)).toEqual(['other']);
    expect(easingReferences(next2, 'other')).toHaveLength(2);
  });

  it('delete refuses a missing easing and replacements that do not resolve', () => {
    const t = withRefs();
    expect(refused(deleteEasingOps(t, 'nope'))).toBe('no-easing');
    expect(refused(deleteEasingOps(t, 'snap', 'custom:snap'))).toBe('bad-replacement');
    expect(refused(deleteEasingOps(t, 'snap', 'custom:none'))).toBe('bad-replacement');
    expect(refused(deleteEasingOps(t, 'snap', 'wobble' as never))).toBe('bad-replacement');
  });
});
