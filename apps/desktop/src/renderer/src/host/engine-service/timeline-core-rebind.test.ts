// CE-perf (decision 0033 D15, tech-debt 2026-12-13): an edit that changes some tracks of the bound
// asset rebinds only those tracks; the result equals a full `bindTimeline` of the new asset, and
// any change that could move the field layout or the warnings falls back to the full bind.
import { describe, expect, it } from 'vitest';
import { applyDocOps, bindTimeline, type DocOp, type TimelineAsset } from '@render-riff/timeline';
import {
  createModuleRegistry,
  createScriptRunner,
  effectiveScriptRunner,
  execScriptRunner,
  setPlayingScriptRunner,
  setTimelineEvaluatorScriptRunner,
  type Scene,
} from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import {
  createTimelineCore,
  evaluateTimelineCore,
  mainTimelineDirector,
  rebindTimelineTracks,
  setTimelineCorePlaying,
  setTimelineSnapshot,
} from './timeline-core';

const DIRECTOR: { bindings?: unknown; [k: string]: unknown } = {
  timeline: 'tl',
  playOnAwake: true,
  wrap: 'loop',
};

function scene(): Scene {
  return {
    version: 8,
    entities: [
      testEntity({ id: 'cube', name: 'Cube', transform: { t: [1, 2, 3] } }),
      testEntity({
        id: 'lamp',
        name: 'Lamp',
        components: [{ id: 'L1', type: 'light', data: { color: [1, 1, 1], intensity: 1 } }],
      }),
      testEntity({ id: 'cam', name: 'Cam' }),
      testEntity({
        id: 'dir',
        name: 'Director',
        components: [{ id: 'd', type: 'timelineDirector', data: DIRECTOR }],
      }),
    ],
  } as Scene;
}

const lin = (tick: number, value: number) => ({ tick, value, interpolation: 'linear' as const });

/** Every bound track kind: property (tuple + component), non-number, param, activation, event. */
function asset(): TimelineAsset {
  return {
    format: 'render-riff.timeline',
    version: 1,
    tickResolution: 1000,
    displayRate: { num: 10, den: 1 },
    evaluation: 'subFrame',
    duration: 4000,
    tracks: [
      {
        id: 'move',
        kind: 'property',
        binding: 'Cube',
        clips: [
          {
            id: 'c1',
            start: 0,
            duration: 2000,
            curves: [
              {
                property: 'transform.t',
                channel: 0,
                keys: [lin(0, 0), lin(1000, 5), lin(2000, 0)],
              },
              { property: 'transform.t', channel: 1, keys: [lin(0, 1), lin(2000, 3)] },
            ],
          },
          {
            id: 'c2',
            start: 2000,
            duration: 2000,
            easeIn: { ticks: 500, ease: 'quadOut' },
            curves: [{ property: 'transform.t', channel: 0, keys: [lin(0, 7), lin(2000, 9)] }],
          },
        ],
      },
      {
        id: 'lamp',
        kind: 'property',
        binding: 'Lamp',
        clips: [
          {
            id: 'l1',
            start: 0,
            duration: 4000,
            curves: [
              {
                component: 'light',
                property: 'color',
                channel: 2,
                keys: [lin(0, 0), lin(4000, 1)],
              },
              { component: 'light', property: 'intensity', keys: [lin(0, 2), lin(4000, 4)] },
            ],
          },
        ],
      },
      {
        id: 'bloom',
        kind: 'param',
        param: 'post.bloom.intensity',
        clips: [
          { id: 'p1', start: 0, duration: 4000, curves: [{ keys: [lin(0, 0), lin(4000, 1)] }] },
        ],
      },
      {
        id: 'show',
        kind: 'activation',
        binding: 'Cam',
        clips: [{ id: 'a1', start: 1000, duration: 1000 }],
      },
      {
        id: 'cues',
        kind: 'event',
        binding: 'Director',
        markers: [{ id: 'm1', tick: 0, event: 'start' }],
      },
    ],
  } as TimelineAsset;
}

const edit = (a: TimelineAsset, ops: DocOp[]): TimelineAsset => {
  const r = applyDocOps(a, ops, { trusted: true });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.doc as TimelineAsset;
};

const keysOf = (track: string, clip: string, curve: number) =>
  ['tracks', track, 'clips', clip, 'curves', curve, 'keys'] as (string | number)[];

describe('CE-perf: per-changed-track rebind', () => {
  const sameShape: [string, DocOp[]][] = [
    ['a key value', [{ op: 'set', path: [...keysOf('move', 'c1', 0), 1, 'value'], value: 8 }]],
    [
      'a key dragged across another (remove + insert)',
      [
        { op: 'remove', path: [...keysOf('move', 'c1', 0), 1] },
        { op: 'insert', path: keysOf('move', 'c1', 0), index: 2, value: lin(2000, 6) },
      ],
    ],
    [
      'a key inserted',
      [{ op: 'insert', path: keysOf('lamp', 'l1', 1), index: 1, value: lin(1000, 9) }],
    ],
    [
      'a clip moved',
      [{ op: 'set', path: ['tracks', 'move', 'clips', 'c2', 'start'], value: 2500 }],
    ],
    [
      'a clip ease',
      [
        {
          op: 'set',
          path: ['tracks', 'move', 'clips', 'c2', 'easeIn'],
          value: { ticks: 900, ease: 'linear' },
        },
      ],
    ],
    ['a param key', [{ op: 'set', path: [...keysOf('bloom', 'p1', 0), 0, 'value'], value: 0.5 }]],
    [
      'an activation clip',
      [{ op: 'set', path: ['tracks', 'show', 'clips', 'a1', 'start'], value: 1500 }],
    ],
    [
      'an event marker',
      [{ op: 'set', path: ['tracks', 'cues', 'markers', 'm1', 'tick'], value: 100 }],
    ],
    [
      'two tracks at once',
      [
        { op: 'set', path: [...keysOf('move', 'c1', 1), 0, 'value'], value: -1 },
        { op: 'set', path: [...keysOf('lamp', 'l1', 0), 1, 'value'], value: 0.2 },
      ],
    ],
    ['the duration', [{ op: 'set', path: ['duration'], value: 5000 }]],
  ];

  for (const [what, ops] of sameShape)
    it(`${what}: equals a full rebind; unchanged tracks keep their bound track`, () => {
      const s = scene();
      const a0 = asset();
      const b0 = bindTimeline(a0, s, DIRECTOR);
      const a1 = edit(a0, ops);
      const b1 = rebindTimelineTracks(b0, a0, a1, s, DIRECTOR);
      expect(b1).not.toBeNull();
      expect(b1).toEqual(bindTimeline(a1, s, DIRECTOR));
      expect(b1!.fields).toBe(b0.fields);
      for (let i = 0; i < b0.tracks.length; i++) {
        const id = b0.tracks[i]!.id;
        const src = a1.tracks.find((t) => t.id === id);
        const prevSrc = a0.tracks.find((t) => t.id === id);
        if (src === prevSrc) expect(b1!.tracks[i]).toBe(b0.tracks[i]);
        else expect(b1!.tracks[i]).not.toBe(b0.tracks[i]);
      }
    });

  const otherShape: [string, DocOp[]][] = [
    [
      'a curve added',
      [
        {
          op: 'insert',
          path: ['tracks', 'move', 'clips', 'c2', 'curves'],
          index: 1,
          value: { property: 'transform.t', channel: 2, keys: [lin(0, 1)] },
        },
      ],
    ],
    [
      'a channel changed',
      [{ op: 'set', path: ['tracks', 'move', 'clips', 'c2', 'curves', 0, 'channel'], value: 2 }],
    ],
    ['a clip removed', [{ op: 'remove', path: ['tracks', 'move', 'clips', 'c2'] }]],
    ['a track removed', [{ op: 'remove', path: ['tracks', 'show'] }]],
    ['a binding changed', [{ op: 'set', path: ['tracks', 'move', 'binding'], value: 'Lamp' }]],
    [
      'a param changed',
      [{ op: 'set', path: ['tracks', 'bloom', 'param'], value: 'post.bloom.radius' }],
    ],
    ['liveOverride', [{ op: 'set', path: ['tracks', 'bloom', 'liveOverride'], value: true }]],
    ['the tick resolution', [{ op: 'set', path: ['tickResolution'], value: 2000 }]],
    ['the evaluation', [{ op: 'set', path: ['evaluation'], value: 'frameLocked' }]],
    // EE4: an edit of easing key data rebinds per track (timeline-core-easing-rebind.test.ts);
    // a new easing name (as a rename / delete) can change references: the full bind
    [
      'a new easing',
      [
        {
          op: 'set',
          path: ['easings'],
          value: {
            e: {
              keys: [
                { x: 0, y: 0, interpolation: 'linear' },
                { x: 1, y: 1, interpolation: 'linear' },
              ],
            },
          },
        },
      ],
    ],
    ['a number curve made empty', [{ op: 'set', path: keysOf('move', 'c1', 1), value: [] }]],
  ];

  for (const [what, ops] of otherShape)
    it(`${what}: no per-track rebind (the full bind runs)`, () => {
      const s = scene();
      const a0 = asset();
      const b0 = bindTimeline(a0, s, DIRECTOR);
      expect(rebindTimelineTracks(b0, a0, edit(a0, ops), s, DIRECTOR)).toBeNull();
    });

  it('a changed track that now warns falls back to the full bind', () => {
    const s = scene();
    const a0 = asset();
    a0.tracks.push({
      id: 'look',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'k1',
          start: 0,
          duration: 1000,
          curves: [
            {
              component: 'light',
              property: 'enabled',
              keys: [{ tick: 0, value: true, interpolation: 'constant' }],
            },
          ],
        },
      ],
    } as TimelineAsset['tracks'][number]);
    const b0 = bindTimeline(a0, s, DIRECTOR);
    expect(b0.warnings.length).toBeGreaterThan(0);
    const a1 = edit(a0, [
      { op: 'set', path: ['tracks', 'look', 'clips', 'k1', 'start'], value: 10 },
    ]);
    expect(rebindTimelineTracks(b0, a0, a1, s, DIRECTOR)).toBeNull();
  });

  // RC3 L6: the shapes whose bind carries warnings. A rebind that is not null must equal the full
  // bind (warnings included); null (the fallback) is always allowed. A track with a persistent
  // warning (panic param, unresolved binding, missing component) falls back on every edit of it:
  // that costs performance only (the TB3 bench pins the p95 of the cases without one).
  type Track = TimelineAsset['tracks'][number];
  const warnShapes: [string, Track[], [DocOp[], boolean][]][] = [
    [
      'overlapping tracks (two write Cube transform.t channel 0)',
      [
        {
          id: 'move2',
          kind: 'property',
          binding: 'Cube',
          clips: [
            {
              id: 'm2',
              start: 0,
              duration: 2000,
              curves: [{ property: 'transform.t', channel: 0, keys: [lin(0, 4), lin(2000, 5)] }],
            },
          ],
        } as Track,
      ],
      [
        [[{ op: 'set', path: [...keysOf('move2', 'm2', 0), 1, 'value'], value: 9 }], false],
        [[{ op: 'set', path: [...keysOf('move', 'c1', 0), 1, 'value'], value: 9 }], false],
      ],
    ],
    [
      'a duplicate activation binding',
      [
        {
          id: 'show2',
          kind: 'activation',
          binding: 'Cam',
          clips: [{ id: 'a2', start: 2500, duration: 500 }],
        } as Track,
      ],
      [
        [[{ op: 'set', path: ['tracks', 'show2', 'clips', 'a2', 'start'], value: 2600 }], false],
        [[{ op: 'set', path: ['tracks', 'show', 'clips', 'a1', 'start'], value: 1500 }], false],
      ],
    ],
    [
      'a tuple mismatch (light.color with and without a channel)',
      [
        {
          id: 'flat',
          kind: 'property',
          binding: 'Lamp',
          clips: [
            {
              id: 'f1',
              start: 0,
              duration: 1000,
              curves: [{ component: 'light', property: 'color', keys: [lin(0, 1), lin(1000, 2)] }],
            },
          ],
        } as Track,
      ],
      [
        [[{ op: 'set', path: [...keysOf('flat', 'f1', 0), 1, 'value'], value: 3 }], true],
        [[{ op: 'set', path: [...keysOf('lamp', 'l1', 1), 1, 'value'], value: 3 }], false],
      ],
    ],
    [
      'a non-number curve with a {binding} key value (unresolved, then edited)',
      [
        {
          id: 'toggle',
          kind: 'property',
          binding: 'Lamp',
          clips: [
            {
              id: 't1',
              start: 0,
              duration: 1000,
              curves: [
                {
                  component: 'light',
                  property: 'enabled',
                  keys: [{ tick: 0, value: { binding: 'Nowhere' }, interpolation: 'constant' }],
                },
              ],
            },
          ],
        } as unknown as Track,
      ],
      [
        [
          [
            {
              op: 'set',
              path: [...keysOf('toggle', 't1', 0), 0, 'value'],
              value: { binding: 'Cam' },
            },
          ],
          true,
        ],
        [[{ op: 'set', path: [...keysOf('move', 'c1', 0), 1, 'value'], value: 9 }], false],
      ],
    ],
  ];

  for (const [what, extra, edits] of warnShapes)
    for (const [i, [ops, fallsBack]] of edits.entries())
      it(`${what}, edit #${i + 1}: the rebind is the full bind or the fallback`, () => {
        const s = scene();
        const a0 = asset();
        a0.tracks.push(...extra);
        const b0 = bindTimeline(a0, s, DIRECTOR);
        expect(b0.warnings.length, 'the shape must carry a warning').toBeGreaterThan(0);
        const a1 = edit(a0, ops);
        const b1 = rebindTimelineTracks(b0, a0, a1, s, DIRECTOR);
        if (b1 !== null) expect(b1).toEqual(bindTimeline(a1, s, DIRECTOR));
        // an edit of the track that carries the warning falls back; the others rebind per track
        expect(b1 === null).toBe(fallsBack);
      });

  it('in the core: a drag rebinds per track and the scene shows what a fresh core shows', () => {
    const s = scene();
    const make = (a: TimelineAsset) => {
      const runner = createScriptRunner({ registry: createModuleRegistry() });
      const core = createTimelineCore(runner.timelineStack, () => {});
      setTimelineSnapshot(core, { seq: 1, timelines: [{ name: 'tl', status: 'ok', timeline: a }] });
      setTimelineEvaluatorScriptRunner(runner, (_c, f) => {
        const clock = evaluateTimelineCore(core, s, f.dt, null);
        return clock ? { clock } : null;
      });
      setTimelineCorePlaying(core, true);
      setPlayingScriptRunner(runner, true);
      const run = () => execScriptRunner(runner, s, { time: 0, dt: 0.25, steps: 0, fixedDt: 0.25 });
      return { core, runner, run };
    };
    let a = asset();
    const live = make(a);
    for (let i = 0; i < 12; i++) {
      live.run();
      const before = mainTimelineDirector(live.core)!.bound!;
      a = edit(a, [{ op: 'set', path: [...keysOf('move', 'c1', 0), 1, 'value'], value: i }]);
      setTimelineSnapshot(live.core, {
        seq: i + 2,
        timelines: [{ name: 'tl', status: 'ok', timeline: a }],
      });
      live.run();
      const after = mainTimelineDirector(live.core)!.bound!;
      expect(after.fields).toBe(before.fields); // per-track: the layer kept its slots
      expect(after.tracks[1]).toBe(before.tracks[1]);
      // a fresh core at the same tick shows the same effective scene
      const fresh = make(a);
      for (let k = 0; k <= i * 2 + 1; k++) fresh.run();
      expect(effectiveScriptRunner(live.runner, s)).toEqual(effectiveScriptRunner(fresh.runner, s));
    }
  });
});
