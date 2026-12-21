import { checkTimelineDoc } from '@render-riff/timeline';
import { describe, expect, it } from 'vitest';
import { applyValid, gestureAsset, retimedAsset, ticksOf, TPF } from './gesture-fixtures';
import { addKeyOps, deleteSelectionOps, keyMoveOps } from './gesture-keys';
import { keyRefFromRowKey, resolveKeyRefs, type KeyRef } from './gesture-refs';
import { ent, sceneOf } from './view-model-fixtures';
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

  it('UX6: outside every clip the nearest clip grows to hold the key (one ops list)', () => {
    const a = gestureAsset();
    const r = addKeyOps(a, TPF, { trackId: 'mv', curve, playheadTick: 14_800, value: 1 });
    if (!r.ok) throw new Error(r.message);
    expect(r.key).toMatchObject({ trackId: 'mv', clipId: 'c1', tick: 10_800 });
    const b = applyValid(a, r.ops);
    const t = b.tracks.find((x) => x.id === 'mv') as { clips: { duration: number }[] };
    expect(t.clips[0]!.duration).toBe(11_200);
  });

  it('refuses positions and values it cannot key', () => {
    const a = gestureAsset();
    const at = (trackId: string, playheadTick: number, value: number | string = 1) =>
      addKeyOps(a, TPF, { trackId, curve, playheadTick, value });
    expect(at('mv', 240_000)).toMatchObject({ ok: false, reason: 'no-clip' });
    expect(at('act', 100)).toMatchObject({ ok: false, reason: 'not-keyable' });
    expect(at('nope', 100)).toMatchObject({ ok: false, reason: 'no-track' });
    expect(at('mv', 4400, 'x')).toMatchObject({ ok: false, reason: 'value-type' });
  });
});

describe('deleteSelectionOps', () => {
  it('removes keys, and keeps the curve as an empty channel when all its keys go (UX4)', () => {
    const a = gestureAsset();
    const ops = deleteSelectionOps(a, {
      keys: [kx(400), kx(0), { trackId: 'mv', clipId: 'c1', curve: 'transform.t:1', tick: 400 }],
    });
    const b = applyValid(a, ops);
    expect(ticksOf(b, 'mv', 'c1')).toEqual([800, 8000]);
    const c1 = (b.tracks[0] as { clips: { curves: { keys: unknown[] }[] }[] }).clips[0]!;
    expect(c1.curves).toHaveLength(3);
    expect(c1.curves.filter((c) => c.keys.length === 0)).toHaveLength(1);
  });

  it('deleting the only key of y keeps the y row; K keys the empty curve (UX4)', () => {
    const a = gestureAsset();
    const y = { trackId: 'mv', clipId: 'c1', curve: 'transform.t:1', tick: 400 };
    const b = applyValid(a, deleteSelectionOps(a, { keys: [y] }));
    type C = { clips: { curves: { keys: unknown[] }[] }[] };
    const c = (b.tracks[0] as C).clips[0]!;
    expect(c.curves).toHaveLength(3);
    expect(c.curves[1]!.keys).toEqual([]);
    const ids: string[] = [];
    const walk = (r: { id: string; children: unknown[] }): void => {
      ids.push(r.id);
      (r.children as (typeof r)[]).forEach(walk);
    };
    buildRows({
      asset: b,
      scene: sceneOf(ent('e1', 'Cam', ['light'])),
      declaredParams: new Set(),
    }).forEach(walk);
    expect(ids).toContain('binding:Cam/prop:transform.t/ch:1');
    const k = addKeyOps(b, TPF, {
      trackId: 'mv',
      curve: { property: 'transform.t', channel: 1 },
      playheadTick: 4400,
      value: 2,
    });
    expect(k.ok).toBe(true);
    if (!k.ok) return;
    const d = (applyValid(b, k.ops).tracks[0] as C).clips[0]!;
    expect(d.curves).toHaveLength(3);
    expect(d.curves[1]!.keys).toHaveLength(1);
  });

  it('RA1 (0036 amendment, review C3): the last clip of a property track takes the track with it', () => {
    const a = gestureAsset();
    const ops = deleteSelectionOps(a, {
      keys: [kx(400)],
      clips: [
        { trackId: 'mv', clipId: 'c1' },
        { trackId: 'mv', clipId: 'c2' },
      ],
    });
    const b = applyValid(a, ops);
    // a clipless property track would read as a `+ Track` placeholder (an empty row kept forever)
    expect(b.tracks.map((t) => t.id)).toEqual(['act', 'p1']);
  });

  it('RA1 (review C3): on a `+ Track` row the placeholder stays and keeps the row', () => {
    const a = gestureAsset();
    a.tracks = a.tracks.filter((t) => t.id !== 'act');
    a.tracks.unshift({ id: 'Cam', kind: 'property', binding: 'Cam', clips: [] });
    const b = applyValid(
      a,
      deleteSelectionOps(a, {
        keys: [],
        clips: [
          { trackId: 'mv', clipId: 'c1' },
          { trackId: 'mv', clipId: 'c2' },
        ],
      }),
    );
    expect(b.tracks.map((t) => t.id)).toEqual(['Cam', 'p1']);
    const rows = buildRows({ asset: b, scene: sceneOf(ent('e1', 'Cam')), declaredParams: null });
    expect(rows.map((r) => r.id)).toContain('binding:Cam');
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

describe('LS2c: addKeyOps in a clip with loop / speed', () => {
  it('writes at u = round(r·speed), wrapped into the loop', () => {
    const a = retimedAsset({ loop: { ticks: 600 } });
    const r = addKeyOps(a, TPF, {
      trackId: 'mv',
      curve: { property: 'transform.t', channel: 0 },
      playheadTick: 4800,
      value: 9,
    });
    if (!r.ok) throw new Error(r.message);
    expect(r.key.tick).toBe(200);
    expect(ticksOf(applyValid(a, r.ops), 'mv', 'c1')).toEqual([0, 200, 400, 800, 8000]);
    const s = retimedAsset({ speed: 1.5 });
    const k = addKeyOps(s, TPF, {
      trackId: 'mv',
      curve: { property: 'transform.t', channel: 0 },
      playheadTick: 4400,
      value: 9,
    });
    expect(k.ok && k.key.tick).toBe(600);
  });
});
