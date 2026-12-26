import { describe, expect, it } from 'vitest';
import {
  createSceneRegistry,
  registerComponentType,
  type Entity,
  type Scene,
  type ScenePath,
} from '@render-riff/scene';
import {
  applyCheckedDocOps,
  checkTimelineEdit,
  createBindingResolver,
  createTimelineAsset,
  type PropertyClip,
  type PropertyTrack,
  type TimelineAsset,
  type TimelineKey,
} from '@render-riff/timeline';
import {
  applyValid,
  customEaseAsset,
  gestureAsset,
  key,
  retimedAsset,
  TPF,
} from './gesture-fixtures';
import {
  beginRecord,
  changedChannels,
  keyFrameShown,
  laterDirectorConflict,
  MAX_LEFT_EXTENSION_KEYS,
  planTrackClip,
  recordableField,
  recordBinding,
  recordOps,
  type BeginRecordInput,
  type RecordDirector,
  type RecordField,
  type RecordTarget,
} from './record';

/** TBR1 (decision 0031): the pure recorder. */

const X0: ScenePath = ['transform', 't', 0];

const registry = createSceneRegistry();
registerComponentType(registry, {
  id: 'spin',
  label: 'Spin',
  owner: 'project',
  addable: true,
  defaultData: () => ({ speed: 1 }),
  props: [
    { key: 'enabled', kind: 'boolean', label: 'Enabled', default: true },
    { key: 'speed', kind: 'number', label: 'Speed', default: 1 },
    { key: 'tint', kind: 'color', label: 'Tint', default: [1, 1, 1] },
    { key: 'name', kind: 'string', label: 'Name', default: '' },
  ],
});

const entity = (id: string, name: string, components: Entity['components'] = []): Entity =>
  ({
    id,
    name,
    parent: null,
    transform: { t: [1, 2, 3], r: [0, 90, 0], s: [1, 1, 1] },
    components,
  }) as unknown as Entity;

const cam = entity('e1', 'Cam', [
  { id: 'a', type: 'spin', data: { speed: 4, tint: [0.5, 0.25, 1] } },
  { id: 'b', type: 'spin', data: { speed: 9 } },
] as Entity['components']);
const scene = {
  entities: [cam, entity('e2', 'Twin'), entity('e3', 'Twin'), entity('e4', 'Light')],
} as unknown as Scene;

const resolver = (bindings: Record<string, string> = {}) =>
  createBindingResolver(scene, { bindings });

const input = (over: Partial<BeginRecordInput> = {}): BeginRecordInput => {
  const r = over.resolver ?? resolver();
  return {
    file: 'main',
    asset: gestureAsset(),
    director: 'd1',
    resolver: r,
    directors: [{ id: 'd1', enabled: true, file: 'main', asset: null, resolver: r }],
    entity: cam,
    registry,
    path: ['transform', 't'],
    playheadTick: 4000 + 1200,
    kind: 'typed',
    ...over,
  };
};

function begin(over: Partial<BeginRecordInput> = {}): RecordTarget {
  const r = beginRecord(input(over));
  if (!r.ok) throw new Error(r.problem);
  return r.target;
}

function record(
  a: TimelineAsset,
  t: RecordTarget,
  value: number | number[],
  start?: number | number[],
): { doc: TimelineAsset; keys: string[] } {
  const r = recordOps(a, t, { value, ...(start === undefined ? {} : { start }), step: 0.01 });
  if (!r.ok) throw new Error(r.problem);
  return {
    doc: applyValid(a, r.ops),
    keys: r.keys.map((k) => `${k.trackId}/${k.clipId}/${k.curve}@${k.tick}`),
  };
}

const clipOf = (a: TimelineAsset, trackId: string, clipId: string): PropertyClip =>
  (a.tracks.find((t) => t.id === trackId) as PropertyTrack).clips.find((c) => c.id === clipId)!;
const curveKeys = (c: PropertyClip, curve: string): [number, unknown, string][] => {
  const found = c.curves.find(
    (x) => `${'component' in x ? `${x.component}/` : ''}${x.property}:${x.channel ?? ''}` === curve,
  )!;
  return found.keys.map((k) => [k.tick, k.value, k.interpolation]);
};

describe('recordable fields (U8 a, D3, D11)', () => {
  const field = (path: ScenePath) => recordableField(cam, registry, path);
  it('transform and numeric top-level component props, whole or one channel', () => {
    expect(field(['transform', 't'])).toEqual({
      base: { property: 'transform.t' },
      channels: 3,
      prop: 't',
    });
    expect(field(['transform', 'r', 2])).toMatchObject({ channel: 2, prop: 'r' });
    expect(field(['components', 'a', 'data', 'speed'])).toEqual({
      base: { component: 'spin', property: 'speed' },
      channels: 0,
      prop: 'speed',
    });
    expect(field(['components', 'b', 'data', 'tint', 1])).toEqual({
      base: { component: 'spin#1', property: 'tint' },
      channels: 3,
      channel: 1,
      prop: 'tint',
    });
  });

  it('M1c: the material values of a mesh, stored or not; other nested data does not record', () => {
    const cube = entity('m', 'Cube', [{ id: 'm1', type: 'mesh', data: { kind: 'cube' } }]);
    const mesh = (...path: (string | number)[]) =>
      recordableField(cube, registry, ['components', 'm1', 'data', ...path]);
    expect(mesh('params', 'roughness')).toEqual({
      base: { component: 'mesh', property: 'params.roughness' },
      channels: 0,
      prop: 'roughness',
    });
    expect(mesh('params', 'emissive', 2)).toMatchObject({ channels: 3, channel: 2 });
    expect(mesh('color')).toMatchObject({ channels: 3, prop: 'color' });
    for (const p of [['params'], ['params', 'nope'], ['params', 'roughness', 0], ['kind']])
      expect(mesh(...p)).toHaveProperty('problem');
  });

  it('M4S: the same of an SDF object, with a material or without', () => {
    for (const more of [{}, { material: 'gold' }]) {
      const data = { map: 'm.glsl', size: [1, 1, 1], ...more };
      const e = entity('s', 'Ball', [{ id: 's1', type: 'sdf', data }]);
      const at = (...path: (string | number)[]) =>
        recordableField(e, registry, ['components', 's1', 'data', ...path]);
      expect(at('params', 'metallic')).toEqual({
        base: { component: 'sdf', property: 'params.metallic' },
        channels: 0,
        prop: 'metallic',
      });
      expect(at('color')).toMatchObject({ channels: 3, prop: 'color' });
      for (const p of [['params', 'nope'], ['material'], ['map']])
        expect(at(...p)).toHaveProperty('problem');
    }
  });

  it('refuses enabled, non-numbers, nested props, unknown components and other paths', () => {
    for (const p of [
      ['components', 'a', 'data', 'enabled'],
      ['components', 'a', 'data', 'name'],
      ['components', 'a', 'data', 'speed', 0],
      ['components', 'a', 'data', 'tint', 'x'],
      ['components', 'zz', 'data', 'speed'],
      ['components', 'a', 'data', 'nope'],
      ['transform', 'q'],
      ['transform', 't', 3],
      ['name'],
    ] as ScenePath[])
      expect(field(p)).toHaveProperty('problem');
  });
});

describe('binding (D15 / D22) and the winning track (D23)', () => {
  const tBase = { property: 'transform.t' as const };
  it('(1) an existing track of the field that resolves to the entity, the later one winning', () => {
    const a = gestureAsset();
    expect(recordBinding(a, resolver(), cam, tBase)).toEqual({ binding: 'Cam', trackId: 'mv' });
    a.tracks.push({ ...(a.tracks[0] as PropertyTrack), id: 'mv2', binding: 'Hero' });
    expect(recordBinding(a, resolver({ Hero: 'e1' }), cam, tBase)).toEqual({
      binding: 'Hero',
      trackId: 'mv2',
    });
    // a track whose binding resolves elsewhere is not the entity's
    expect(recordBinding(a, resolver({ Hero: 'e4' }), cam, tBase)).toEqual({
      binding: 'Cam',
      trackId: 'mv',
    });
  });

  it('(2) the first table key resolving to the entity, (3) else the name', () => {
    const a = gestureAsset();
    const r = { property: 'transform.r' as const };
    expect(recordBinding(a, resolver({ X: 'e4', Hero: 'e1', Hero2: 'e1' }), cam, r)).toEqual({
      binding: 'Hero',
      trackId: null,
    });
    expect(recordBinding(a, resolver(), cam, r)).toEqual({ binding: 'Cam', trackId: null });
  });

  it('(4) refused with the resolver text: a shared name, or the name bound to another entity', () => {
    const a = gestureAsset();
    const twin = scene.entities[1]!;
    const shared = recordBinding(a, resolver(), twin, tBase);
    expect(shared).toEqual({
      problem: expect.stringMatching(/several entities are named "Twin".*make the name unique/),
    });
    const other = recordBinding(a, resolver({ Cam: 'e4' }), cam, { property: 'transform.r' });
    expect(other).toHaveProperty('problem');
    // D22: no track is made
    expect(beginRecord(input({ entity: twin }))).toMatchObject({ ok: false });
  });
});

describe('later directors (D23)', () => {
  const tBase = { property: 'transform.t' as const };
  const dir = (id: string, file: string, asset: TimelineAsset | null, enabled = true) =>
    ({ id, enabled, file, asset, resolver: resolver() }) as RecordDirector;
  it('refuses when a later enabled director on another file holds the field of the entity', () => {
    const held = gestureAsset();
    const ds = [dir('d0', 'intro', held), dir('d1', 'main', null), dir('d2', 'outro', held)];
    expect(laterDirectorConflict(ds, 'd1', 'main', 'e1', tBase)).toMatch(/d2.*outro.*track mv/);
    expect(beginRecord(input({ directors: ds }))).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/later director/),
    });
  });

  it('earlier, disabled, same-file directors and other fields / entities do not conflict', () => {
    const held = gestureAsset();
    const ds = [
      dir('d0', 'intro', held),
      dir('d1', 'main', null),
      dir('d2', 'outro', held, false),
      dir('d3', 'main', held),
    ];
    expect(laterDirectorConflict(ds, 'd1', 'main', 'e1', tBase)).toBeNull();
    const ds2 = [dir('d1', 'main', null), dir('d2', 'outro', held)];
    expect(laterDirectorConflict(ds2, 'd1', 'main', 'e1', { property: 'transform.r' })).toBeNull();
    expect(laterDirectorConflict(ds2, 'd1', 'main', 'e4', tBase)).toBeNull();
  });
});

describe('target clip and keys', () => {
  it('B2-1: inside a clip the changed channel plus the channels with a curve are keyed (U4)', () => {
    const t = begin();
    expect(t.clip).toEqual({ kind: 'clip', trackId: 'mv', clipId: 'c1' });
    // gizmo-style whole triple: only x changed; y has a curve in c1 so it is keyed too; z not
    const r = record(gestureAsset(), t, [9, 2, 3], [1, 2, 3]);
    expect(r.keys).toEqual(['mv/c1/transform.t:0@1200', 'mv/c1/transform.t:1@1200']);
    const c = clipOf(r.doc, 'mv', 'c1');
    expect(curveKeys(c, 'transform.t:0').find((k) => k[0] === 1200)).toEqual([1200, 9, 'linear']);
    expect(curveKeys(c, 'transform.t:1')).toEqual([
      [400, 5, 'linear'],
      [1200, 2, 'linear'],
    ]);
    expect(c.curves.some((x) => x.channel === 2)).toBe(false);
  });

  it('U4: a one-channel write keys the other curved channels at their own value', () => {
    const t = begin({ path: ['transform', 't', 0] });
    const r = record(gestureAsset(), t, 9);
    expect(r.keys).toEqual(['mv/c1/transform.t:0@1200', 'mv/c1/transform.t:1@1200']);
    expect(curveKeys(clipOf(r.doc, 'mv', 'c1'), 'transform.t:1')[1]).toEqual([1200, 5, 'linear']);
  });

  it('U4: a change below half a display step keys nothing', () => {
    const t = begin();
    const r = recordOps(gestureAsset(), t, { value: [1.004, 2, 3], start: [1, 2, 3], step: 0.01 });
    expect(r).toEqual({ ok: true, ops: [], keys: [] });
    const field: RecordField = t.field;
    expect(
      changedChannels(field, { value: [1.006, 2, 3.5], start: [1, 2, 3], step: 0.01 }),
    ).toEqual([
      { channel: 0, value: 1.006 },
      { channel: 2, value: 3.5 },
    ]);
  });

  it('D1: the key tick is the shown frame (frameLocked: floor), clamped to the last frame', () => {
    expect(begin({ playheadTick: 4000 + 1390 }).tick).toBe(4000 + 1200);
    const locked = { ...gestureAsset(), evaluation: 'frameLocked' as const };
    expect(begin({ asset: locked, playheadTick: 4000 + 1590 }).tick).toBe(4000 + 1200);
    const short = { ...gestureAsset(), duration: 12_000 };
    expect(begin({ asset: short, playheadTick: 12_000 })).toMatchObject({
      tick: 12_000 - TPF,
      clip: { kind: 'clip', clipId: 'c1' },
    });
  });

  it('U7: after a clip the previous clip grows to playhead + 1 frame (stopping at the next clip)', () => {
    const t = begin({ playheadTick: 14_000, path: X0 });
    expect(t.clip).toEqual({ kind: 'extend-end', trackId: 'mv', clipId: 'c1', duration: 10_400 });
    const r = record(gestureAsset(), t, 7);
    expect(clipOf(r.doc, 'mv', 'c1')).toMatchObject({ start: 4000, duration: 10_400 });
    expect(r.keys).toContain('mv/c1/transform.t:0@10000');
    // UX6 (0035 amendment): nearer the next clip, that one grows to the left instead
    const near = begin({ playheadTick: 19_650, path: X0 });
    expect(near.clip).toMatchObject({ kind: 'extend-start', clipId: 'c2', start: 19_600 });
    record(gestureAsset(), near, 7);
  });

  it('U7: before the first clip the next clip grows to the left; keys move, the ease in goes', () => {
    const a = gestureAsset();
    const t = begin({ playheadTick: 2000, path: X0 });
    expect(t.clip).toEqual({
      kind: 'extend-start',
      trackId: 'mv',
      clipId: 'c1',
      start: 2000,
      duration: 10_000,
      shift: 2000,
    });
    expect(t.easeRemoved).toBe('in');
    const r = record(a, t, 7);
    const c = clipOf(r.doc, 'mv', 'c1');
    expect(c).toMatchObject({ start: 2000, duration: 10_000, easeOut: { ticks: 400 } });
    // 0031 amendment (review spec M2): the extended side's ease is removed in the same ops
    expect(c.easeIn).toBeUndefined();
    expect(curveKeys(c, 'transform.t:0').map((k) => k[0])).toEqual([0, 2000, 2400, 2800, 10_000]);
    expect(curveKeys(c, 'transform.t:0')[0]).toEqual([0, 7, 'linear']);
    // y: keyed at its own (held) value; the light curve is another field: shifted, not keyed
    expect(curveKeys(c, 'transform.t:1')).toEqual([
      [0, 5, 'linear'],
      [2400, 5, 'linear'],
    ]);
    expect(curveKeys(c, 'light/intensity:')).toEqual([[2000, 1, 'linear']]);
    // absolute times of the old keys did not change
    expect(c.start + 2400).toBe(4000 + 400);
  });

  it('U7: a next clip with too many keys gets a new clip in the gap instead', () => {
    const a = gestureAsset();
    const c1 = clipOf(a, 'mv', 'c1');
    const many: TimelineKey[] = [];
    for (let i = 0; i <= MAX_LEFT_EXTENSION_KEYS; i++) many.push(key(i * 2, i));
    c1.curves[0] = { property: 'transform.t', channel: 0, keys: many };
    const t = begin({ asset: a, playheadTick: 2000, path: X0 });
    expect(t.clip).toEqual({
      kind: 'new-clip',
      trackId: 'mv',
      clipId: 'mv.clip',
      index: 0,
      start: 0,
      duration: 4000,
    });
    const r = record(a, t, 7);
    const gap = clipOf(r.doc, 'mv', 'mv.clip');
    expect(gap.curves).toEqual([
      {
        property: 'transform.t',
        channel: 0,
        keys: [{ tick: 2000, value: 7, interpolation: 'cubic' }],
      },
    ]);
    expect(clipOf(r.doc, 'mv', 'c1').start).toBe(4000);
  });

  it('B2-3 / U5 / D3 / U6: a field with no track gets a new track + clip [0, duration), one key', () => {
    const t = begin({ path: ['components', 'a', 'data', 'speed'], playheadTick: 50_000 });
    expect(t.clip).toEqual({ kind: 'new-track', trackId: 'Cam.speed', clipId: 'Cam.speed.clip' });
    const a = gestureAsset();
    const r = record(a, t, 6, 4);
    const track = r.doc.tracks.at(-1) as PropertyTrack;
    expect(track).toMatchObject({ id: 'Cam.speed', binding: 'Cam' });
    expect(track.clips).toEqual([
      {
        id: 'Cam.speed.clip',
        start: 0,
        duration: a.duration,
        curves: [
          {
            component: 'spin',
            property: 'speed',
            keys: [{ tick: 50_000, value: 6, interpolation: 'cubic' }],
          },
        ],
      },
    ]);
    expect(r.keys).toEqual(['Cam.speed/Cam.speed.clip/spin/speed:@50000']);
    // nothing changed yet (first drag move): no track
    expect(recordOps(a, t, { value: 4, start: 4, step: 0.01 })).toEqual({
      ok: true,
      ops: [],
      keys: [],
    });
  });

  it('U5: a new tuple track holds only the changed channels; the binding follows D15 (2)', () => {
    const t = begin({ path: ['transform', 'r'], resolver: resolver({ Hero: 'e1' }) });
    expect(t).toMatchObject({ binding: 'Hero', clip: { trackId: 'Hero.r' } });
    const r = record(gestureAsset(), t, [0, 120, 0], [0, 90, 0]);
    expect(r.keys).toEqual(['Hero.r/Hero.r.clip/transform.r:1@5200']);
  });

  it('a track without clips gets a + Clip sized clip at the tick (UX6, 0035 amendment)', () => {
    const a = gestureAsset();
    const empty: PropertyTrack = { id: 'empty', kind: 'property', binding: 'Cam', clips: [] };
    expect(planTrackClip(a, empty, 2000, TPF)).toEqual({
      kind: 'new-clip',
      trackId: 'empty',
      clipId: 'empty.clip',
      index: 0,
      start: 2000,
      duration: 2 * a.tickResolution,
    });
  });
});

describe('clip ease (D4)', () => {
  it('a drag inside the ease is refused, a typed value is keyed', () => {
    // c1 eases in over 800 ticks from 4000
    expect(beginRecord(input({ playheadTick: 4400, kind: 'drag' }))).toEqual({
      ok: false,
      problem: "inside the clip's ease; move the playhead",
    });
    const typed = begin({ playheadTick: 4400 });
    expect(typed.easeWeight).toBeLessThan(1);
    expect(begin({ playheadTick: 4800, kind: 'drag' }).easeWeight).toBe(1);
  });

  it('a U7 extension removes the ease on the extended side: a drag records (review spec M2)', () => {
    // left: c1's easeIn would start at the new start (weight 0) -> removed, weight 1
    const left = begin({ playheadTick: 2000, kind: 'drag', path: X0 });
    expect(left).toMatchObject({ easeWeight: 1, easeRemoved: 'in' });
    // right: c1's easeOut would end at the new end (weight < 1 at end - tpf) -> removed
    const right = begin({ playheadTick: 14_000, kind: 'drag', path: X0 });
    expect(right).toMatchObject({ easeWeight: 1, easeRemoved: 'out' });
    const a = gestureAsset();
    const r = recordOps(a, right, { value: 7, step: 0.01 });
    if (!r.ok) throw new Error(r.problem);
    const c = clipOf(applyValid(a, r.ops), 'mv', 'c1');
    expect(c.easeOut).toBeUndefined();
    expect(c.easeIn).toEqual({ ticks: 800, ease: 'quadIn' });
    // the same undo step restores it: the inverse of the ops brings the ease back
    const applied = applyCheckedDocOps(a, r.ops, null);
    if (!applied.ok) throw new Error('not applied');
    const back = applyCheckedDocOps(applied.doc, applied.inverse, null);
    if (!back.ok) throw new Error('not undone');
    expect(clipOf(back.doc as TimelineAsset, 'mv', 'c1')).toEqual(clipOf(a, 'mv', 'c1'));
  });

  it('an extension without an ease on that side removes nothing; inside a clip nothing', () => {
    const a = gestureAsset();
    delete clipOf(a, 'mv', 'c1').easeOut;
    expect(begin({ asset: a, playheadTick: 14_000, path: X0 }).easeRemoved).toBeNull();
    expect(begin({ playheadTick: 4800, path: X0 }).easeRemoved).toBeNull();
  });
});

describe('keyFrameShown (D1 frame rule, review spec M1)', () => {
  it('exact (Edit Preview, seeked): only the key tick; paused Play: the same display frame', () => {
    const t = begin({ playheadTick: 5000, path: X0 }); // subFrame: key at 5200 (frame 13)
    expect(t.tick).toBe(5200);
    expect(keyFrameShown(t, 5200, true)).toBe(true);
    expect(keyFrameShown(t, 5000, true)).toBe(false);
    expect(keyFrameShown(t, 5000, false)).toBe(true); // 12.5 frames rounds to 13
    expect(keyFrameShown(t, 5399, false)).toBe(true);
    expect(keyFrameShown(t, 4999, false)).toBe(false);
    expect(keyFrameShown(t, 5400, false)).toBe(false);
  });

  it('a paused clock at the very end (tick = duration) shows the last frame', () => {
    const a = gestureAsset();
    const t = begin({ asset: a, playheadTick: a.duration, path: X0 });
    expect(t.tick).toBe(a.duration - TPF);
    expect(keyFrameShown(t, a.duration, false)).toBe(true);
    expect(keyFrameShown(t, a.duration, true)).toBe(false);
  });
});

describe('a record drag', () => {
  it('every move computes from the start document; the last one is the result', () => {
    const a = gestureAsset();
    const t = begin({ playheadTick: 2000, path: X0 });
    let last: TimelineAsset = a;
    for (let i = 1; i <= 20; i++) last = record(a, t, i).doc;
    const c = clipOf(last, 'mv', 'c1');
    expect(curveKeys(c, 'transform.t:0')[0]).toEqual([0, 20, 'linear']);
    expect(c.start).toBe(2000);
  });
});

/**
 * 50 property tracks, ~10 000 keys: `t49` (the winning transform.t track) has the most keys a left
 * extension shifts (MAX_LEFT_EXTENSION_KEYS = 2000), the others 163 each; every clip starts at 10 000.
 */
function bigAsset(): TimelineAsset {
  const a = createTimelineAsset(240_000);
  for (let t = 0; t < 50; t++) {
    const keys: TimelineKey[] = [];
    const n = t === 49 ? MAX_LEFT_EXTENSION_KEYS : 163;
    for (let i = 0; i < n; i++) keys.push({ tick: i * 40, value: i, interpolation: 'cubic' });
    a.tracks.push({
      id: `t${t}`,
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: `c${t}`,
          start: 10_000,
          duration: 100_000,
          curves: [{ property: 'transform.t', channel: t % 3, keys }],
        },
      ],
    });
  }
  return a;
}

describe('bench (0031 revisit line)', () => {
  it('one move with a left extension at 50 tracks / 10 000 keys: ops + validate + apply <= 1 ms', () => {
    const a = bigAsset();
    const t = begin({ asset: a, path: ['transform', 't', 0], playheadTick: 4000 });
    expect(t.clip).toMatchObject({ kind: 'extend-start', trackId: 't49' });
    expect(
      a.tracks.reduce(
        (n, x) => n + (x.kind === 'property' ? x.clips[0]!.curves[0]!.keys.length : 0),
        0,
      ),
    ).toBeGreaterThan(9900);
    const once = (v: number): number => {
      const t0 = performance.now();
      const r = recordOps(a, t, { value: v, step: 0.01 });
      if (!r.ok) throw new Error(r.problem);
      const applied = applyCheckedDocOps(a, r.ops, (doc) => checkTimelineEdit(a, doc));
      const ms = performance.now() - t0;
      if (!applied.ok) throw new Error(JSON.stringify(applied.error));
      return ms;
    };
    for (let i = 0; i < 20; i++) once(i); // warm up
    const times = Array.from({ length: 101 }, (_, i) => once(i)).sort((x, y) => x - y);
    const median = times[50]!;
    console.log(
      `TBR1 bench: left-extension move median ${median.toFixed(3)} ms, p90 ${times[90]!.toFixed(3)} ms`,
    );
    expect(median).toBeLessThanOrEqual(1);
  });
});

describe('LS2c: Record into a clip with loop / speed', () => {
  it('a looped clip: a write in a later cycle keys the first cycle (u wraps, same tick replaces)', () => {
    const a = retimedAsset({ loop: { ticks: 800 } });
    const t = begin({ asset: a, path: X0, playheadTick: 4000 + 1200 });
    const r = record(a, t, 9, 1);
    // u = 1200 mod 800 = 400: the key at 400 is replaced, nothing is written past the loop end
    expect(curveKeys(clipOf(r.doc, 'mv', 'c1'), 'transform.t:0').map((k) => k.slice(0, 2))).toEqual(
      [
        [0, 0],
        [400, 9],
        [800, 2],
        [8000, 3],
      ],
    );
    expect(r.keys).toEqual(['mv/c1/transform.t:0@400', 'mv/c1/transform.t:1@400']);
  });

  it('speed: the key goes to u = r·speed and other channels keep the value shown there', () => {
    const a = retimedAsset({ speed: 1.5 });
    const t = begin({ asset: a, path: ['transform', 't', 1], playheadTick: 4000 + 400 });
    const r = record(a, t, 9, 5);
    expect(r.keys).toEqual(['mv/c1/transform.t:0@600', 'mv/c1/transform.t:1@600']);
    const x = curveKeys(clipOf(r.doc, 'mv', 'c1'), 'transform.t:0').find((k) => k[0] === 600)!;
    expect(x[1]).toBeCloseTo(1.5); // the linear curve at u = 600, not at r = 400
  });

  it('speed: u is rounded half up as the key drags (speed 1.001, r 1600 -> 1602)', () => {
    const a = retimedAsset({ speed: 1.001 });
    const t = begin({ asset: a, path: X0, playheadTick: 4000 + 1600 });
    expect(record(a, t, 9, 1).keys).toContain('mv/c1/transform.t:0@1602');
  });
});

describe('TF1: custom easings', () => {
  it('a one-channel write keys the other channels at the value the evaluator shows', () => {
    const a = customEaseAsset();
    const t = begin({ asset: a, path: X0, playheadTick: 4000 });
    const c = clipOf(record(a, t, 7, 0).doc, 'mv', 'c1');
    const at = (id: string) => curveKeys(c, id).find((k) => k[0] === 4000)?.[1];
    expect(at('transform.t:0')).toBe(7);
    expect(at('transform.t:1')).toBe(0);
  });
});
