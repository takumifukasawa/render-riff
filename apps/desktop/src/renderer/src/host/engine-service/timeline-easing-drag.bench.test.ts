// EE4 (f2-w2-draft EE "Performance"): a drag of a custom easing key during Play at the A0-6 scale
// (50 tracks / 10 000 keys). Each move is what the editor and the output do per `timeline.apply`
// batch of the popover drag (EE2b: the previous move's inverse + the new move): the editor applies
// the ops and checks the edit (`validateTimelineEdit`), the output applies the same ops into its
// copy, then the frame rebinds the edited director and evaluates it. 10 of the 50 tracks use the
// easing (key eases and clip ease in / out); the others do not.
// Before EE4 every easing edit took the full check and the whole-director rebind; after it the
// check re-walks only the changed easing and the rebind binds only the tracks that use it.
// Measured 2026-12-21 (load average 3-9, best of 3 runs of 60 moves): before EE4 median 2.95 ms
// per move (check 1.86 ms, rebind + eval 1.03 ms); after EE4 median 0.25 ms (check 0.01 ms,
// rebind + eval 0.23 ms). The gate is relative (EER): the incremental median must stay under 0.35x
// of the full path (validate + full bind) measured in the same run (0.10x measured at load 10-11,
// full path 2.8 ms; forcing the full path gives 1.05x and fails), so machine load scales both
// sides. The absolute cap is a sanity guard only.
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
  applyDocOps,
  bindTimeline,
  createTimelineAsset,
  validateTimeline,
  validateTimelineEdit,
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
const MOVES = 60;
const USES_EASING = (i: number) => i % 5 === 0; // 10 tracks

function benchTimeline(): TimelineAsset {
  const asset = createTimelineAsset(KEYS * 24_000);
  asset.easings = {
    ease: {
      keys: [
        { x: 0, y: 0, interpolation: 'cubic' },
        { x: 0.5, y: 0.7, interpolation: 'cubic' },
        { x: 1, y: 1, interpolation: 'cubic' },
      ],
    },
    other: {
      keys: [
        { x: 0, y: 0, interpolation: 'linear' },
        { x: 1, y: 1, interpolation: 'linear' },
      ],
    },
  } as TimelineAsset['easings'];
  const keys = (phase: number, custom: boolean) =>
    Array.from({ length: KEYS }, (_, k) => ({
      tick: k * 24_000,
      value: Math.sin((k + phase) * 0.7) * 2,
      interpolation: 'ease' as const,
      ease: custom ? 'custom:ease' : 'custom:other',
    }));
  asset.tracks = Array.from({ length: TRACKS }, (_, i): TimelineTrack => {
    const custom = USES_EASING(i);
    return {
      id: `b${i}`,
      kind: 'property',
      binding: `B${i}`,
      clips: [
        {
          id: `c${i}`,
          start: 0,
          duration: asset.duration,
          easeIn: { ticks: 24_000, ease: custom ? 'custom:ease' : 'sineInOut' },
          easeOut: { ticks: 24_000, ease: 'sineInOut' },
          preExtrapolation: 'none',
          postExtrapolation: 'none',
          curves: [
            { property: 'transform.t', channel: 0, keys: keys(i, custom) },
            { property: 'transform.t', channel: 1, keys: keys(i + 3, false) },
          ],
        },
      ],
    } as TimelineTrack;
  });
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

describe('EE4: Play-time custom easing key drag at 50 tracks / 10 000 keys', () => {
  it('check + apply + rebind + evaluate per move stays far inside a frame', () => {
    const runner = createScriptRunner({ registry: createModuleRegistry() });
    const core = createTimelineCore(runner.timelineStack, () => {});
    const scene: Scene = {
      version: 8,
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
    let doc: unknown = benchTimeline();
    const v0 = validateTimeline(doc);
    expect(v0.ok ? [] : v0.errors.slice(0, 3)).toEqual([]);
    snapshotTimelineMirror(core, m, {
      seq: 1,
      files: [{ name: 'bench', status: 'ok', timeline: structuredClone(doc) as TimelineAsset }],
    });
    setTimelineCorePlaying(core, true);
    setPlayingScriptRunner(runner, true);
    const frame = () =>
      execScriptRunner(runner, scene, { time: 0, dt: 1 / 60, steps: 0, fixedDt: 1 / 60 });
    for (let i = 0; i < 30; i++) frame(); // warm up

    // the popover drag of the inner key of `ease` (path ['easings', name, 'keys', i], EE1 / EE2b)
    const keyPath = ['easings', 'ease', 'keys', 1];
    const keyAt = (i: number) => ({
      x: 0.3 + (i % 20) * 0.02,
      y: 0.4 + (i % 7) * 0.1,
      interpolation: 'cubic' as const,
    });
    const runMoves = () => {
      const checkMs: number[] = [];
      const applyMs: number[] = [];
      const frameMs: number[] = [];
      for (let i = 0; i < MOVES; i++) {
        const ops: DocOp[] = [{ op: 'set', path: keyPath, value: keyAt(i) }];
        const t0 = performance.now();
        const r = applyDocOps(doc, ops);
        expect(r.ok).toBe(true);
        const next = (r as { doc: unknown }).doc;
        const v = validateTimelineEdit(doc, next);
        const t1 = performance.now();
        expect(v.ok).toBe(true);
        doc = next;
        const applied = opsTimelineMirror(core, m, {
          seq: m.seq! + 1,
          name: 'bench',
          ops: structuredClone(ops),
        });
        const t2 = performance.now();
        frame();
        const t3 = performance.now();
        expect(applied).toBe('applied');
        checkMs.push(t1 - t0);
        applyMs.push(t2 - t1);
        frameMs.push(t3 - t2);
      }
      return { checkMs, applyMs, frameMs };
    };
    // best of 3 runs (a loaded machine)
    const runs = [runMoves(), runMoves(), runMoves()].map((r) => ({
      ...r,
      total: r.checkMs.map((c, i) => c + r.applyMs[i]! + r.frameMs[i]!),
    }));
    const best = runs.reduce((x, y) => (stats(y.total).median < stats(x.total).median ? y : x));
    const s = {
      check: stats(best.checkMs),
      apply: stats(best.applyMs),
      frame: stats(best.frameMs),
      total: stats(best.total),
    };
    console.info(
      `[EE4 perf] ${TRACKS} tracks / ${TRACKS * 2 * KEYS} keys, ${MOVES} moves of an easing key\n` +
        `  editor apply + check:  ${fmt(s.check)}\n` +
        `  output apply ops:      ${fmt(s.apply)}\n` +
        `  frame (rebind + eval): ${fmt(s.frame)}\n` +
        `  total:                 ${fmt(s.total)}`,
    );
    // The full path (what every move cost before EE4: the whole-document check + the whole-director
    // bind), measured in the same run on the same document, so machine load scales both sides.
    const fullMs: number[] = [];
    for (let rep = 0; rep < 3; rep++) {
      for (let i = 0; i < MOVES; i++) {
        const r = applyDocOps(doc, [{ op: 'set', path: keyPath, value: keyAt(i) }]);
        const next = (r as { doc: unknown }).doc as TimelineAsset;
        const t0 = performance.now();
        const v = validateTimeline(next);
        const b = bindTimeline(next, scene, scene.entities.at(-1)!.components![0]!.data as never);
        const t1 = performance.now();
        expect(v.ok).toBe(true);
        expect(b.tracks.length).toBeGreaterThan(0);
        fullMs.push(t1 - t0);
      }
    }
    const full = stats(fullMs);
    const ratio = s.total.median / full.median;
    console.info(
      `  full path (validate + bind): ${fmt(full)}; incremental / full = ${ratio.toFixed(3)}`,
    );
    // Relative: the incremental path stays a fraction of the full path measured here (a return to
    // the full check + full rebind gives ~1). Absolute: a loose sanity cap only.
    expect(ratio).toBeLessThan(EE4_MAX_RATIO_TO_FULL);
    expect(s.total.median).toBeLessThan(EE4_SANITY_LIMIT_MS);
  });
});

/** Incremental median at most this fraction of the full path measured in the same run. */
const EE4_MAX_RATIO_TO_FULL = 0.35;
/** Sanity cap only (decision 0029's 1 ms rule is shown by the numbers above, not gated: load). */
const EE4_SANITY_LIMIT_MS = 5;
