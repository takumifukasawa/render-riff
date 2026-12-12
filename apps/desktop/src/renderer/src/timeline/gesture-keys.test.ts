import { checkTimelineDoc } from '@render-riff/timeline';
import { describe, expect, it } from 'vitest';
import { applyValid, gestureAsset, ticksOf, TPF } from './gesture-fixtures';
import { addKeyOps, deleteSelectionOps, keyMoveOps } from './gesture-keys';
import { keyRefFromRowKey, resolveKeyRefs, type KeyRef } from './gesture-refs';
import { buildRows } from './view-model-rows';

const X = 'transform.t:0';
const kx = (tick: number): KeyRef => ({ trackId: 'mv', clipId: 'c1', curve: X, tick });

describe('fixture', () => {
  it('is a valid timeline', () => {
    expect(checkTimelineDoc(gestureAsset())).toBeNull();
  });
});

describe('keyMoveOps', () => {
  it('snaps the anchor to a display frame and moves the selection by the same delta', () => {
    const a = gestureAsset();
    const r = keyMoveOps(a, TPF, [kx(400)], kx(400), 1300); // 4400 + 1300 -> 5600 (frame 14)
    expect(r.valid).toBe(true);
    if (!r.valid) return;
    expect(r.delta).toBe(1200);
    expect(ticksOf(applyValid(a, r.ops), 'mv', 'c1')).toEqual([0, 800, 1600, 8000]);
    expect(r.selection).toEqual([kx(1600)]);
  });

  it('keeps the order with set ops when no neighbour is crossed', () => {
    const a = gestureAsset();
    const r = keyMoveOps(a, TPF, [kx(800)], kx(800), 400);
    expect(r.valid && r.ops.every((o) => o.op === 'set')).toBe(true);
  });

  it('re-sorts keys crossing neighbours in one consistent result', () => {
    const a = gestureAsset();
    const r = keyMoveOps(a, TPF, [kx(0), kx(400)], kx(0), 2000);
    expect(r.valid).toBe(true);
    if (!r.valid) return;
    const b = applyValid(a, r.ops);
    expect(ticksOf(b, 'mv', 'c1')).toEqual([800, 2000, 2400, 8000]);
    // values travel with their keys
    const keys = (
      b.tracks[0] as { clips: { curves: { keys: { tick: number; value: unknown }[] }[] }[] }
    ).clips[0]!.curves[0]!.keys;
    expect(keys.map((k) => k.value)).toEqual([2, 0, 1, 3]);
    expect(resolveKeyRefs(b, r.selection)).toEqual([kx(2000), kx(2400)]);
  });

  it('is invalid when a key lands on an unselected key (the caller keeps the last valid state)', () => {
    const a = gestureAsset();
    expect(keyMoveOps(a, TPF, [kx(400)], kx(400), 400).valid).toBe(false);
    // jumping over the occupied frame is fine
    expect(keyMoveOps(a, TPF, [kx(400)], kx(400), 800).valid).toBe(true);
  });

  it('clamps the selection inside its clip', () => {
    const a = gestureAsset();
    // clamped to the clip end (8000), which is occupied: invalid, the last valid state stays
    expect(keyMoveOps(a, TPF, [kx(800)], kx(800), 100_000)).toEqual({ valid: false, delta: 7200 });
    const r = keyMoveOps(a, TPF, [kx(0)], kx(0), -100_000);
    expect(r.valid && r.delta).toBe(0);
    const r2 = keyMoveOps(a, TPF, [kx(800), kx(8000)], kx(800), 100_000);
    expect(r2.valid && r2.delta).toBe(0);
    const r3 = keyMoveOps(a, TPF, [kx(400)], kx(400), -100_000);
    expect(r3.valid).toBe(false); // clamped to 0, occupied
  });

  it('moves keys of several curves, clips and tracks together', () => {
    const a = gestureAsset();
    const sel: KeyRef[] = [
      kx(800),
      { trackId: 'mv', clipId: 'c1', curve: 'transform.t:1', tick: 400 },
      { trackId: 'p1', clipId: 'pc', curve: ':', tick: 0 },
    ];
    const r = keyMoveOps(a, TPF, sel, kx(800), 800);
    expect(r.valid).toBe(true);
    if (!r.valid) return;
    const b = applyValid(a, r.ops);
    expect(ticksOf(b, 'mv', 'c1', 1)).toEqual([1200]);
    expect(ticksOf(b, 'p1', 'pc')).toEqual([800, 8000]);
    expect(resolveKeyRefs(b, r.selection)).toHaveLength(3);
  });

  it('never produces an invalid document over a sweep of pointer positions', () => {
    const a = gestureAsset();
    const sel = [kx(0), kx(400), kx(8000)];
    for (let d = -20_000; d <= 20_000; d += 137) {
      const r = keyMoveOps(a, TPF, sel, kx(400), d);
      if (r.valid) applyValid(a, r.ops);
    }
  });
});

describe('selection identity', () => {
  it('maps view-model keys to refs and survives a clip move', () => {
    const a = gestureAsset();
    const rows = buildRows({ asset: a, scene: null, declaredParams: null });
    const rk = rows.flatMap((r) => r.keys).find((k) => k.trackId === 'mv' && k.tick === 4400)!;
    const ref = keyRefFromRowKey(a, rk)!;
    expect(ref).toEqual(kx(400));
    const moved = applyValid(a, [
      { op: 'set', path: ['tracks', 'mv', 'clips', 'c1', 'start'], value: 2000 },
    ]);
    expect(resolveKeyRefs(moved, [ref])).toEqual([ref]);
  });
});

describe('addKeyOps', () => {
  const curve = { property: 'transform.t', channel: 0 } as const;

  it('inserts a key at the snapped playhead, copying the left interpolation', () => {
    const a = gestureAsset();
    const r = addKeyOps(a, TPF, { trackId: 'mv', curve, playheadTick: 4000 + 1190, value: 9 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.key).toEqual(kx(1200));
    const b = applyValid(a, r.ops);
    expect(ticksOf(b, 'mv', 'c1')).toEqual([0, 400, 800, 1200, 8000]);
  });

  it('sets the value of a key already at the playhead', () => {
    const a = gestureAsset();
    const r = addKeyOps(a, TPF, { trackId: 'mv', curve, playheadTick: 4400, value: 7 });
    expect(r.ok && r.ops).toEqual([
      {
        op: 'set',
        path: ['tracks', 'mv', 'clips', 'c1', 'curves', 0, 'keys', 1, 'value'],
        value: 7,
      },
    ]);
  });

  it('creates the curve when the clip has none', () => {
    const a = gestureAsset();
    const r = addKeyOps(a, TPF, {
      trackId: 'mv',
      curve: { property: 'transform.s', channel: 2 },
      playheadTick: 21_000,
      value: 2,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.key).toEqual({ trackId: 'mv', clipId: 'c2', curve: 'transform.s:2', tick: 1200 });
    applyValid(a, r.ops);
  });

  it('refuses positions and values it cannot key', () => {
    const a = gestureAsset();
    const at = (trackId: string, playheadTick: number, value: number | string = 1) =>
      addKeyOps(a, TPF, { trackId, curve, playheadTick, value });
    expect(at('mv', 15_000)).toMatchObject({ ok: false, reason: 'no-clip' });
    expect(at('act', 100)).toMatchObject({ ok: false, reason: 'not-keyable' });
    expect(at('nope', 100)).toMatchObject({ ok: false, reason: 'no-track' });
    expect(at('mv', 4400, 'x')).toMatchObject({ ok: false, reason: 'value-type' });
  });
});

describe('deleteSelectionOps', () => {
  it('removes keys, and the curve when all its keys go', () => {
    const a = gestureAsset();
    const ops = deleteSelectionOps(a, {
      keys: [kx(400), kx(0), { trackId: 'mv', clipId: 'c1', curve: 'transform.t:1', tick: 400 }],
    });
    const b = applyValid(a, ops);
    expect(ticksOf(b, 'mv', 'c1')).toEqual([800, 8000]);
    const c1 = (b.tracks[0] as { clips: { curves: unknown[] }[] }).clips[0]!;
    expect(c1.curves).toHaveLength(2);
  });

  it('removes clips (with their keys) and ignores stale refs', () => {
    const a = gestureAsset();
    const ops = deleteSelectionOps(a, {
      keys: [kx(400), kx(123)],
      clips: [
        { trackId: 'mv', clipId: 'c1' },
        { trackId: 'act', clipId: 'a1' },
      ],
    });
    const b = applyValid(a, ops);
    expect((b.tracks[0] as { clips: unknown[] }).clips).toHaveLength(1);
    expect((b.tracks[1] as { clips: unknown[] }).clips).toHaveLength(0);
  });
});
