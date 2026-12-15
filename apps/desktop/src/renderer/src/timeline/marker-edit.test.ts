// CA7 (decision 0037 §5): the marker editing model. Every result applies to a valid timeline.
import { describe, expect, it } from 'vitest';
import { createTimelineAsset, type EventTrack, type TimelineAsset } from '@render-riff/timeline';
import type { Entity } from '@render-riff/scene';
import { applyValid } from './gesture-fixtures';
import {
  AFTER_END_TIP,
  AT_END_TIP,
  markerTip,
  addMarkerOps,
  componentEventsOf,
  copyMarkers,
  currentMarkerRef,
  deleteMarkersOps,
  FALLBACK_MARKER_NAME,
  formatMarkerArg,
  isMarkerRef,
  markerMoveOps,
  markerNameChoices,
  markerRef,
  markersFollowOps,
  nextMarkerName,
  parseMarkerArg,
  pasteMarkersOps,
  setMarkerOps,
} from './marker-edit';

function asset(): TimelineAsset {
  const a = createTimelineAsset(24000);
  a.tracks = [
    {
      id: 'ev',
      kind: 'event',
      binding: 'Cube',
      markers: [
        { id: 'm1', tick: 400, event: 'hit' },
        { id: 'm2', tick: 1200, event: 'drop', arg: { n: 1 } },
        { id: 'm3', tick: 1200, event: 'hit' },
      ],
    },
    { id: 'ev2', kind: 'event', binding: 'Ball', markers: [] },
    {
      id: 'act',
      kind: 'activation',
      binding: 'Cube',
      clips: [{ id: 'a1', start: 0, duration: 24000 }],
    },
  ];
  return a;
}

const markers = (a: TimelineAsset, id = 'ev') =>
  (a.tracks.find((t) => t.id === id) as EventTrack).markers.map((m) => `${m.id}@${m.tick}`);
const ref = (id: string, tick: number, track = 'ev') => markerRef(track, { id, tick });
const frame = (t: number) => Math.round(t / 400) * 400;

describe('marker refs', () => {
  it('are key refs with the marker curve, the id in clipId, the tick absolute', () => {
    const r = ref('m1', 400);
    expect(isMarkerRef(r)).toBe(true);
    expect(r).toEqual({ trackId: 'ev', clipId: 'm1', curve: '@marker', tick: 400 });
    expect(isMarkerRef({ trackId: 'mv', clipId: 'c', curve: 'transform.t:0', tick: 0 })).toBe(
      false,
    );
  });

  it('resolve by id: the current tick, null when gone', () => {
    const a = asset();
    expect(currentMarkerRef(a, ref('m2', 0))).toEqual(ref('m2', 1200));
    expect(currentMarkerRef(a, ref('gone', 0))).toBeNull();
  });
});

describe('addMarkerOps', () => {
  it('adds after the markers already at the tick, one new id', () => {
    const a = asset();
    const r = addMarkerOps(a, 'ev', 1200, 'go');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const b = applyValid(a, r.ops);
    expect(markers(b)).toEqual(['m1@400', 'm2@1200', 'm3@1200', 'marker@1200']);
    expect(r.refs).toEqual([ref('marker', 1200)]);
  });

  it('keeps tick order before others, clamps below 0, keeps an off-frame tick', () => {
    const a = asset();
    const r = addMarkerOps(a, 'ev', 150, 'go', [1, 'x']);
    if (!r.ok) throw new Error('refused');
    const b = applyValid(a, r.ops);
    expect(markers(b)).toEqual(['marker@150', 'm1@400', 'm2@1200', 'm3@1200']);
    const m = (b.tracks[0] as EventTrack).markers[0]!;
    expect(m.arg).toEqual([1, 'x']);
    const neg = addMarkerOps(a, 'ev2', -50, 'go');
    if (!neg.ok) throw new Error('refused');
    expect(markers(applyValid(a, neg.ops), 'ev2')).toEqual(['marker@0']);
  });

  it('may land after the end (kept, never fires)', () => {
    const a = asset();
    const r = addMarkerOps(a, 'ev2', 30000, 'late');
    if (!r.ok) throw new Error('refused');
    expect(markers(applyValid(a, r.ops), 'ev2')).toEqual(['marker@30000']);
  });

  it('refuses a missing track, a clip track and an empty name', () => {
    const a = asset();
    expect(addMarkerOps(a, 'nope', 0, 'x')).toMatchObject({ ok: false, reason: 'no-track' });
    expect(addMarkerOps(a, 'act', 0, 'x')).toMatchObject({ ok: false, reason: 'not-event-track' });
    expect(addMarkerOps(a, 'ev', 0, ' ')).toMatchObject({ ok: false, reason: 'bad-name' });
  });
});

describe('deleteMarkersOps / setMarkerOps', () => {
  it('removes the named markers only', () => {
    const a = asset();
    const b = applyValid(a, deleteMarkersOps(a, [ref('m2', 1200), ref('m2', 1200), ref('x', 0)]));
    expect(markers(b)).toEqual(['m1@400', 'm3@1200']);
  });

  it('renames and sets / removes the arg', () => {
    const a = asset();
    const r = setMarkerOps(a, ref('m2', 1200), { event: 'boom', arg: undefined });
    if (!r.ok) throw new Error('refused');
    const m = (applyValid(a, r.ops).tracks[0] as EventTrack).markers[1]!;
    expect(m).toEqual({ id: 'm2', tick: 1200, event: 'boom' });
    const s = setMarkerOps(a, ref('m1', 400), { arg: { a: [1, 2] } });
    if (!s.ok) throw new Error('refused');
    expect((applyValid(a, s.ops).tracks[0] as EventTrack).markers[0]!.arg).toEqual({ a: [1, 2] });
  });

  it('changes nothing for the same values; refuses an empty name', () => {
    const a = asset();
    expect(setMarkerOps(a, ref('m2', 1200), { event: 'drop', arg: { n: 1 } })).toMatchObject({
      ok: true,
      ops: [],
    });
    expect(setMarkerOps(a, ref('m2', 1200), { event: '' })).toMatchObject({
      ok: false,
      reason: 'bad-name',
    });
    expect(setMarkerOps(a, ref('gone', 0), { event: 'x' })).toMatchObject({ ok: false });
  });
});

describe('markerMoveOps', () => {
  it('snaps the anchor and moves the selection by the same delta (set ops in place)', () => {
    const a = asset();
    const r = markerMoveOps(a, [ref('m1', 400)], ref('m1', 400), 330, frame)!;
    expect(r.delta).toBe(400);
    expect(r.ops.every((o) => o.op === 'set')).toBe(true);
    expect(markers(applyValid(a, r.ops))).toEqual(['m1@800', 'm2@1200', 'm3@1200']);
    expect(r.selection).toEqual([ref('m1', 800)]);
  });

  it('re-sorts a marker passing others; it goes after the ones at its new tick', () => {
    const a = asset();
    const r = markerMoveOps(a, [], ref('m1', 400), 800, frame)!;
    expect(markers(applyValid(a, r.ops))).toEqual(['m2@1200', 'm3@1200', 'm1@1200']);
  });

  it('keeps the spacing of several markers and clamps at tick 0', () => {
    const a = asset();
    const sel = [ref('m1', 400), ref('m2', 1200)];
    const r = markerMoveOps(a, sel, ref('m2', 1200), -5000, frame)!;
    expect(r.delta).toBe(-400);
    expect(markers(applyValid(a, r.ops))).toEqual(['m1@0', 'm2@800', 'm3@1200']);
  });

  it('keeps a snapped off-frame tick (the snap decides, no re-rounding)', () => {
    const a = asset();
    const r = markerMoveOps(a, [], ref('m1', 400), 100, (t) => t + 3)!;
    expect(markers(applyValid(a, r.ops))[0]).toBe('m1@503');
  });

  it('is null for a gone anchor; ignores key refs in the selection', () => {
    const a = asset();
    expect(markerMoveOps(a, [], ref('gone', 0), 10, frame)).toBeNull();
    const key = { trackId: 'mv', clipId: 'c1', curve: 'transform.t:0', tick: 0 };
    const r = markerMoveOps(a, [key], ref('m1', 400), 400, frame)!;
    expect(r.selection).toEqual([ref('m1', 800)]);
  });

  it('markersFollowOps moves by a given delta; null below 0', () => {
    const a = asset();
    const f = markersFollowOps(a, [ref('m1', 400)], 400)!;
    expect(markers(applyValid(a, f.ops))).toEqual(['m1@800', 'm2@1200', 'm3@1200']);
    expect(markersFollowOps(a, [ref('m1', 400)], -800)).toBeNull();
  });
});

describe('copy / paste', () => {
  it('keeps the spacing and the args, new ids, at the tick', () => {
    const a = asset();
    const board = copyMarkers(a, [ref('m2', 1200), ref('m1', 400)])!;
    expect(board.markers).toEqual([
      { offset: 0, event: 'hit' },
      { offset: 800, event: 'drop', arg: { n: 1 } },
    ]);
    const r = pasteMarkersOps(a, 'ev2', board, 2000);
    if (!r.ok) throw new Error('refused');
    const b = applyValid(a, r.ops);
    expect(markers(b, 'ev2')).toEqual(['marker@2000', 'marker-2@2800']);
    expect(r.refs.map((x) => x.clipId)).toEqual(['marker', 'marker-2']);
  });

  it('pastes into the same track between existing markers', () => {
    const a = asset();
    const r = pasteMarkersOps(a, 'ev', copyMarkers(a, [ref('m1', 400)]), 800);
    if (!r.ok) throw new Error('refused');
    expect(markers(applyValid(a, r.ops))).toEqual(['m1@400', 'marker@800', 'm2@1200', 'm3@1200']);
  });

  it('refuses an empty clipboard and a clip track; copy of nothing is null', () => {
    const a = asset();
    expect(copyMarkers(a, [])).toBeNull();
    expect(pasteMarkersOps(a, 'ev', null, 0)).toMatchObject({ reason: 'empty-clipboard' });
    const board = copyMarkers(a, [ref('m1', 400)]);
    expect(pasteMarkersOps(a, 'act', board, 0)).toMatchObject({ reason: 'not-event-track' });
  });
});

describe('arg', () => {
  it('empty = none; one line of JSON', () => {
    expect(parseMarkerArg('  ')).toEqual({ ok: true, arg: undefined });
    expect(parseMarkerArg('{"a": 1}')).toEqual({ ok: true, arg: { a: 1 } });
    expect(parseMarkerArg('3')).toEqual({ ok: true, arg: 3 });
    expect(formatMarkerArg({ a: [1, 'b'] })).toBe('{"a":[1,"b"]}');
    expect(formatMarkerArg(undefined)).toBe('');
  });

  it('refuses invalid JSON and more than 4 KB, with the reason', () => {
    const bad = parseMarkerArg('{a: 1}');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message).toMatch(/^Not JSON/);
    const big = parseMarkerArg(JSON.stringify('x'.repeat(4100)));
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.message).toMatch(/at most 4096/);
    expect(parseMarkerArg(JSON.stringify('x'.repeat(4000))).ok).toBe(true);
  });
});

describe('names', () => {
  const entity = {
    id: 'e1',
    name: 'Cube',
    components: [
      { id: 'c1', type: 'mesh' },
      { id: 'c2', type: 'spin' },
      { id: 'c3', type: 'flash' },
      { id: 'c4', type: 'spin' },
    ],
  } as unknown as Entity;
  const events = componentEventsOf([
    { id: 'spin', events: ['hit', 'stop'] },
    { id: 'flash', events: ['hit', 'blink'] },
    { id: 'other', events: ['x'] },
  ]);

  it('lists unique names with the declaring components, in component then declaration order', () => {
    expect(markerNameChoices(entity, events, (t) => t.toUpperCase())).toEqual([
      { name: 'hit', components: ['SPIN', 'FLASH', 'SPIN 2'] },
      { name: 'stop', components: ['SPIN', 'SPIN 2'] },
      { name: 'blink', components: ['FLASH'] },
    ]);
    expect(markerNameChoices(null, events)).toEqual([]);
    expect(markerNameChoices(entity, null)).toEqual([]);
    expect(componentEventsOf(null)).toBeNull();
  });

  it('a new marker takes the recent name, else the last one, else the first declared', () => {
    const a = asset();
    const ev = a.tracks[0] as EventTrack;
    const empty = a.tracks[1] as EventTrack;
    const choices = markerNameChoices(entity, events);
    expect(nextMarkerName(ev, choices, 'boom')).toBe('boom');
    expect(nextMarkerName(ev, choices)).toBe('hit');
    expect(nextMarkerName(empty, choices)).toBe('hit');
    expect(nextMarkerName(empty, [])).toBe(FALLBACK_MARKER_NAME);
  });
});

describe('markerTip', () => {
  const o = { duration: 2400, ticksPerFrame: 400, entity: 'Cube', known: new Set(['hit']) };
  it('name, arg (80 chars), frame, bar.beat', () => {
    const long = 'x'.repeat(100);
    const tip = markerTip(
      { id: 'm', tick: 800, event: 'hit', arg: long },
      { ...o, barBeat: '1.3' },
    );
    expect(tip[0]).toBe('hit');
    expect(tip[1]).toBe(`"${'x'.repeat(79)}…`);
    expect(tip[2]).toBe('frame 2 · 1.3');
    expect(tip).toHaveLength(3);
  });
  it('the wrap rule at the end, never fires after it, the unknown name', () => {
    expect(markerTip({ id: 'm', tick: 2400, event: 'hit' }, o)).toContain(AT_END_TIP);
    expect(markerTip({ id: 'm', tick: 2500, event: 'typo' }, o)).toEqual([
      'typo',
      'frame 6.25',
      AFTER_END_TIP,
      'No component on Cube handles typo',
    ]);
    expect(markerTip({ id: 'm', tick: 0, event: 'typo' }, { ...o, known: null })).toHaveLength(2);
  });
});
