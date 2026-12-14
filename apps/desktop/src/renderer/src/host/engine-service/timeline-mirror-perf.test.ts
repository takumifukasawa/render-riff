// TB3 (decision 0029 "Revisit when", plan B1-5): the output's cost of a Play-time key drag at the
// A0-6 scale (50 tracks / 10 000 keys / 100 fields): each drag move is one `timelineDoc.ops` batch
// (the previous move's inverse + the new move) applied into the asset copy, then the frame that
// rebinds the edited director and evaluates it. Numbers are printed for the task report; the
// assert is loose (a quarter of a 60 Hz frame for the median, a 60 Hz frame for p95) so a loaded
// machine does not fail it, while a regression to per-move whole-scene work would.
// CE-perf (0033 D15): the edited director rebinds only the changed track; a median line of 0.3 ms
// catches a return to the whole-director rebind (median 0.55-0.74 ms before, 0.08-0.14 ms after,
// both on a loaded machine).
import { describe, expect, it } from 'vitest';
import {
  createModuleRegistry,
  createScriptRunner,
  execScriptRunner,
  setPlayingScriptRunner,
  setTimelineEvaluatorScriptRunner,
  type Scene,
} from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import {
  createTimelineAsset,
  type DocOp,
  type TimelineAsset,
  type TimelineTrack,
} from '@render-riff/timeline';
import { createTimelineCore, evaluateTimelineCore, setTimelineCorePlaying } from './timeline-core';
import {
  opsTimelineMirror,
  snapshotTimelineMirror,
  type TimelineMirrorSeq,
} from './timeline-mirror';

const TRACKS = 50;
const KEYS = 100; // 50 tracks x 2 curves x 100 keys = 10 000 keys, 100 fields
const MOVES = 300;

function benchTimeline(): TimelineAsset {
  const asset = createTimelineAsset(KEYS * 24_000);
  const keys = (phase: number) =>
    Array.from({ length: KEYS }, (_, k) => ({
      tick: k * 24_000,
      value: Math.sin((k + phase) * 0.7) * 2,
      interpolation: 'linear' as const,
    }));
  asset.tracks = Array.from({ length: TRACKS }, (_, i): TimelineTrack => ({
    id: `b${i}`,
    kind: 'property',
    binding: `B${i}`,
    clips: [
      {
        id: `c${i}`,
        start: 0,
        duration: asset.duration,
        curves: [
          { property: 'transform.t', channel: 0, keys: keys(i) },
          { property: 'transform.t', channel: 1, keys: keys(i + 3) },
        ],
      },
    ],
  }));
  return asset;
}

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return {
    median: s[Math.floor(s.length / 2)]!,
    p95: s[Math.floor(s.length * 0.95)]!,
    max: s.at(-1)!,
  };
};
const fmt = (x: { median: number; p95: number; max: number }) =>
  `median ${x.median.toFixed(3)} ms, p95 ${x.p95.toFixed(3)} ms, max ${x.max.toFixed(3)} ms`;

describe('TB3: Play-time key drag at 50 tracks / 10 000 keys (output side)', () => {
  it('apply + rebind + evaluate per move stays far inside a frame', () => {
    const runner = createScriptRunner({ registry: createModuleRegistry() });
    const core = createTimelineCore(runner.timelineStack, () => {});
    const scene: Scene = {
      version: 7,
      entities: [
        ...Array.from({ length: TRACKS }, (_, i) =>
          testEntity({ id: `bench-${i}`, name: `B${i}`, transform: { t: [i, 0, 0] } }),
        ),
        testEntity({
          id: 'dir',
          name: 'Director',
          components: [
            {
              id: 'd',
              type: 'timelineDirector',
              data: { timeline: 'bench', playOnAwake: true, wrap: 'loop' },
            },
          ],
        }),
      ],
    } as Scene;
    const m: TimelineMirrorSeq = { seq: 1, source: 'editor' };
    setTimelineEvaluatorScriptRunner(runner, (_c, f) => {
      const clock = evaluateTimelineCore(core, scene, f.dt, m.seq);
      return clock ? { clock } : null;
    });
    snapshotTimelineMirror(core, m, {
      seq: 1,
      files: [{ name: 'bench', status: 'ok', timeline: benchTimeline() }],
    });
    setTimelineCorePlaying(core, true);
    setPlayingScriptRunner(runner, true);
    const frame = () =>
      execScriptRunner(runner, scene, { time: 0, dt: 1 / 60, steps: 0, fixedDt: 1 / 60 });
    for (let i = 0; i < 30; i++) frame(); // warm up

    const idle: number[] = [];
    for (let i = 0; i < MOVES; i++) {
      const t0 = performance.now();
      frame();
      idle.push(performance.now() - t0);
    }

    // a drag of key 50 of track b25's x curve between ticks: remove + insert (the gesture's ops),
    // each batch undoing the previous move first (decision 0029 §3)
    const path = ['tracks', 'b25', 'clips', 'c25', 'curves', 0, 'keys'];
    const key = (tick: number) => ({ tick, value: 3, interpolation: 'linear' as const });
    let prev: DocOp[] = [];
    const runMoves = () => {
      const applyMs: number[] = [];
      const frameMs: number[] = [];
      for (let i = 0; i < MOVES; i++) {
        const tick = 50 * 24_000 + ((i % 20) + 1) * 100;
        const move: DocOp[] = [
          { op: 'remove', path: [...path, 50] },
          { op: 'insert', path, index: 50, value: key(tick) },
        ];
        const inverse: DocOp[] = prev.length
          ? [
              { op: 'remove', path: [...path, 50] },
              { op: 'insert', path, index: 50, value: key(50 * 24_000) },
            ]
          : [];
        const t0 = performance.now();
        const r = opsTimelineMirror(core, m, {
          seq: m.seq! + 1,
          name: 'bench',
          ops: structuredClone([...inverse, ...move]),
        });
        const t1 = performance.now();
        frame();
        const t2 = performance.now();
        expect(r).toBe('applied');
        applyMs.push(t1 - t0);
        frameMs.push(t2 - t1);
        prev = move;
      }
      return { applyMs, frameMs };
    };
    // CE-perf line (decision 0033 5-5b): median <= 0.3 ms and p95 <= 0.8 ms, best of 3 runs
    const runs = [runMoves(), runMoves(), runMoves()].map((r) => ({
      ...r,
      total: r.applyMs.map((a, i) => a + r.frameMs[i]!),
    }));
    const bestRun = runs.reduce((x, y) => (stats(y.total).p95 < stats(x.total).p95 ? y : x));
    const { applyMs, frameMs } = bestRun;
    const total = bestRun.total;
    const s = {
      idle: stats(idle),
      apply: stats(applyMs),
      frame: stats(frameMs),
      total: stats(total),
    };
    console.info(
      `[TB3 perf] ${TRACKS} tracks / ${TRACKS * 2 * KEYS} keys, ${MOVES} moves\n` +
        `  idle frame:            ${fmt(s.idle)}\n` +
        `  apply ops:             ${fmt(s.apply)}\n` +
        `  frame (rebind + eval): ${fmt(s.frame)}\n` +
        `  apply + frame:         ${fmt(s.total)}`,
    );
    expect(s.total.median).toBeLessThan(16.7 / 4);
    expect(s.total.median).toBeLessThan(0.3);
    expect(s.total.p95).toBeLessThanOrEqual(0.8);
  });
});
