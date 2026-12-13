import { describe, expect, it } from 'vitest';
import type { Entity, Scene } from '@render-riff/scene';
import {
  createBindingResolver,
  createTimelineAsset,
  type TimelineAsset,
  type TimelineKey,
} from '@render-riff/timeline';
import {
  buildFieldTrackIndex,
  markerState,
  type FieldTrackIndexInput,
  type MarkerEnv,
  type MarkerField,
} from './key-field';

/**
 * TBK1 bench (decision 0032 §3): index build <= 1 ms, state per row <= 10 µs, at 50 tracks /
 * 10 000 keys. Track i holds field `c<i>/v` (3 channels, 67 keys each, 4 clips); 30 marker rows.
 */

const cam = {
  id: 'e1',
  name: 'Cam',
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
  components: [],
} as unknown as Entity;
const scene = { entities: [cam] } as unknown as Scene;

function bigAsset(): TimelineAsset {
  const a = createTimelineAsset(240_000);
  for (let t = 0; t < 50; t++) {
    const clips = [];
    for (let c = 0; c < 4; c++) {
      const curves = [0, 1, 2].map((channel) => {
        const keys: TimelineKey[] = [];
        const n = c === 3 ? 16 : 17;
        for (let i = 0; i < n; i++) keys.push({ tick: i * 800, value: i, interpolation: 'cubic' });
        return { component: `c${t}`, property: 'v', channel, keys };
      });
      clips.push({ id: `t${t}c${c}`, start: c * 60_000, duration: 50_000, curves });
    }
    a.tracks.push({ id: `t${t}`, kind: 'property', binding: 'Cam', clips });
  }
  return a;
}

const rows: MarkerField[] = Array.from({ length: 30 }, (_, i) => ({
  kind: 'path',
  key: `c${i}/v`,
  field: { base: { component: `c${i}`, property: 'v' }, channels: 3, prop: 'v' },
  channels: 3,
}));
const env: MarkerEnv = {
  file: 'ok',
  outputLinked: true,
  directorProblem: null,
  clockRunning: false,
};

const median = (f: () => void, runs: number): number => {
  for (let i = 0; i < 20; i++) f();
  const times = Array.from({ length: runs }, () => {
    const t0 = performance.now();
    f();
    return performance.now() - t0;
  }).sort((x, y) => x - y);
  return times[runs >> 1]!;
};

describe('bench (0032 §3)', () => {
  const asset = bigAsset();
  const input: FieldTrackIndexInput = {
    asset,
    file: 'main',
    director: 'd1',
    resolver: createBindingResolver(scene, { bindings: {} }),
    entity: cam,
    directors: [],
  };

  it('index build at 50 tracks / 10 000 keys <= 1 ms', () => {
    const keys = asset.tracks.reduce(
      (n, t) =>
        n +
        (t.kind === 'property'
          ? t.clips.reduce((m, c) => m + c.curves.reduce((k, x) => k + x.keys.length, 0), 0)
          : 0),
      0,
    );
    expect(keys).toBeGreaterThanOrEqual(10_000);
    const ms = median(() => buildFieldTrackIndex(input), 101);
    console.log(`TBK1 bench: index build median ${ms.toFixed(3)} ms`);
    expect(ms).toBeLessThanOrEqual(1);
  });

  it('marker state per row <= 10 µs (30 rows, keyed / partial / animated ticks)', () => {
    const index = buildFieldTrackIndex(input);
    const ticks = [60_000 + 800 * 5, 60_000 + 801 * 5, 130_000, 200_000];
    expect(markerState(index, rows[0]!, ticks[0]!, env).state).toBe('keyed');
    expect(markerState(index, rows[0]!, ticks[2]!, env).state).toBe('animated');
    let sink = 0;
    const pass = (): void => {
      for (const tick of ticks)
        for (const row of rows) sink += markerState(index, row, tick, env).token.length;
    };
    const ms = median(pass, 101);
    const perRowUs = (ms * 1000) / (rows.length * ticks.length);
    console.log(
      `TBK1 bench: ${rows.length}-row selector pass ${(ms / ticks.length).toFixed(4)} ms, per row ${perRowUs.toFixed(2)} µs`,
    );
    expect(sink).toBeGreaterThan(0);
    expect(perRowUs).toBeLessThanOrEqual(10);
  });
});
