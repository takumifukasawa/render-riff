import {
  bindClipEase,
  bindCurve,
  bindEasings,
  clipEaseWeight,
  createClipSample,
  curveKeyIndex,
  evalCurve,
  sampleClips,
  type EasedClip,
  type TimelineAsset,
  type TimelineKey,
} from '@render-riff/timeline';
import { describe, expect, it } from 'vitest';
import {
  addClipInGap,
  copyClip,
  duplicateClip,
  pasteClip,
  splitClip,
  trimClipEnd,
  trimClipStart,
} from './clip-edit';
import { applyValid, gestureAsset, TPF } from './gesture-fixtures';
import { curveIdOf, type AnyCurve, type GestureClip } from './gesture-refs';

const clipsOf = (a: TimelineAsset, trackId: string): GestureClip[] =>
  (a.tracks.find((t) => t.id === trackId) as unknown as { clips: GestureClip[] }).clips;

const k = (
  tick: number,
  value: number | string,
  extra: Partial<TimelineKey> = {},
): TimelineKey => ({
  tick,
  value,
  interpolation: typeof value === 'number' ? 'cubic' : 'constant',
  ...extra,
});

/**
 * `cv`: one property clip [2000, 26000) with cubic auto / user / break keys, a linear curve, a
 * string curve, a curve whose keys are all early and one whose keys are all late; `cv2` follows at
 * 40000. 24000 ticks/s, 60 fps (TPF 400).
 */
function curveAsset(): TimelineAsset {
  const a = gestureAsset();
  a.tracks.push({
    id: 'cv',
    kind: 'property',
    binding: 'Obj',
    clips: [
      {
        id: 'cv1',
        start: 2000,
        duration: 24000,
        easeIn: { ticks: 1200 },
        easeOut: { ticks: 800, ease: 'sineOut' },
        preExtrapolation: 'none',
        postExtrapolation: 'none',
        curves: [
          {
            property: 'transform.t',
            channel: 0,
            keys: [
              k(-400, 3),
              k(0, 0),
              k(4000, 2),
              k(8000, 3, { tangentMode: 'user', tangent: 0.5 }),
              k(12000, 5),
              k(16000, 6, { tangentMode: 'break', inTangent: -2, outTangent: 3 }),
              k(20000, 7),
            ],
          },
          {
            property: 'transform.t',
            channel: 1,
            keys: [k(0, 0, { interpolation: 'linear' }), k(10000, 5, { interpolation: 'linear' })],
          },
          { property: 'transform.t', channel: 2, keys: [k(0, 1), k(2000, 3)] },
          { property: 'transform.r', channel: 0, keys: [k(18000, 1), k(22000, 7)] },
          { component: 'tag', property: 'label', keys: [k(0, 'a'), k(9000, 'b')] },
        ],
      },
      {
        id: 'cv2',
        start: 40000,
        duration: 4000,
        curves: [{ property: 'transform.t', channel: 0, keys: [k(0, 9)] }],
      },
    ],
  });
  return a;
}

type Sample = Record<string, [number | string, number] | undefined>;

/** What the track writes at absolute tick `t`: per curve id the value and the ease weight. */
function evalTrack(a: TimelineAsset, trackId: string, t: number): Sample {
  const clips = clipsOf(a, trackId);
  const s = createClipSample();
  const out: Sample = {};
  const kind = a.tracks.find((x) => x.id === trackId)!.kind;
  if (!sampleClips(clips, t, s, kind === 'property' ? 'hold' : 'none')) return out;
  const clip = clips[s.index]!;
  const easings = bindEasings(a.easings);
  const w = clipEaseWeight(bindClipEase(clip as EasedClip, easings), s.r);
  for (const c of clip.curves ?? []) {
    const b = bindCurve(c.keys, a.tickResolution, easings);
    const v =
      typeof c.keys[0]!.value === 'number'
        ? evalCurve(b, s.r)
        : (c.keys[curveKeyIndex(b, s.r)]!.value as string);
    out[curveIdOf(c)] = [v, w];
  }
  return out;
}

function expectSameEval(
  a: TimelineAsset,
  b: TimelineAsset,
  trackId: string,
  t0: number,
  t1: number,
): void {
  for (let t = t0; t <= t1; t += 37) {
    const x = evalTrack(a, trackId, t);
    const y = evalTrack(b, trackId, t);
    expect(Object.keys(y).sort(), `curves at ${t}`).toEqual(Object.keys(x).sort());
    for (const id of Object.keys(x)) {
      const [xv, xw] = x[id]!;
      const [yv, yw] = y[id]!;
      if (typeof xv === 'number') expect(yv as number, `${id} at ${t}`).toBeCloseTo(xv, 6);
      else expect(yv, `${id} at ${t}`).toBe(xv);
      expect(yw, `${id} weight at ${t}`).toBeCloseTo(xw, 9);
    }
  }
}

const cv1 = { trackId: 'cv', clipId: 'cv1' };

describe('splitClip', () => {
  it('splits inside a cubic segment without changing the evaluation', () => {
    const a = curveAsset();
    const r = splitClip(a, TPF, cv1, 2000 + 6000);
    if (!r.ok) throw new Error(r.message);
    const b = applyValid(a, r.ops);
    const [left, right] = clipsOf(b, 'cv');
    expect(left).toMatchObject({
      id: 'cv1',
      start: 2000,
      duration: 6000,
      postExtrapolation: 'hold',
    });
    expect(left!.easeIn).toEqual({ ticks: 1200 });
    expect(left!.easeOut).toBeUndefined();
    expect(right).toMatchObject({ id: r.clip.clipId, start: 8000, duration: 18000 });
    expect(right!.preExtrapolation).toBe('hold');
    expect(right!.postExtrapolation).toBe('none');
    expect(right!.easeIn).toBeUndefined();
    expect(right!.easeOut).toEqual({ ticks: 800, ease: 'sineOut' });
    expect(r.clip).toEqual({ trackId: 'cv', clipId: right!.id });
    expectSameEval(a, b, 'cv', 0, 48000);
  });

  it('flags a cut inside an ease segment (the segment is re-shaped), not other cuts', () => {
    const a = curveAsset();
    const track = a.tracks.find((t) => t.id === 'cv') as unknown as { clips: GestureClip[] };
    const key = track.clips[0]!.curves![0]!.keys[2]!; // tick 4000 -> 8000
    key.interpolation = 'ease';
    key.ease = 'quadIn';
    const inside = splitClip(a, TPF, cv1, 2000 + 6000);
    expect(inside).toMatchObject({ ok: true, reshapedEase: true });
    const before = splitClip(a, TPF, cv1, 2000 + 2000);
    expect(before.ok && before.reshapedEase).toBeFalsy();
    const onKey = splitClip(a, TPF, cv1, 2000 + 4000);
    expect(onKey.ok && onKey.reshapedEase).toBeFalsy();
  });

  it('partitions keys (before -> left, at / after -> right, re-based) with a key at the cut on both sides', () => {
    const a = curveAsset();
    const r = splitClip(a, TPF, cv1, 2000 + 6000);
    if (!r.ok) throw new Error(r.message);
    const [left, right] = clipsOf(applyValid(a, r.ops), 'cv');
    const ticks = (c: GestureClip, i: number): number[] => c.curves![i]!.keys.map((x) => x.tick);
    expect(ticks(left!, 0)).toEqual([-400, 0, 4000, 6000]);
    expect(ticks(right!, 0)).toEqual([0, 2000, 6000, 10000, 14000]);
    // all keys early: the left keeps them, the right holds the last value in one key
    expect(ticks(left!, 2)).toEqual([0, 2000]);
    expect(right!.curves![2]!.keys).toMatchObject([{ tick: 0, value: 3 }]);
    // all keys late: the left holds the first value in one key, the right keeps them
    expect(left!.curves![3]!.keys).toMatchObject([{ tick: 6000, value: 1 }]);
    expect(ticks(right!, 3)).toEqual([12000, 16000]);
    expect(left!.curves![4]!.keys.map((x) => x.value)).toEqual(['a', 'a']);
    expect(right!.curves![4]!.keys).toMatchObject([
      { tick: 0, value: 'a', interpolation: 'constant' },
      { tick: 3000, value: 'b' },
    ]);
  });

  it('splits exactly on a key without changing the evaluation', () => {
    const a = curveAsset();
    for (const rel of [4000, 8000, 12000, 16000, 20000]) {
      const r = splitClip(a, TPF, cv1, 2000 + rel);
      if (!r.ok) throw new Error(`${rel}: ${r.message}`);
      expectSameEval(a, applyValid(a, r.ops), 'cv', 0, 48000);
    }
  });

  it('splits a clip with keys outside its range and an activation / param clip', () => {
    const a = gestureAsset();
    const r1 = splitClip(a, TPF, { trackId: 'act', clipId: 'a1' }, 8000);
    if (!r1.ok) throw new Error(r1.message);
    const b = applyValid(a, r1.ops);
    expect(clipsOf(b, 'act').map((c) => [c.start, c.duration])).toEqual([
      [0, 8000],
      [8000, 8000],
    ]);
    const r2 = splitClip(a, TPF, { trackId: 'p1', clipId: 'pc' }, 2000);
    if (!r2.ok) throw new Error(r2.message);
    expectSameEval(a, applyValid(a, r2.ops), 'p1', 0, 12000);
    // activation / param: the cut side keeps the track default (unset = none)
    const pb = applyValid(a, r2.ops);
    const [pl, pr] = clipsOf(pb, 'p1');
    expect(pl!.postExtrapolation).toBeUndefined();
    expect(pr!.preExtrapolation).toBeUndefined();
    const [al, ar] = clipsOf(b, 'act');
    expect(al!.postExtrapolation).toBeUndefined();
    expect(ar!.preExtrapolation).toBeUndefined();
    // a later trim of the left clip leaves a gap with no sample (nothing sticks)
    const tr = trimClipEnd(pb, TPF, { trackId: 'p1', clipId: pl!.id }, 1000);
    if (!tr.ok) throw new Error(tr.message);
    expect(evalTrack(applyValid(pb, tr.ops), 'p1', 1500)).toEqual({});
  });

  it('splits a property clip with hold on the cut side', () => {
    const a = curveAsset();
    const r = splitClip(a, TPF, cv1, 12000);
    if (!r.ok) throw new Error(r.message);
    const [l, rt] = clipsOf(applyValid(a, r.ops), 'cv');
    expect(l!.postExtrapolation).toBe('hold');
    expect(rt!.preExtrapolation).toBe('hold');
  });

  it('refuses at the edges, outside, inside an ease and under 1 frame', () => {
    const a = curveAsset();
    expect(splitClip(a, TPF, cv1, 2000)).toMatchObject({ ok: false, reason: 'at-edge' });
    expect(splitClip(a, TPF, cv1, 26000)).toMatchObject({ ok: false, reason: 'at-edge' });
    expect(splitClip(a, TPF, cv1, 30000)).toMatchObject({ ok: false, reason: 'outside-clip' });
    expect(splitClip(a, TPF, cv1, 1000)).toMatchObject({ ok: false, reason: 'outside-clip' });
    expect(splitClip(a, TPF, cv1, 2000 + 1000)).toMatchObject({ ok: false, reason: 'in-ease' });
    expect(splitClip(a, TPF, cv1, 26000 - 600)).toMatchObject({ ok: false, reason: 'in-ease' });
    const act = { trackId: 'act', clipId: 'a1' };
    expect(splitClip(a, TPF, act, 100)).toMatchObject({ ok: false, reason: 'too-short' });
    expect(splitClip(a, TPF, { trackId: 'cv', clipId: 'nope' }, 9000)).toMatchObject({
      ok: false,
      reason: 'no-clip',
    });
    const r = splitClip(a, TPF, cv1, 9000);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.ops.length).toBeGreaterThan(0);
  });
});

describe('addClipInGap', () => {
  it('fills a short gap whole', () => {
    const a = gestureAsset(); // mv: c1 [4000, 12000), c2 [20000, 24000)
    const r = addClipInGap(a, TPF, 'mv', 15000, 48000);
    if (!r.ok) throw new Error(r.message);
    const b = applyValid(a, r.ops);
    expect(clipsOf(b, 'mv').map((c) => [c.start, c.duration])).toEqual([
      [4000, 8000],
      [12000, 8000],
      [20000, 4000],
    ]);
    expect(clipsOf(b, 'mv')[1]!.id).toBe(r.clip.clipId);
  });

  it('caps a long gap at maxLen (2 s by default) starting at the tick', () => {
    const a = gestureAsset();
    const r = addClipInGap(a, TPF, 'mv', 30000);
    if (!r.ok) throw new Error(r.message);
    const c = clipsOf(applyValid(a, r.ops), 'mv')[2]!;
    expect([c.start, c.duration]).toEqual([30000, 48000]);
    // near the timeline end the clip ends there
    const r2 = addClipInGap(a, TPF, 'mv', 239_000);
    if (!r2.ok) throw new Error(r2.message);
    const c2 = clipsOf(applyValid(a, r2.ops), 'mv')[2]!;
    expect(c2.start + c2.duration).toBe(240_000);
    expect(c2.duration).toBe(48000);
  });

  it('keeps what the track shows: keys holding the shown value, hold extrapolation', () => {
    const a = gestureAsset();
    const c1 = clipsOf(a, 'mv')[0]!;
    c1.postExtrapolation = 'hold';
    delete c1.easeOut;
    const r = addClipInGap(a, TPF, 'mv', 15000);
    if (!r.ok) throw new Error(r.message);
    const b = applyValid(a, r.ops);
    expectSameEval(a, b, 'mv', 0, 30000);
  });

  it('adds an activation clip; refuses inside a clip, on a short gap, outside the timeline', () => {
    const a = gestureAsset();
    const r = addClipInGap(a, TPF, 'act', 20000);
    if (!r.ok) throw new Error(r.message);
    expect(clipsOf(applyValid(a, r.ops), 'act')[1]).toMatchObject({
      start: 20000,
      duration: 48000,
    });
    expect(addClipInGap(a, TPF, 'mv', 5000)).toMatchObject({ ok: false, reason: 'in-clip' });
    expect(addClipInGap(a, TPF, 'mv', -5)).toMatchObject({ ok: false, reason: 'outside-timeline' });
    expect(addClipInGap(a, TPF, 'mv', 240_000)).toMatchObject({
      ok: false,
      reason: 'outside-timeline',
    });
    expect(addClipInGap(a, TPF, 'nope', 15000)).toMatchObject({ ok: false, reason: 'no-track' });
    const b = applyValid(a, [
      { op: 'set', path: ['tracks', 'mv', 'clips', 'c2', 'start'], value: 12200 },
    ]);
    expect(addClipInGap(b, TPF, 'mv', 12100)).toMatchObject({ ok: false, reason: 'gap-too-short' });
  });
});

describe('duplicateClip / copyClip / pasteClip', () => {
  it('duplicates right after the clip with a new id and the same keys', () => {
    const a = gestureAsset();
    const r = duplicateClip(a, { trackId: 'mv', clipId: 'c2' });
    if (!r.ok) throw new Error(r.message);
    const clips = clipsOf(applyValid(a, r.ops), 'mv');
    expect(clips.map((c) => [c.start, c.duration])).toEqual([
      [4000, 8000],
      [20000, 4000],
      [24000, 4000],
    ]);
    expect(clips[2]!.id).toBe(r.clip.clipId);
    expect(clips[2]!.id).not.toBe('c2');
    expect(clips[2]!.curves).toEqual(clips[1]!.curves);
  });

  it('refuses a duplicate when the gap after the clip is too small', () => {
    const a = gestureAsset();
    // c1 [4000, 12000), next at 20000: gap 8000 = duration, fits
    expect(duplicateClip(a, { trackId: 'mv', clipId: 'c1' }).ok).toBe(true);
    const b = applyValid(a, [
      { op: 'set', path: ['tracks', 'mv', 'clips', 'c2', 'start'], value: 19000 },
    ]);
    expect(duplicateClip(b, { trackId: 'mv', clipId: 'c1' })).toMatchObject({
      ok: false,
      reason: 'no-room',
    });
  });

  it('copies to plain data and pastes at the tick; refuses overlap and other kinds', () => {
    const a = gestureAsset();
    const c = copyClip(a, { trackId: 'mv', clipId: 'c1' });
    if (!c.ok) throw new Error(c.message);
    // no references to the source
    (clipsOf(a, 'mv')[0]!.curves![0] as AnyCurve).keys[0]!.value = 99;
    expect(c.clipboard.clip.curves![0]!.keys[0]!.value).toBe(0);
    expect(JSON.parse(JSON.stringify(c.clipboard))).toEqual(c.clipboard);

    const r = pasteClip(a, 'mv', c.clipboard, 30000);
    if (!r.ok) throw new Error(r.message);
    const clips = clipsOf(applyValid(a, r.ops), 'mv');
    expect(clips.map((x) => x.start)).toEqual([4000, 20000, 30000]);
    expect(clips[2]!.id).toBe(r.clip.clipId);
    expect(clips[2]!.easeIn).toEqual({ ticks: 800, ease: 'quadIn' });

    const early = pasteClip(a, 'mv', c.clipboard, 12000);
    expect(early.ok).toBe(true); // [12000, 20000) fits exactly
    expect(pasteClip(a, 'mv', c.clipboard, 13000)).toMatchObject({ ok: false, reason: 'overlap' });
    expect(pasteClip(a, 'mv', c.clipboard, 0)).toMatchObject({ ok: false, reason: 'overlap' });
    expect(pasteClip(a, 'act', c.clipboard, 30000)).toMatchObject({
      ok: false,
      reason: 'kind-mismatch',
    });
    expect(pasteClip(a, 'mv', c.clipboard, -1)).toMatchObject({
      ok: false,
      reason: 'outside-timeline',
    });
  });
});

describe('trimClipStart / trimClipEnd', () => {
  const c1 = { trackId: 'mv', clipId: 'c1' };

  it('trims the start keeping keys at their absolute times (shrink and extend)', () => {
    const a = gestureAsset();
    for (const tick of [5200, 2000]) {
      const r = trimClipStart(a, TPF, c1, tick);
      if (!r.ok) throw new Error(r.message);
      const c = clipsOf(applyValid(a, r.ops), 'mv')[0]!;
      expect([c.start, c.start + c.duration]).toEqual([tick, 12000]);
      expect(c.curves![0]!.keys.map((x) => x.tick + c.start)).toEqual([4000, 4400, 4800, 12000]);
    }
  });

  it('trims the end (shrink and extend)', () => {
    const a = gestureAsset();
    for (const tick of [10000, 18000]) {
      const r = trimClipEnd(a, TPF, c1, tick);
      if (!r.ok) throw new Error(r.message);
      const c = clipsOf(applyValid(a, r.ops), 'mv')[0]!;
      expect([c.start, c.start + c.duration]).toEqual([4000, tick]);
    }
  });

  it('no change at the current edge; refuses overlap and the lower bound', () => {
    const a = gestureAsset();
    expect(trimClipStart(a, TPF, c1, 4000)).toMatchObject({ ok: true, ops: [] });
    expect(trimClipEnd(a, TPF, c1, 12000)).toMatchObject({ ok: true, ops: [] });
    const c2 = { trackId: 'mv', clipId: 'c2' };
    expect(trimClipStart(a, TPF, c2, 11000)).toMatchObject({ ok: false, reason: 'overlap' });
    expect(trimClipEnd(a, TPF, c1, 21000)).toMatchObject({ ok: false, reason: 'overlap' });
    expect(trimClipStart(a, TPF, c1, -400)).toMatchObject({
      ok: false,
      reason: 'outside-timeline',
    });
    // easeIn 800 + easeOut 400 = 1200
    expect(trimClipStart(a, TPF, c1, 11000)).toMatchObject({ ok: false, reason: 'too-short' });
    expect(trimClipEnd(a, TPF, c1, 5000)).toMatchObject({ ok: false, reason: 'too-short' });
    expect(trimClipEnd(a, TPF, c1, 3000)).toMatchObject({ ok: false, reason: 'too-short' });
    expect(trimClipStart(a, TPF, c1, 10800).ok).toBe(true);
  });
});
