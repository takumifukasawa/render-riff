import { describe, expect, it } from 'vitest';
import { MAX_CURVE_KEYS, type TimelineAsset, type TimelineKey } from '@render-riff/timeline';
import { applyValid, gestureAsset, key, TPF } from './gesture-fixtures';
import type { GestureClip, KeyRef } from './gesture-refs';
import {
  copyKeys,
  duplicateKeysOps,
  pasteKeysOps,
  type KeyClipboard,
  type KeyPasteResult,
} from './key-clipboard';

// mv: c1 [4000, 12000) (x: 0/400/800/8000, y: 400, light.intensity: 0), c2 [20000, 24000) (x: 0)
// act: activation [0, 16000); p1: param post.bloom pc [0, 8000) (keys 0 / 8000)
const ref = (trackId: string, clipId: string, curve: string, tick: number): KeyRef => ({
  trackId,
  clipId,
  curve,
  tick,
});
const X = 'transform.t:0';
const Y = 'transform.t:1';
const LIGHT = 'light/intensity:';

const clipOf = (a: TimelineAsset, trackId: string, clipId: string): GestureClip =>
  (a.tracks.find((t) => t.id === trackId) as unknown as { clips: GestureClip[] }).clips.find(
    (c) => c.id === clipId,
  )!;
const curveKeys = (a: TimelineAsset, trackId: string, clipId: string, curve: string) => {
  const c = clipOf(a, trackId, clipId).curves!.find((x) => {
    const ch = x.channel ?? '';
    const id =
      'component' in x
        ? `${x.component}/${x.property}:${ch}`
        : 'property' in x
          ? `${x.property}:${ch}`
          : `:${ch}`;
    return id === curve;
  });
  return c?.keys;
};

function board(a: TimelineAsset, refs: KeyRef[]): KeyClipboard {
  const r = copyKeys(a, refs);
  if (!r.ok) throw new Error(r.message);
  return r.clipboard;
}

function applyOk(a: TimelineAsset, r: KeyPasteResult): TimelineAsset {
  if (!r.ok) throw new Error(`${r.reason}: ${r.message}`);
  return applyValid(a, r.ops);
}

/** A second property track `mv2` with one clip m1 [0, 16000) and a second param track. */
function richAsset(): TimelineAsset {
  const a = gestureAsset();
  a.tracks.push(
    {
      id: 'mv2',
      kind: 'property',
      binding: 'Box',
      clips: [
        {
          id: 'm1',
          start: 0,
          duration: 16000,
          curves: [{ property: 'transform.t', channel: 0, keys: [key(0, 9), key(6000, 9)] }],
        },
      ],
    },
    {
      id: 'p2',
      kind: 'param',
      param: 'post.exposure',
      clips: [{ id: 'pe', start: 0, duration: 8000, curves: [{ keys: [key(0, 0)] }] }],
    },
  );
  return a;
}

describe('copyKeys', () => {
  it('keeps the track kind, curve spec and keys relative to the earliest key (absolute order)', () => {
    const a = gestureAsset();
    const r = copyKeys(a, [
      ref('mv', 'c1', X, 800),
      ref('mv', 'c1', Y, 400),
      ref('mv', 'c1', X, 400),
    ]);
    if (!r.ok) throw new Error(r.message);
    expect(r.clipboard).toMatchObject({
      kind: 'property',
      tickResolution: a.tickResolution,
      source: { trackId: 'mv', clipId: 'c1' },
    });
    expect(r.clipboard.curves).toEqual([
      {
        spec: { property: 'transform.t', channel: 0 },
        keys: [
          { ...key(400, 1), tick: 0 },
          { ...key(800, 2), tick: 400 },
        ],
      },
      { spec: { property: 'transform.t', channel: 1 }, keys: [{ ...key(400, 5), tick: 0 }] },
    ]);
  });

  it('several clips of one track: spacing from absolute ticks', () => {
    const a = gestureAsset();
    const cb = board(a, [ref('mv', 'c2', X, 0), ref('mv', 'c1', X, 8000)]);
    // c1 + 8000 = 12000, c2 + 0 = 20000
    expect(cb.source).toEqual({ trackId: 'mv', clipId: 'c1' });
    expect(cb.curves[0]!.keys.map((k) => [k.tick, k.value])).toEqual([
      [0, 3],
      [8000, 3],
    ]);
  });

  it('marker refs are ignored; nothing left -> empty-clipboard', () => {
    const a = gestureAsset();
    a.tracks.push({
      id: 'ev',
      kind: 'event',
      markers: [{ id: 'mk', tick: 100, event: 'go' }],
    } as never);
    const r = copyKeys(a, [ref('ev', 'mk', '', 100)]);
    expect(r).toMatchObject({ ok: false, reason: 'empty-clipboard' });
    const ok = copyKeys(a, [ref('ev', 'mk', '', 100), ref('mv', 'c1', X, 0)]);
    expect(ok.ok).toBe(true);
  });

  it('keys on two tracks -> multi-track', () => {
    const a = richAsset();
    expect(copyKeys(a, [ref('mv', 'c1', X, 0), ref('mv2', 'm1', X, 0)])).toMatchObject({
      ok: false,
      reason: 'multi-track',
    });
  });

  it('param keys carry the param id; tangents and ease are copied as is', () => {
    const a = gestureAsset();
    const pc = clipOf(a, 'p1', 'pc');
    pc.curves![0]!.keys[0] = {
      tick: 0,
      value: 0,
      interpolation: 'ease',
      ease: 'quadIn',
      tangentMode: 'break',
      inTangent: 2,
      outTangent: -1,
    };
    const cb = board(a, [ref('p1', 'pc', ':', 0)]);
    expect(cb).toMatchObject({ kind: 'param', param: 'post.bloom' });
    expect(cb.curves[0]!.spec).toEqual({});
    expect(cb.curves[0]!.keys[0]).toEqual(pc.curves![0]!.keys[0]);
  });
});

describe('pasteKeysOps', () => {
  it('first key lands at tick, spacing kept, onto the clip under tick (valid doc)', () => {
    const a = gestureAsset();
    const cb = board(a, [ref('mv', 'c1', X, 400), ref('mv', 'c1', X, 800)]);
    const r = pasteKeysOps(a, cb, 'mv', 9000, TPF);
    const doc = applyOk(a, r);
    if (!r.ok) return;
    expect(r.clip).toEqual({ trackId: 'mv', clipId: 'c1' });
    expect(r.keys).toEqual([ref('mv', 'c1', X, 5000), ref('mv', 'c1', X, 5400)]);
    expect(curveKeys(doc, 'mv', 'c1', X)!.map((k) => k.tick)).toEqual([
      0, 400, 800, 5000, 5400, 8000,
    ]);
  });

  it('a key on an existing tick replaces it; other existing keys in the range stay (merge)', () => {
    const a = gestureAsset();
    const cb = board(a, [ref('mv', 'c1', X, 0), ref('mv', 'c1', X, 800)]);
    // pasted at 4400 (rel 400): lands on 400 (replaces value 1 with 0) and 1200; 800 stays
    const doc = applyOk(a, pasteKeysOps(a, cb, 'mv', 4400, TPF));
    expect(curveKeys(doc, 'mv', 'c1', X)!.map((k) => [k.tick, k.value])).toEqual([
      [0, 0],
      [400, 0],
      [800, 2],
      [1200, 2],
      [8000, 3],
    ]);
  });

  it('a missing curve is created (component curve onto another clip)', () => {
    const a = gestureAsset();
    const cb = board(a, [ref('mv', 'c1', LIGHT, 0)]);
    const r = pasteKeysOps(a, cb, 'mv', 20400, TPF);
    const doc = applyOk(a, r);
    expect(curveKeys(doc, 'mv', 'c2', LIGHT)).toEqual([{ ...key(0, 1), tick: 400 }]);
    expect(r.ok && r.keys).toEqual([ref('mv', 'c2', LIGHT, 400)]);
  });

  it('keys past the clip end grow the clip (ease out removed) like UX6', () => {
    const a = gestureAsset();
    const cb = board(a, [ref('mv', 'c1', X, 0), ref('mv', 'c1', X, 8000)]);
    const doc = applyOk(a, pasteKeysOps(a, cb, 'mv', 8000, TPF));
    const c1 = clipOf(doc, 'mv', 'c1');
    // last key at rel 12000; end grows to it + 1 frame
    expect(c1.duration).toBe(12000 + TPF);
    expect(c1.easeOut).toBeUndefined();
    expect(curveKeys(doc, 'mv', 'c1', X)!.map((k) => k.tick)).toEqual([
      0, 400, 800, 4000, 8000, 12000,
    ]);
  });

  it('a key on or past the timeline end is refused like K (ensureClipAt: tick >= duration)', () => {
    const a = gestureAsset();
    const cb = board(a, [ref('mv', 'c1', X, 0), ref('mv', 'c1', X, 8000)]);
    a.duration = 12400; // pasted at 4000, the last key sits on tick 12000: inside
    expect(pasteKeysOps(a, cb, 'mv', 4000, TPF)).toMatchObject({ ok: true });
    a.duration = 12000; // the same key now sits on the end
    expect(pasteKeysOps(a, cb, 'mv', 4000, TPF)).toMatchObject({ ok: false, reason: 'overlap' });
    expect(
      duplicateKeysOps(a, [ref('mv', 'c1', X, 0), ref('mv', 'c1', X, 8000)], TPF),
    ).toMatchObject({ ok: false, reason: 'overlap' });
  });

  it('growth stops at the next clip start; past it -> overlap', () => {
    const a = gestureAsset();
    const cb = board(a, [ref('mv', 'c1', X, 0), ref('mv', 'c1', X, 8000)]);
    // last key exactly on c2's start (20000): end = 20000
    const doc = applyOk(a, pasteKeysOps(a, cb, 'mv', 12000, TPF));
    expect(clipOf(doc, 'mv', 'c1').duration).toBe(16000);
    expect(pasteKeysOps(a, cb, 'mv', 12000 + TPF, TPF)).toMatchObject({
      ok: false,
      reason: 'no-clip',
    });
    expect(pasteKeysOps(a, cb, 'mv', 11600, TPF)).toMatchObject({ ok: true });
    const far = board(a, [ref('mv', 'c1', X, 0), ref('mv', 'c2', X, 0)]); // spacing 16000
    expect(pasteKeysOps(a, far, 'mv', 8000, TPF)).toMatchObject({ ok: false, reason: 'overlap' });
  });

  it('no clip under tick -> no-clip; activation / event track -> not-keyable', () => {
    const a = gestureAsset();
    const cb = board(a, [ref('mv', 'c1', X, 0)]);
    expect(pasteKeysOps(a, cb, 'mv', 16000, TPF)).toMatchObject({ ok: false, reason: 'no-clip' });
    expect(pasteKeysOps(a, cb, 'act', 400, TPF)).toMatchObject({
      ok: false,
      reason: 'not-keyable',
    });
    expect(pasteKeysOps(a, cb, 'gone', 400, TPF)).toMatchObject({ ok: false, reason: 'no-clip' });
  });

  it('a clip ending exactly at tick takes the keys (clipAt)', () => {
    const a = gestureAsset();
    const cb = board(a, [ref('mv', 'c1', Y, 400)]);
    const doc = applyOk(a, pasteKeysOps(a, cb, 'mv', 24000, TPF));
    expect(curveKeys(doc, 'mv', 'c2', Y)!.map((k) => k.tick)).toEqual([4000]);
  });

  it('empty clipboard -> empty-clipboard', () => {
    const a = gestureAsset();
    expect(pasteKeysOps(a, null, 'mv', 4000, TPF)).toMatchObject({
      ok: false,
      reason: 'empty-clipboard',
    });
  });

  it('kind-mismatch: property keys onto a param track, the reverse, another param id', () => {
    const a = richAsset();
    const prop = board(a, [ref('mv', 'c1', X, 0)]);
    const bloom = board(a, [ref('p1', 'pc', ':', 0)]);
    const r1 = pasteKeysOps(a, prop, 'p1', 400, TPF);
    expect(r1).toMatchObject({ ok: false, reason: 'kind-mismatch' });
    expect(!r1.ok && r1.message).toBe('property keys cannot be pasted on a param track');
    expect(pasteKeysOps(a, bloom, 'mv', 4400, TPF)).toMatchObject({ reason: 'kind-mismatch' });
    const r3 = pasteKeysOps(a, bloom, 'p2', 400, TPF);
    expect(r3).toMatchObject({ ok: false, reason: 'kind-mismatch' });
    expect(!r3.ok && r3.message).toContain('post.bloom');
    // same param id on the same track: fine
    expect(applyOk(a, pasteKeysOps(a, bloom, 'p1', 2000, TPF))).toBeTruthy();
  });

  it('another entity track of the same kind: matched by curve spec', () => {
    const a = richAsset();
    const cb = board(a, [ref('mv', 'c1', X, 400), ref('mv', 'c1', Y, 400)]);
    const doc = applyOk(a, pasteKeysOps(a, cb, 'mv2', 2000, TPF));
    expect(curveKeys(doc, 'mv2', 'm1', X)!.map((k) => [k.tick, k.value])).toEqual([
      [0, 9],
      [2000, 1],
      [6000, 9],
    ]);
    expect(curveKeys(doc, 'mv2', 'm1', Y)!.map((k) => [k.tick, k.value])).toEqual([[2000, 5]]);
  });

  it('value-type: number keys onto a curve holding strings', () => {
    const a = gestureAsset();
    const c2 = clipOf(a, 'mv', 'c2');
    c2.curves!.push({ component: 'light', property: 'intensity', keys: [key(0, 'on')] });
    const cb = board(a, [ref('mv', 'c1', LIGHT, 0)]);
    expect(pasteKeysOps(a, cb, 'mv', 20000, TPF)).toMatchObject({
      ok: false,
      reason: 'value-type',
    });
  });

  it('too-many-keys when the merged curve passes MAX_CURVE_KEYS', () => {
    const a = gestureAsset();
    const c1 = clipOf(a, 'mv', 'c1');
    const many: TimelineKey[] = [];
    for (let i = 0; i < MAX_CURVE_KEYS; i++) many.push(key(i * 2, 0));
    c1.curves![1]!.keys = many; // y
    const cb = board(gestureAsset(), [ref('mv', 'c1', Y, 400)]);
    expect(pasteKeysOps(a, cb, 'mv', 4001, TPF)).toMatchObject({
      ok: false,
      reason: 'too-many-keys',
    });
  });

  it('Beats mode does not change the spacing (only the caller-snapped first key moves)', () => {
    const a = gestureAsset();
    a.tempo = { bpm: 97, beatsPerBar: 4 };
    const cb = board(a, [ref('mv', 'c1', X, 0), ref('mv', 'c1', X, 400), ref('mv', 'c1', X, 800)]);
    const r = pasteKeysOps(a, cb, 'mv', 9000, TPF);
    applyOk(a, r);
    expect(r.ok && r.keys.map((k) => k.tick)).toEqual([5000, 5400, 5800]);
  });

  it('a multi-clip selection pastes into one clip with the absolute spacing', () => {
    const a = richAsset();
    const cb = board(a, [ref('mv', 'c1', X, 8000), ref('mv', 'c2', X, 0)]); // 12000, 20000
    const doc = applyOk(a, pasteKeysOps(a, cb, 'mv2', 0, TPF));
    expect(curveKeys(doc, 'mv2', 'm1', X)!.map((k) => k.tick)).toEqual([0, 6000, 8000]);
  });
});

describe('duplicateKeysOps', () => {
  it('earliest copy one frame after the latest selected key, same track', () => {
    const a = gestureAsset();
    const r = duplicateKeysOps(a, [ref('mv', 'c1', X, 400), ref('mv', 'c1', X, 800)], TPF);
    const doc = applyOk(a, r);
    expect(r.ok && r.keys).toEqual([ref('mv', 'c1', X, 1200), ref('mv', 'c1', X, 1600)]);
    expect(curveKeys(doc, 'mv', 'c1', X)!.map((k) => k.tick)).toEqual([
      0, 400, 800, 1200, 1600, 8000,
    ]);
  });

  it('latest key on the clip end: the clip grows', () => {
    const a = gestureAsset();
    const r = duplicateKeysOps(a, [ref('mv', 'c1', X, 8000)], TPF);
    const doc = applyOk(a, r);
    expect(r.ok && r.keys).toEqual([ref('mv', 'c1', X, 8400)]);
    expect(clipOf(doc, 'mv', 'c1').duration).toBe(8800);
  });

  it('refusals as copy and paste (multi-track, empty, overlap)', () => {
    const a = richAsset();
    expect(duplicateKeysOps(a, [], TPF)).toMatchObject({ ok: false, reason: 'empty-clipboard' });
    expect(duplicateKeysOps(a, [ref('mv', 'c1', X, 0), ref('mv2', 'm1', X, 0)], TPF)).toMatchObject(
      { ok: false, reason: 'multi-track' },
    );
    // c1 x@0 (4000), c2 x@0 (20000): copies at 20400 / 36400 in c2, which grows (last clip)
    const r = duplicateKeysOps(a, [ref('mv', 'c1', X, 0), ref('mv', 'c2', X, 0)], TPF);
    const doc = applyOk(a, r);
    expect(clipOf(doc, 'mv', 'c2').duration).toBe(16400 + TPF);
    // c1 x@0 / x@8000 (4000, 12000): copies from 12400 go to c1 and would pass c2's start
    expect(
      duplicateKeysOps(a, [ref('mv', 'c1', X, 0), ref('mv', 'c1', X, 8000)], TPF),
    ).toMatchObject({ ok: false, reason: 'overlap' });
  });
});
