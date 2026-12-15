// CA7 (decision 0037 §5.7): markers are selected, dragged and deleted as keys.
import { describe, expect, it } from 'vitest';
import { createTimelineAsset, type EventTrack, type TimelineAsset } from '@render-riff/timeline';
import { applyValid, gestureAsset } from './gesture-fixtures';
import { beginGesture, endGesture, moveGesture } from './gesture';
import { deleteSelectionOps, keyMoveOps } from './gesture-keys';
import {
  keysInRect,
  planPress,
  pruneSelection,
  rowKeyDrawId,
  selectedKeyDrawIds,
  NO_MODS,
} from './edit-selection';
import { markerRef } from './marker-edit';
import { buildRows, flattenRows, type FlatRow } from './view-model';

const TPF = 400;

function withMarkers(): TimelineAsset {
  const a = gestureAsset();
  a.tracks.push({
    id: 'ev',
    kind: 'event',
    binding: 'Cam',
    markers: [
      { id: 'm1', tick: 4000, event: 'hit' },
      { id: 'm2', tick: 8000, event: 'drop' },
    ],
  });
  return a;
}

function rowsOf(a: TimelineAsset): FlatRow[] {
  return flattenRows(buildRows({ asset: a, scene: null, declaredParams: null }), new Set());
}

const evRow = (rows: FlatRow[]) => rows.find((r) => r.row.kind === 'event')!;
const markerTicks = (a: TimelineAsset) =>
  (a.tracks.find((t) => t.id === 'ev') as EventTrack).markers.map((m) => m.tick);
const m1 = markerRef('ev', { id: 'm1', tick: 4000 });
const m2 = markerRef('ev', { id: 'm2', tick: 8000 });
const kx = { trackId: 'mv', clipId: 'c1', curve: 'transform.t:0', tick: 400 };

describe('pressing a marker', () => {
  it('selects it and starts a marker move', () => {
    const a = withMarkers();
    const fr = evRow(rowsOf(a));
    const plan = planPress(
      a,
      { kind: 'key', row: fr, key: fr.row.keys[0]! },
      {
        keys: [],
        clips: [],
      },
      NO_MODS,
    );
    expect(plan.kind).toBe('drag');
    if (plan.kind !== 'drag') return;
    expect(plan.selection.keys).toEqual([m1]);
    expect(plan.spec).toEqual({ kind: 'key-move', anchor: m1 });
    expect(plan.label).toBe('Move markers');
  });

  it('draws the selected one by its id (a same-tick neighbour is not marked)', () => {
    const a = withMarkers();
    (a.tracks[3] as EventTrack).markers.push({ id: 'm3', tick: 8000, event: 'x' });
    const fr = evRow(rowsOf(a));
    const ids = selectedKeyDrawIds(a, { keys: [m2], clips: [] });
    expect(fr.row.keys.filter((k) => ids.has(rowKeyDrawId(k))).map((k) => k.markerId)).toEqual([
      'm2',
    ]);
  });

  it('a marquee takes markers with keys', () => {
    const a = withMarkers();
    const rows = rowsOf(a);
    const vp = { originTick: 0, pxPerTick: 0.01 };
    const refs = keysInRect(a, rows, vp, 24, { x0: 0, y0: 0, x1: 100, y1: 24 * rows.length });
    expect(refs).toContainEqual(m1);
    expect(refs).toContainEqual(m2);
  });
});

describe('dragging markers', () => {
  it('moves the selected markers through the key gesture, snapped, one result', () => {
    const a = withMarkers();
    const g = beginGesture(a, { kind: 'key-move', anchor: m1 }, 4000, [m1, m2])!;
    expect(g).not.toBeNull();
    const s = moveGesture(g, 4000 + 1290)!;
    const b = applyValid(a, s.ops);
    expect(markerTicks(b)).toEqual([5200, 9200]);
    expect(endGesture(g).selection).toEqual([
      markerRef('ev', { id: 'm1', tick: 5200 }),
      markerRef('ev', { id: 'm2', tick: 9200 }),
    ]);
  });

  it('keys in the selection stay when a marker is the anchor; markers follow a key anchor', () => {
    const a = withMarkers();
    const r = keyMoveOps(a, TPF, [m1, kx], m1, 400);
    expect(r.valid && r.selection).toEqual([markerRef('ev', { id: 'm1', tick: 4400 }), kx]);
    const k = keyMoveOps(a, TPF, [kx, m2], kx, 800);
    expect(k.valid).toBe(true);
    if (!k.valid) return;
    expect(markerTicks(applyValid(a, k.ops))).toEqual([4000, 8800]);
    expect(k.selection).toContainEqual(markerRef('ev', { id: 'm2', tick: 8800 }));
  });

  it('a key move that would put a marker below 0 is invalid', () => {
    const a = withMarkers();
    (a.tracks[3] as EventTrack).markers[0]!.tick = 0;
    const r = keyMoveOps(a, TPF, [kx, markerRef('ev', { id: 'm1', tick: 0 })], kx, -400);
    expect(r.valid).toBe(false);
  });
});

describe('Delete and the selection after an edit', () => {
  it('Delete removes selected markers with keys', () => {
    const a = withMarkers();
    const b = applyValid(a, deleteSelectionOps(a, { keys: [m1, kx] }));
    expect(markerTicks(b)).toEqual([8000]);
  });

  it('a selected marker stays selected while it exists, at its tick now', () => {
    const a = withMarkers();
    const moved = structuredClone(a);
    (moved.tracks[3] as EventTrack).markers[0]!.tick = 4400;
    const sel = { keys: [m1, m2], clips: [] };
    expect(pruneSelection(moved, sel).keys).toEqual([
      markerRef('ev', { id: 'm1', tick: 4400 }),
      m2,
    ]);
    expect(pruneSelection(a, sel)).toBe(sel);
    const gone = createTimelineAsset(24000);
    expect(pruneSelection(gone, sel).keys).toEqual([]);
  });
});
