import { describe, expect, it } from 'vitest';
import { ent, sampleAsset, sceneOf } from './view-model-fixtures';
import { createVisibleMemo, keyIndexRange, visibleClips } from './view-model-keys';
import { buildRows, type Row } from './view-model-rows';

const rows = buildRows({
  asset: sampleAsset(),
  scene: sceneOf(ent('e1', 'Cam', ['light'])),
  declaredParams: null,
});
const cam = rows[0]!;
const x = cam.children[0]!.children[0]!; // ticks 4000 8000 12000 20000

describe('keyIndexRange', () => {
  it('is inclusive at both ends and handles empty / outside ranges', () => {
    expect(keyIndexRange(x.keys, 8000, 12000)).toEqual({ lo: 1, hi: 3 });
    expect(keyIndexRange(x.keys, 8001, 11999)).toEqual({ lo: 2, hi: 2 });
    expect(keyIndexRange(x.keys, -100, 100)).toEqual({ lo: 0, hi: 0 });
    expect(keyIndexRange(x.keys, 0, 1e9)).toEqual({ lo: 0, hi: 4 });
    expect(keyIndexRange([], 0, 10)).toEqual({ lo: 0, hi: 0 });
  });
});

describe('createVisibleMemo', () => {
  it('returns the visible keys and reuses results for an unchanged range', () => {
    const m = createVisibleMemo();
    const a = m.keys(x, 5000, 13000);
    expect(a.map((k) => k.tick)).toEqual([8000, 12000]);
    expect(m.keys(x, 5000, 13000)).toBe(a);
    expect(m.keys(x, 5000, 14000)).not.toBe(a);
  });
  it('returns the row own array when everything is visible', () => {
    const m = createVisibleMemo();
    expect(m.keys(x, -1, 1e9)).toBe(x.keys);
  });
  it('is cached per row', () => {
    const m = createVisibleMemo();
    const other = cam.children[0]!.children[1] as Row;
    expect(m.keys(x, 0, 1e9)).not.toBe(m.keys(other, 0, 1e9));
    expect(m.keys(x, 0, 1e9)).toBe(x.keys);
  });
  it('keys and clips asked with different ranges both hit on the next identical call (RB2 L3)', () => {
    const m = createVisibleMemo();
    const clips = m.clips(x, 0, 6000);
    const keys = m.keys(x, -10, 6010);
    expect(m.clips(x, 0, 6000)).toBe(clips);
    expect(m.keys(x, -10, 6010)).toBe(keys);
  });
  it('clips overlapping the range', () => {
    expect(visibleClips(x.clips, 12500, 19000).map((c) => c.id)).toEqual([]);
    expect(visibleClips(x.clips, 11000, 21000).map((c) => c.id)).toEqual(['c1', 'c2']);
    const m = createVisibleMemo();
    expect(m.clips(x, 0, 6000).map((c) => c.id)).toEqual(['c1']);
  });
});
