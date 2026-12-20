import { describe, expect, it } from 'vitest';
import type { TimelineAsset } from '@render-riff/timeline';
import type { ShownCurve } from './curve-view';
import { applyValid, gestureAsset, TPF } from './gesture-fixtures';
import {
  keyPointFromClipHit,
  keyPointFromCurvesHit,
  keyPointFromDopeHit,
  keyPointMenuItems,
  keyPointOps,
} from './key-point';
import { hitTest } from './view-model-hit';
import { buildRows, flattenRows } from './view-model';

// UX3: "Add key here" (Dope right-click on a channel tint, Curves right-click / double-click)
const a0 = (): TimelineAsset => gestureAsset();
const flat = (a: TimelineAsset) =>
  flattenRows(buildRows({ asset: a, scene: null, declaredParams: null }), new Set());
const viewport = { originTick: 0, pxPerTick: 0.025 };
const RH = 20;

const keysOf = (a: TimelineAsset, curve: string) => {
  const t = a.tracks.find((x) => x.id === 'mv')!;
  const c = (
    t as unknown as { clips: { curves: { channel?: number; keys: { tick: number }[] }[] }[] }
  ).clips[0]!;
  return c.curves.find((k) => (k as { channel?: number }).channel === Number(curve.split(':')[1]))!
    .keys;
};

describe('keyPointFromDopeHit', () => {
  it('the tint of a channel row gives its curve at the pointer tick; a clip row gives none', () => {
    const a = a0();
    const rows = flat(a);
    const ch = rows.findIndex((r) => r.row.kind === 'channel');
    const prop = rows.findIndex((r) => r.row.kind === 'property');
    expect(ch).toBeGreaterThanOrEqual(0);
    const hit = hitTest({ rows, viewport, rowHeight: RH, x: 150, y: ch * RH + 10 });
    const p = keyPointFromDopeHit(a, hit);
    expect(p).toMatchObject({ kind: 'row' });
    if (p?.kind === 'row') {
      expect(p.targets.length).toBe(1);
      expect(p.tick).toBeCloseTo(6000);
    }
    const onBar = hitTest({ rows, viewport, rowHeight: RH, x: 150, y: prop * RH + 10 });
    expect(keyPointFromDopeHit(a, onBar)).toBeNull();
  });
});

describe('keyPointFromClipHit (UX5)', () => {
  it('a compound property bar gives every channel at the pointer tick; other rows give none', () => {
    const a = a0();
    const rows = flat(a);
    const prop = rows.findIndex((r) => r.row.kind === 'property');
    const hit = hitTest({ rows, viewport, rowHeight: RH, x: 150, y: prop * RH + 10 });
    expect(hit.kind).toBe('clip-body');
    const p = keyPointFromClipHit(a, hit, 6000);
    expect(p).toMatchObject({ kind: 'row', tick: 6000 });
    if (p?.kind === 'row') expect(p.targets.length).toBeGreaterThan(1);
    const r = keyPointOps(a, TPF, p!);
    expect(r.ok && r.keys.length).toBeGreaterThan(1);
    const ch = rows.findIndex((r2) => r2.row.kind === 'channel');
    const lane = hitTest({ rows, viewport, rowHeight: RH, x: 150, y: ch * RH + 10 });
    expect(keyPointFromClipHit(a, lane, 6000)).toBeNull();
  });
});

describe('keyPointFromCurvesHit', () => {
  const shown = (id: string): ShownCurve =>
    ({ trackId: 'mv', curve: id, id: `mv/${id}`, channel: 0, hue: 0 }) as unknown as ShownCurve;
  it('on a curve line: that curve; on empty: the only visible curve, else the only selected one', () => {
    const c = shown('transform.t:0');
    const line = {
      kind: 'curve',
      curve: c,
      clip: { trackId: 'mv', clipId: 'c1' },
      tick: 700,
      value: 1,
    } as const;
    expect(keyPointFromCurvesHit(line, [c], [], 0)).toEqual({
      kind: 'curve',
      curve: { trackId: 'mv', curve: 'transform.t:0' },
      tick: 700,
    });
    expect(keyPointFromCurvesHit({ kind: 'empty' }, [c], [], 900)).toMatchObject({ tick: 900 });
    const d = shown('transform.t:1');
    expect(keyPointFromCurvesHit({ kind: 'empty' }, [c, d], [], 900)).toBeNull();
    const sel = { trackId: 'mv', clipId: 'c1', curve: 'transform.t:1', tick: 0 };
    expect(keyPointFromCurvesHit({ kind: 'empty' }, [c, d], [sel], 900)).toMatchObject({
      curve: { curve: 'transform.t:1' },
    });
    // UX5: several curves, no selection: the nearest curve (given by the caller) at the pointer tick
    expect(keyPointFromCurvesHit({ kind: 'empty' }, [c, d], [], 900, d)).toEqual({
      kind: 'curve',
      curve: { trackId: 'mv', curve: 'transform.t:1' },
      tick: 900,
    });
    // a selection on one curve still wins over the nearest one
    expect(keyPointFromCurvesHit({ kind: 'empty' }, [c, d], [sel], 900, c)).toMatchObject({
      curve: { curve: 'transform.t:1' },
    });
  });
});

describe('keyPointOps', () => {
  it('a curve point adds one shape-kept key at the display frame, holding the curve value', () => {
    const a = a0();
    const r = keyPointOps(a, TPF, {
      kind: 'curve',
      curve: { trackId: 'mv', curve: 'transform.t:0' },
      tick: 4000 + 1230,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const b = applyValid(a, r.ops);
    expect(keysOf(b, 'transform.t:0').some((k) => k.tick === 1200)).toBe(true);
    expect(r.keys).toHaveLength(1);
  });
  it('a row point keys every channel of the row; a point past the end keys the last frame', () => {
    const a = a0();
    const rows = flat(a);
    const ch = rows.find((r) => r.row.kind === 'channel')!;
    const hit = hitTest({ rows, viewport, rowHeight: RH, x: 150, y: ch.index * RH + 10 });
    const p = keyPointFromDopeHit(a, hit)!;
    const r = keyPointOps(a, TPF, p);
    expect(r.ok).toBe(true);
    // UX6: the last frame is after c2: c2 grows to the timeline end
    const out = keyPointOps(a, TPF, { ...p, tick: 15_000_000 });
    expect(out.ok && out.keys.every((k) => k.clipId === 'c2')).toBe(true);
  });
});

describe('keyPointOps outside every clip (UX6 H10, 0035 amendment)', () => {
  const clipOf = (a: TimelineAsset, id: string) =>
    (
      a.tracks.find((x) => x.id === 'mv') as unknown as {
        clips: {
          id: string;
          start: number;
          duration: number;
          curves: { keys: { tick: number }[] }[];
        }[];
      }
    ).clips.find((c) => c.id === id)!;

  it('a row point in a gap extends the nearest clip and keys inside it (one ops list)', () => {
    const a = a0();
    const rows = flat(a);
    const ch = rows.find((r) => r.row.kind === 'channel')!;
    const hit = hitTest({ rows, viewport, rowHeight: RH, x: 150, y: ch.index * RH + 10 });
    const p = keyPointFromDopeHit(a, hit)!;
    // c1 [4000, 12000), c2 [20000, 24000): 14000 is nearer c1's end
    const r = keyPointOps(a, TPF, { ...p, tick: 14_000 });
    if (!r.ok) throw new Error(r.message);
    const b = applyValid(a, r.ops);
    const c1 = clipOf(b, 'c1');
    expect(c1).toMatchObject({ start: 4000, duration: 10_400 });
    for (const k of r.keys) {
      expect(k.clipId).toBe('c1');
      expect(k.tick).toBe(10_000);
      expect(k.tick).toBeLessThan(c1.duration);
    }
  });

  it('a row point nearer the next clip extends its start; old keys keep their absolute times', () => {
    const a = a0();
    const rows = flat(a);
    const ch = rows.find((r) => r.row.kind === 'channel')!;
    const hit = hitTest({ rows, viewport, rowHeight: RH, x: 150, y: ch.index * RH + 10 });
    const p = keyPointFromDopeHit(a, hit)!;
    const r = keyPointOps(a, TPF, { ...p, tick: 18_800 });
    if (!r.ok) throw new Error(r.message);
    const b = applyValid(a, r.ops);
    const c2 = clipOf(b, 'c2');
    expect(c2).toMatchObject({ start: 18_800, duration: 5200 });
    expect(r.keys.every((k) => k.clipId === 'c2' && k.tick === 0)).toBe(true);
    // c2's old key at relative 0 (absolute 20000) is now at relative 1200
    expect(c2.curves[0]!.keys.map((k) => k.tick)).toEqual([0, 1200]);
  });

  it('a curve point in a gap (Curves double-click / Add key here) extends the clip too', () => {
    const a = a0();
    const r = keyPointOps(a, TPF, {
      kind: 'curve',
      curve: { trackId: 'mv', curve: 'transform.t:0' },
      tick: 14_000,
    });
    if (!r.ok) throw new Error(r.message);
    const b = applyValid(a, r.ops);
    expect(clipOf(b, 'c1')).toMatchObject({ duration: 10_400 });
    expect(r.keys).toEqual([{ trackId: 'mv', clipId: 'c1', curve: 'transform.t:0', tick: 10_000 }]);
    // the held value of the curve's last key
    const k = clipOf(b, 'c1').curves[0]!.keys.find((x) => x.tick === 10_000) as unknown as {
      value: number;
    };
    expect(k.value).toBe(3);
  });
});

describe('keyPointMenuItems', () => {
  it('has Add key here and no Paste (no key clipboard)', () => {
    expect(keyPointMenuItems().map((i) => i.label)).toEqual(['Add key here']);
  });
});
