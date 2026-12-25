/** Test fixtures for the timeline gestures (not exported to the app). */
import {
  applyTimelineOps,
  checkTimelineDoc,
  createTimelineAsset,
  type DocOp,
  type TimelineAsset,
  type TimelineKey,
} from '@render-riff/timeline';

/** 24000 ticks/s at 60 fps. */
export const TPF = 400;

export const key = (tick: number, value: number | string = 0): TimelineKey => ({
  tick,
  value,
  interpolation: typeof value === 'number' ? 'linear' : 'constant',
});

/**
 * `mv`: property track with clips c1 [4000, 12000) (eases 800 / 400, keys at 0/400/800/8000 on
 * x, 400 on y) and c2 [20000, 24000); `act`: activation [0, 16000); `p1`: param clip [0, 8000).
 */
export function gestureAsset(): TimelineAsset {
  const a = createTimelineAsset(240_000);
  a.tracks = [
    {
      id: 'mv',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'c1',
          start: 4000,
          duration: 8000,
          easeIn: { ticks: 800, ease: 'quadIn' },
          easeOut: { ticks: 400 },
          preExtrapolation: 'none',
          postExtrapolation: 'none',
          curves: [
            {
              property: 'transform.t',
              channel: 0,
              keys: [key(0, 0), key(400, 1), key(800, 2), key(8000, 3)],
            },
            { property: 'transform.t', channel: 1, keys: [key(400, 5)] },
            { component: 'light', property: 'intensity', keys: [key(0, 1)] },
          ],
        },
        {
          id: 'c2',
          start: 20000,
          duration: 4000,
          curves: [{ property: 'transform.t', channel: 0, keys: [key(0, 3)] }],
        },
      ],
    },
    {
      id: 'act',
      kind: 'activation',
      binding: 'Cam',
      clips: [{ id: 'a1', start: 0, duration: 16000 }],
    },
    {
      id: 'p1',
      kind: 'param',
      param: 'post.bloom',
      clips: [
        { id: 'pc', start: 0, duration: 8000, curves: [{ keys: [key(0, 0), key(8000, 1)] }] },
      ],
    },
  ];
  return a;
}

/**
 * TF1: `mv`: clip c1 [0, 8000) with x and y 0 -> 100 through `custom:slow`, which stays at 0 until
 * 90 % (at tick 4000 the curve is 0, a linear one 50).
 */
export function customEaseAsset(): TimelineAsset {
  const a = createTimelineAsset(240_000);
  a.easings = {
    slow: {
      keys: [
        { x: 0, y: 0, interpolation: 'linear' },
        { x: 0.9, y: 0, interpolation: 'linear' },
        { x: 1, y: 1, interpolation: 'linear' },
      ],
    },
  };
  const keys = (): TimelineKey[] => [
    { tick: 0, value: 0, interpolation: 'ease', ease: 'custom:slow' },
    key(8000, 100),
  ];
  a.tracks = [
    {
      id: 'mv',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'c1',
          start: 0,
          duration: 8000,
          curves: [
            { property: 'transform.t', channel: 0, keys: keys() },
            { property: 'transform.t', channel: 1, keys: keys() },
          ],
        },
      ],
    },
  ];
  return a;
}

/** TF1: x in two touching clips: L [0, 4000) holds 1, R [4000, 8000) holds 50 (key at local 2000). */
export function cutAsset(): TimelineAsset {
  const a = createTimelineAsset(240_000);
  const clip = (id: string, start: number, k: TimelineKey) => ({
    id,
    start,
    duration: 4000,
    curves: [{ property: 'transform.t' as const, channel: 0, keys: [k] }],
  });
  a.tracks = [
    {
      id: 'mv',
      kind: 'property',
      binding: 'Cam',
      clips: [clip('L', 0, key(0, 1)), clip('R', 4000, key(2000, 50))],
    },
  ];
  return a;
}

/** Apply ops and assert the result is a valid timeline (throws otherwise). */
export function applyValid(a: TimelineAsset, ops: readonly DocOp[]): TimelineAsset {
  const r = applyTimelineOps(a, ops);
  if (!r.ok) throw new Error(`ops did not apply: ${JSON.stringify(r.error)}`);
  const problems = checkTimelineDoc(r.timeline);
  if (problems) throw new Error(`invalid: ${JSON.stringify(problems)}`);
  return r.timeline;
}

export const ticksOf = (a: TimelineAsset, trackId: string, clipId: string, curve = 0): number[] => {
  const t = a.tracks.find((x) => x.id === trackId)!;
  if (t.kind === 'event') return [];
  const c = (t.clips as { id: string; curves?: { keys: TimelineKey[] }[] }[]).find(
    (x) => x.id === clipId,
  )!;
  return c.curves![curve]!.keys.map((k) => k.tick);
};

/**
 * LS2c: `gestureAsset` with clip loop / speed fields on one clip of `mv` (c1 by default); the
 * clip's eases are dropped so ease weights do not get in the way of the writes under test.
 */
export function retimedAsset(
  fields: { speed?: number; loop?: { ticks: number } },
  clipId = 'c1',
): TimelineAsset {
  const a = gestureAsset();
  const mv = a.tracks.find((t) => t.id === 'mv') as unknown as {
    clips: Record<string, unknown>[];
  };
  mv.clips = mv.clips.map((c) => {
    if (c.id !== clipId) return c;
    const out: Record<string, unknown> = { ...c, ...fields };
    delete out.easeIn;
    delete out.easeOut;
    return out;
  });
  return a;
}
