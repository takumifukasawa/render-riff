import { describe, expect, it } from 'vitest';
import { applyDoc, beginDocTx, commitDocTx, replaceDocTx, undoDoc } from './doc-history';
import { applyDocOps, type DocOp } from './doc-ops';
import { fullTimeline } from './test-fixtures';
import { applyTimelineOps, checkTimelineDoc, createTimelineHistory } from './timeline-doc';
import type { PropertyTrack, TimelineAsset } from './types';

declare const console: { info(...args: unknown[]): void };

describe('timeline binding', () => {
  it('applies ops and validates the result', () => {
    const t = fullTimeline();
    const r = applyTimelineOps(t, [
      {
        op: 'set',
        path: ['tracks', 'cam-move', 'clips', 'c1', 'curves', 0, 'keys', 1, 'value'],
        value: 3,
      },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const track = r.timeline.tracks[0] as PropertyTrack;
    expect(track.clips[0]!.curves[0]!.keys[1]!.value).toBe(3);
    expect(r.timeline.tracks[1]).toBe(t.tracks[1]);
  });

  it('rejects ops that produce an invalid timeline, with the problems', () => {
    const t = fullTimeline();
    const r = applyTimelineOps(t, [{ op: 'set', path: ['duration'], value: -1 }]);
    expect(r).toMatchObject({ ok: false, error: { reason: 'invalid' } });
    if (r.ok || r.error.reason !== 'invalid') return;
    expect(r.error.problems[0]!.path).toBe('$.duration');
    expect(t.duration).toBe(240_000);
  });

  it('rejects a structural failure with the op index and path', () => {
    const r = applyTimelineOps(fullTimeline(), [{ op: 'remove', path: ['tracks', 'nope'] }]);
    expect(r).toMatchObject({
      ok: false,
      error: { reason: 'op', opIndex: 0, path: ['tracks', 'nope'] },
    });
  });

  it('checkTimelineDoc returns null for a valid timeline, the errors otherwise', () => {
    expect(checkTimelineDoc(fullTimeline())).toBeNull();
    expect(checkTimelineDoc({})).not.toBeNull();
  });

  it('a timeline history refuses an invalid edit without changing the doc', () => {
    const h = createTimelineHistory(fullTimeline());
    const before = h.doc;
    const r = applyDoc(h, [{ op: 'remove', path: ['format'] }]);
    expect(r).toMatchObject({ ok: false, error: { reason: 'invalid' } });
    expect(h.doc).toBe(before);
    expect(applyDoc(h, [{ op: 'remove', path: ['easings'] }]).ok).toBe(false); // custom:snap uses it
    expect(applyDoc(h, [{ op: 'remove', path: ['audio'] }]).ok).toBe(true);
    undoDoc(h);
    expect(h.doc).toEqual(fullTimeline());
  });
});

/** 50 property tracks × 1 clip × 1 curve × 200 keys = 10 000 keys. */
function bigTimeline(): TimelineAsset {
  const t = fullTimeline();
  const tracks: PropertyTrack[] = [];
  for (let i = 0; i < 50; i++) {
    const keys = [];
    for (let k = 0; k < 200; k++)
      keys.push({ tick: k * 1200, value: Math.sin(k + i), interpolation: 'cubic' as const });
    tracks.push({
      id: `t${i}`,
      kind: 'property',
      binding: `E${i}`,
      clips: [
        {
          id: `c${i}`,
          start: 0,
          duration: 240_000,
          curves: [{ property: 'transform.t', channel: 0, keys }],
        },
      ],
    });
  }
  return { ...t, tracks };
}

const keysPath = (track: number): (string | number)[] => [
  'tracks',
  `t${track}`,
  'clips',
  0,
  'curves',
  0,
  'keys',
];

/** Move key `from` of track 25 to tick, from the start document (remove + insert, order kept). */
function moveOps(start: TimelineAsset, from: number, tick: number): DocOp[] {
  const keys = (start.tracks[25] as PropertyTrack).clips[0]!.curves[0]!.keys;
  const key = { ...keys[from]!, tick };
  const rest = keys.filter((_, i) => i !== from);
  let to = rest.findIndex((k) => k.tick > tick);
  if (to < 0) to = rest.length;
  return [
    { op: 'remove', path: [...keysPath(25), from] },
    { op: 'insert', path: keysPath(25), index: to, value: key },
  ];
}

describe('timeline binding: cost at 50 tracks / 10 000 keys', () => {
  it('measures apply + validate per drag move', () => {
    const start = bigTimeline();
    expect(checkTimelineDoc(start)).toBeNull();
    const h = createTimelineHistory(start);
    const moves = 1000;

    // Warm up the JIT.
    beginDocTx(h, 'replace');
    for (let i = 0; i < 200; i++) replaceDocTx(h, moveOps(start, 100, 100_000 + (i % 50) * 7));
    commitDocTx(h);
    undoDoc(h);

    let t0 = Date.now();
    beginDocTx(h, 'replace');
    let accepted = 0;
    for (let i = 0; i < moves; i++)
      if (replaceDocTx(h, moveOps(start, 100, 60_000 + ((i * 37) % 120_000) + 1)).ok) accepted++;
    const step = commitDocTx(h)!;
    const moveMs = (Date.now() - t0) / moves;
    expect(accepted).toBeGreaterThan(0);
    expect(step.ops).toHaveLength(2);

    t0 = Date.now();
    for (let i = 0; i < 200; i++) checkTimelineDoc(start);
    const validateMs = (Date.now() - t0) / 200;

    t0 = Date.now();
    for (let i = 0; i < moves; i++)
      applyTimelineOpsUnchecked(start, moveOps(start, 100, 90_001 + i));
    const applyMs = (Date.now() - t0) / moves;

    console.info(
      `[TB1 perf] 50 tracks / 10000 keys: replaceDocTx move (apply + validate) ${moveMs.toFixed(3)} ms, ` +
        `validateTimeline ${validateMs.toFixed(3)} ms, apply ops only ${applyMs.toFixed(4)} ms`,
    );
    // Not a budget assertion (machine load varies): a sanity bound only.
    expect(moveMs).toBeLessThan(100);
  });
});

function applyTimelineOpsUnchecked(t: TimelineAsset, ops: DocOp[]): unknown {
  const r = applyDocOps(t, ops);
  if (!r.ok) throw new Error(r.error.message);
  return r.doc;
}
