// EE4 (f2-w2-draft EE "Performance"): an edit of custom easing key data (same easing names) rebinds
// only the tracks that reference a changed easing; the result evaluates exactly like a full
// `bindTimeline` of the new asset (key eases, clip ease in / out, LS speed / loop clips). A rename,
// delete or new easing still takes the full bind.
import { describe, expect, it } from 'vitest';
import {
  applyDocOps,
  bindTimeline,
  createTimelineOutput,
  evalBoundTimeline,
  validateTimeline,
  type BoundTimeline,
  type DocOp,
  type TimelineAsset,
} from '@render-riff/timeline';
import type { Scene } from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import { rebindTimelineTracks } from './timeline-core';

const DIRECTOR: { bindings?: unknown; [k: string]: unknown } = {
  timeline: 'tl',
  playOnAwake: true,
  wrap: 'loop',
};

function scene(): Scene {
  return {
    version: 7,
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

const key = (tick: number, value: number, ease?: string) =>
  ease
    ? { tick, value, interpolation: 'ease' as const, ease }
    : { tick, value, interpolation: 'linear' as const };

const easing = (y: number) => ({
  keys: [
    { x: 0, y: 0, interpolation: 'cubic' },
    { x: 0.4, y, interpolation: 'cubic' },
    { x: 1, y: 1, interpolation: 'linear' },
  ],
});

/** Tracks using `a`, `b`, both or neither; key eases, clip ease in / out, speed and loop clips. */
function asset(): TimelineAsset {
  return {
    format: 'render-riff.timeline',
    version: 1,
    tickResolution: 1000,
    displayRate: { num: 10, den: 1 },
    evaluation: 'subFrame',
    duration: 4000,
    easings: { a: easing(0.8), b: easing(1.3) },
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
            speed: 1.5,
            curves: [
              {
                property: 'transform.t',
                channel: 0,
                keys: [key(0, 0, 'custom:a'), key(1000, 5, 'custom:a'), key(2000, 0)],
              },
            ],
          },
          {
            id: 'c2',
            start: 2000,
            duration: 2000,
            speed: 0.5,
            loop: { ticks: 400 },
            easeIn: { ticks: 500, ease: 'custom:a' },
            preExtrapolation: 'none',
            curves: [
              { property: 'transform.t', channel: 0, keys: [key(0, 7, 'custom:b'), key(400, 9)] },
            ],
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
                property: 'intensity',
                keys: [key(0, 2, 'custom:b'), key(4000, 4)],
              },
            ],
          },
        ],
      },
      {
        id: 'bloom',
        kind: 'param',
        param: 'post.bloom.intensity',
        clips: [
          {
            id: 'p1',
            start: 0,
            duration: 4000,
            loop: { ticks: 1000 },
            easeOut: { ticks: 1000, ease: 'custom:a' },
            curves: [{ keys: [key(0, 0), key(1000, 1)] }],
          },
        ],
      },
      {
        id: 'plain',
        kind: 'property',
        binding: 'Cam',
        clips: [
          {
            id: 'k1',
            start: 0,
            duration: 4000,
            easeIn: { ticks: 1000, ease: 'quadOut' },
            preExtrapolation: 'none',
            curves: [{ property: 'transform.t', channel: 1, keys: [key(0, 0), key(4000, 1)] }],
          },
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
  } as unknown as TimelineAsset;
}

const edit = (a: TimelineAsset, ops: DocOp[]): TimelineAsset => {
  const r = applyDocOps(a, ops, { trusted: true });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.doc as TimelineAsset;
};

/** The bound timeline with its functions (bound easings are new closures per bind) left out. */
const shape = (b: BoundTimeline): unknown =>
  JSON.parse(JSON.stringify(b, (_k, v: unknown) => (typeof v === 'function' ? 'fn' : v)));

/** Every field / activation output at ticks across the timeline (and a bit past its end). */
function samples(b: BoundTimeline): unknown[] {
  const out = createTimelineOutput(b);
  const rows: unknown[] = [];
  for (let T = 0; T <= 4200; T += 13) {
    evalBoundTimeline(b, T, out);
    rows.push([
      T,
      out.fields.map((f) => [[...f.numbers], [...f.weights], [...f.written], [...f.values]]),
      out.activations.map((a) => a.enabled),
    ]);
  }
  return rows;
}

const setY = (name: string, y: number): DocOp => ({
  op: 'set',
  path: ['easings', name, 'keys', 1, 'y'],
  value: y,
});

describe('EE4: an easing key edit rebinds only the tracks that use the easing', () => {
  it('the fixture is a valid timeline', () => {
    const v = validateTimeline(asset());
    expect(v.ok ? [] : v.errors).toEqual([]);
  });

  const cases: [string, DocOp[], string[]][] = [
    ['easing a', [setY('a', 0.2)], ['move', 'bloom']],
    ['easing b', [setY('b', -0.3)], ['move', 'lamp']],
    ['both easings', [setY('a', 1.6), setY('b', 0.5)], ['move', 'lamp', 'bloom']],
    [
      'a key added to a',
      [
        {
          op: 'insert',
          path: ['easings', 'a', 'keys'],
          index: 2,
          value: { x: 0.7, y: 0.1, interpolation: 'linear' },
        },
      ],
      ['move', 'bloom'],
    ],
    [
      'an easing key and a track key',
      [
        setY('b', 0.9),
        {
          op: 'set',
          path: ['tracks', 'plain', 'clips', 'k1', 'curves', 0, 'keys', 1, 'value'],
          value: 3,
        },
      ],
      ['move', 'lamp', 'plain'],
    ],
  ];

  for (const [what, ops, rebound] of cases)
    it(`${what}: evaluates like a full bind; only ${rebound.join(', ')} rebound`, () => {
      const s = scene();
      const a0 = asset();
      const b0 = bindTimeline(a0, s, DIRECTOR);
      const a1 = edit(a0, ops);
      expect(validateTimeline(a1).ok).toBe(true);
      const b1 = rebindTimelineTracks(b0, a0, a1, s, DIRECTOR);
      expect(b1).not.toBeNull();
      const full = bindTimeline(a1, s, DIRECTOR);
      expect(shape(b1!)).toEqual(shape(full));
      expect(samples(b1!)).toEqual(samples(full));
      // the edit changes the output (the comparison is not vacuous)
      expect(samples(b1!)).not.toEqual(samples(b0));
      expect(b1!.fields).toBe(b0.fields);
      for (let i = 0; i < b0.tracks.length; i++) {
        const id = b0.tracks[i]!.id;
        if (rebound.includes(id)) expect(b1!.tracks[i], id).not.toBe(b0.tracks[i]);
        else expect(b1!.tracks[i], id).toBe(b0.tracks[i]);
      }
    });

  const fullBind: [string, DocOp[]][] = [
    ['a rename', [{ op: 'set', path: ['easings'], value: { a: easing(0.8), c: easing(1.3) } }]],
    ['a delete', [{ op: 'remove', path: ['easings', 'b'] }]],
    ['a new easing', [{ op: 'set', path: ['easings', 'n'], value: easing(0.5) }]],
    ['easings removed', [{ op: 'remove', path: ['easings'] }]],
  ];
  for (const [what, ops] of fullBind)
    it(`${what}: the full bind`, () => {
      const s = scene();
      const a0 = asset();
      const b0 = bindTimeline(a0, s, DIRECTOR);
      expect(rebindTimelineTracks(b0, a0, edit(a0, ops), s, DIRECTOR)).toBeNull();
    });
});
