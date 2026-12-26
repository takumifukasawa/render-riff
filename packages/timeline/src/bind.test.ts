import { describe, expect, it } from 'vitest';
import { SCENE_VERSION, type ComponentItem, type Entity, type Scene } from '@render-riff/scene';
import { bindTimeline, timelineFieldKey, timelineParamKey } from './bind';
import { createTimelineOutput, evalBoundTimeline, type TimelineOutput } from './eval';
import type { BoundTimeline } from './bind';
import { createTimelineAsset, type TimelineAsset, type TimelineTrack } from './types';

const TR = { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] } as Entity['transform'];

function ent(id: string, name: string, components: ComponentItem[] = []): Entity {
  return { id, name, parent: null, transform: TR, components };
}
const scene = (...entities: Entity[]): Scene => ({ version: SCENE_VERSION, entities });

function asset(tracks: TimelineTrack[]): TimelineAsset {
  const a = createTimelineAsset(48_000);
  a.tracks = tracks;
  return a;
}

const lin = (tick: number, value: number) => ({ tick, value, interpolation: 'linear' as const });

/** The current value of a field channel (number or non-number), undefined when not written. */
function read(b: BoundTimeline, out: TimelineOutput, key: string, ch = 0): unknown {
  const i = b.fieldIndex.get(key);
  if (i === undefined) return undefined;
  const f = out.fields[i]!;
  if (!f.written[ch]) return undefined;
  return f.values[ch] ?? f.numbers[ch];
}

const lightTrack: TimelineTrack = {
  id: 'tr1',
  kind: 'property',
  binding: 'Lamp',
  clips: [
    {
      id: 'c1',
      start: 0,
      duration: 24_000,
      curves: [
        { component: 'light', property: 'intensity', keys: [lin(0, 0), lin(24_000, 10)] },
        {
          component: 'light',
          property: 'color',
          channel: 1,
          keys: [lin(0, 0), lin(24_000, 1)],
        },
        { component: 'script#1', property: 'cfg.speed', keys: [lin(0, 5)] },
        { property: 'transform.t', channel: 2, keys: [lin(0, 0), lin(24_000, -4)] },
      ],
    },
  ],
};

const light = (id: string): ComponentItem => ({
  id,
  type: 'light',
  data: { kind: 'point', color: [1, 1, 1], intensity: 1 },
});
const script = (id: string): ComponentItem => ({ id, type: 'script', data: { cfg: { speed: 1 } } });

describe('bindTimeline (0028 §4, A0-4)', () => {
  it('gives the same values in two scenes whose component ids differ', () => {
    const a = asset([lightTrack]);
    const s1 = scene(ent('e1', 'Lamp', [light('L1'), script('S1'), script('S2')]));
    const s2 = scene(ent('x9', 'Lamp', [script('q0'), light('zz'), script('q1')]));
    const b1 = bindTimeline(a, s1);
    const b2 = bindTimeline(a, s2);
    expect(b1.warnings).toEqual([]);
    expect(b2.warnings).toEqual([]);
    const o1 = createTimelineOutput(b1);
    const o2 = createTimelineOutput(b2);
    evalBoundTimeline(b1, 12_000, o1);
    evalBoundTimeline(b2, 12_000, o2);
    expect(read(b1, o1, timelineFieldKey('e1', 'components.L1.data.intensity'))).toBeCloseTo(5);
    expect(read(b2, o2, timelineFieldKey('x9', 'components.zz.data.intensity'))).toBeCloseTo(5);
    expect(read(b1, o1, timelineFieldKey('e1', 'components.L1.data.color'), 1)).toBeCloseTo(0.5);
    expect(read(b2, o2, timelineFieldKey('x9', 'components.zz.data.color'), 1)).toBeCloseTo(0.5);
    // #1 = the second script component in list order
    expect(read(b1, o1, timelineFieldKey('e1', 'components.S2.data.cfg.speed'))).toBe(5);
    expect(read(b2, o2, timelineFieldKey('x9', 'components.q1.data.cfg.speed'))).toBe(5);
    expect(read(b1, o1, timelineFieldKey('e1', 'transform.t'), 2)).toBeCloseTo(-2);
    expect(read(b2, o2, timelineFieldKey('x9', 'transform.t'), 2)).toBeCloseTo(-2);
    const color =
      b1.fields[b1.fieldIndex.get(timelineFieldKey('e1', 'components.L1.data.color'))!]!;
    expect(color).toMatchObject({
      tuple: true,
      size: 3,
      path: ['components', 'L1', 'data', 'color'],
    });
    const t = b1.fields[b1.fieldIndex.get(timelineFieldKey('e1', 'transform.t'))!]!;
    expect(t).toMatchObject({ tuple: true, size: 3, path: ['transform', 't'] });
  });

  it('a curve with no keys writes nothing: the authored value stays (UX4)', () => {
    const a = asset([
      {
        id: 'tr1',
        kind: 'property',
        binding: 'Lamp',
        clips: [
          {
            id: 'c1',
            start: 0,
            duration: 24_000,
            curves: [
              { component: 'light', property: 'intensity', keys: [] },
              { property: 'transform.t', channel: 1, keys: [lin(0, 3)] },
            ],
          },
        ],
      },
    ]);
    const b = bindTimeline(a, scene(ent('e1', 'Lamp', [light('L1')])));
    expect(b.warnings).toEqual([]);
    const o = createTimelineOutput(b);
    evalBoundTimeline(b, 100, o);
    expect(read(b, o, timelineFieldKey('e1', 'components.L1.data.intensity'))).toBeUndefined();
    expect(read(b, o, timelineFieldKey('e1', 'transform.t'), 1)).toBe(3);
  });

  it('a curve on a VFX override (particles params / throttle) is skipped, naming the live param', () => {
    const curves = ['params.color.r', 'throttle'].map((property) => ({
      component: 'particles',
      property,
      keys: [lin(0, 1)],
    }));
    const a = asset([
      {
        id: 'tr1',
        kind: 'property',
        binding: 'Sparks',
        clips: [{ id: 'c1', start: 0, duration: 24_000, curves }],
      },
    ]);
    const item = { id: 'P', type: 'particles', data: { lane: 'trails', throttle: 0.5 } };
    const b = bindTimeline(a, scene(ent('e1', 'Sparks', [item])));
    expect(b.fields).toEqual([]);
    expect(b.warnings).toHaveLength(2);
    expect(b.warnings[0]).toContain('vfx.e1.color.r');
    expect(b.warnings[1]).toContain('vfx.e1.throttle');
  });

  it('M1c: a tuple curve on a mesh colour / emissive that is not stored has all 3 channels', () => {
    const mesh: ComponentItem = { id: 'M', type: 'mesh', data: { kind: 'cube' } };
    const track = (curves: object[]): TimelineTrack =>
      ({
        id: 'tr1',
        kind: 'property',
        binding: 'Box',
        clips: [{ id: 'c1', start: 0, duration: 24_000, curves }],
      }) as TimelineTrack;
    const curve = (property: string, channel?: number) => ({
      component: 'mesh',
      property,
      ...(channel === undefined ? {} : { channel }),
      keys: [lin(0, 1)],
    });
    const s = scene(ent('e1', 'Box', [mesh]));
    const b = bindTimeline(
      asset([
        track([
          curve('color', 0),
          curve('params.emissive', 1),
          curve('params.roughness'),
          curve('params.emissiveIntensity'),
        ]),
      ]),
      s,
    );
    expect(b.warnings).toEqual([]);
    expect(b.fields.map((f) => [f.field, f.tuple, f.size])).toEqual([
      ['components.M.data.color', true, 3],
      ['components.M.data.params.emissive', true, 3],
      ['components.M.data.params.roughness', false, 1],
      ['components.M.data.params.emissiveIntensity', false, 1],
    ]);
    const bad = bindTimeline(asset([track([curve('params.emissive', 3)])]), s);
    expect(bad.fields).toEqual([]);
    expect(bad.warnings[0]).toContain('has 3 channels, channel 3 is out of range');
  });

  it('M4S: the material values of an SDF object, with a material or without', () => {
    for (const more of [{}, { material: 'gold' }]) {
      const data = { map: 'm.glsl', size: [1, 1, 1], ...more };
      const s = scene(ent('e1', 'Ball', [{ id: 'S', type: 'sdf', data }]));
      const curves = ['color', 'params.roughness'].map((property) => ({
        ...{ component: 'sdf', property, keys: [lin(0, 1)] },
        ...(property === 'color' ? { channel: 1 } : {}),
      }));
      const clips = [{ id: 'c1', start: 0, duration: 24_000, curves }];
      const track = { id: 'tr1', kind: 'property', binding: 'Ball', clips } as TimelineTrack;
      const b = bindTimeline(asset([track]), s);
      expect(b.warnings).toEqual([]);
      expect(b.fields.map((f) => [f.field, f.size])).toEqual([
        ['components.S.data.color', 3],
        ['components.S.data.params.roughness', 1],
      ]);
    }
  });

  it('M2b-3: a declared param has the channels of its type; a number curve on a bool is skipped', () => {
    const param = (name: string, type: 'vec2' | 'bool', size: number) => ({
      ...{ name, type, size, default: [0, 0].slice(0, size), offset: 0 },
      ...{ min: null, max: null, unit: null, doc: '' },
    });
    const declaration = { doc: null, params: [param('uv', 'vec2', 2), param('flip', 'bool', 1)] };
    const registry = {
      materials: {
        revision: () => 0,
        declarations: () => 0,
        of: () => ({ values: null, declaration }),
      },
    };
    const mesh: ComponentItem = { id: 'M', type: 'mesh', data: { kind: 'cube' } };
    const plain = scene(ent('e1', 'Box', [mesh]));
    const bind = (curve: object, r?: typeof registry, s = plain) =>
      bindTimeline(
        asset([
          {
            id: 'tr1',
            kind: 'property',
            binding: 'Box',
            clips: [
              {
                id: 'c1',
                start: 0,
                duration: 24_000,
                curves: [{ component: 'mesh', keys: [lin(0, 1)], ...curve }],
              },
            ],
          } as unknown as TimelineTrack,
        ]),
        s,
        null,
        r,
      );
    const uv = bind({ property: 'params.uv', channel: 1 }, registry);
    expect(uv.warnings).toEqual([]);
    expect(uv.fields.map((f) => [f.tuple, f.size])).toEqual([[true, 2]]);
    expect(bind({ property: 'params.uv', channel: 2 }, registry).warnings[0]).toContain(
      'has 2 channels',
    );
    const flip = bind({ property: 'params.flip' }, registry);
    expect(flip.fields).toEqual([]);
    expect(flip.warnings[0]).toContain('is a bool param, which a number curve cannot drive');
    const step = [{ tick: 0, value: true, interpolation: 'constant' }];
    expect(bind({ property: 'params.flip', keys: step }, registry).warnings).toEqual([]);
    // F4R: what the entity stored for another material does not shape the curve
    const old = { ...mesh, data: { kind: 'cube', params: { uv: 1 } } };
    const other = bind(
      { property: 'params.uv', channel: 1 },
      registry,
      scene(ent('e1', 'Box', [old])),
    );
    expect(other.fields.map((f) => [f.tuple, f.size])).toEqual([[true, 2]]);
    // not known (yet): bound as it is written
    expect(bind({ property: 'params.uv', channel: 1 }).fields).toHaveLength(1);
  });

  it('a property track without clips (the empty entity row, 0036) binds without a warning', () => {
    const empty: TimelineTrack = { id: 'empty', kind: 'property', binding: 'Lamp', clips: [] };
    const s = scene(ent('e1', 'Lamp', [light('L1')]));
    const only = bindTimeline(asset([empty]), s);
    expect(only.warnings).toEqual([]);
    expect(only.tracks).toHaveLength(1);
    const o = createTimelineOutput(only);
    evalBoundTimeline(only, 100, o);
    expect(read(only, o, timelineFieldKey('e1', 'transform.t'))).toBeUndefined();
    // next to a real track of the same binding (the placeholder stays when tracks arrive)
    const real: TimelineTrack = {
      id: 'tr2',
      kind: 'property',
      binding: 'Lamp',
      clips: [
        {
          id: 'c2',
          start: 0,
          duration: 24_000,
          curves: [{ property: 'transform.t', channel: 1, keys: [lin(0, 3)] }],
        },
      ],
    };
    const both = bindTimeline(asset([empty, real]), s);
    expect(both.warnings).toEqual([]);
    const o2 = createTimelineOutput(both);
    evalBoundTimeline(both, 100, o2);
    expect(read(both, o2, timelineFieldKey('e1', 'transform.t'), 1)).toBe(3);
  });

  it('leaves a duplicated name unresolved (never the first in scene order)', () => {
    const a = asset([lightTrack]);
    const s = scene(ent('e1', 'Lamp', [light('L1')]), ent('e2', 'Lamp', [light('L2')]));
    const b = bindTimeline(a, s);
    expect(b.bindings).toEqual([{ trackId: 'tr1', binding: 'Lamp', entity: null, via: null }]);
    expect(b.tracks).toEqual([]);
    expect(b.fields).toEqual([]);
    expect(b.warnings).toHaveLength(1);
    expect(b.warnings[0]).toMatch(/several entities are named "Lamp"/);
  });

  it('resolves through the director table first, then the unique name', () => {
    const a = asset([lightTrack]);
    const s = scene(ent('e1', 'Lamp', [light('L1')]), ent('e2', 'Other', [light('L2')]));
    const viaTable = bindTimeline(a, s, { bindings: { Lamp: 'e2' } });
    expect(viaTable.bindings[0]).toMatchObject({ entity: 'e2', via: 'director' });
    const viaName = bindTimeline(a, s, { bindings: {} });
    expect(viaName.bindings[0]).toMatchObject({ entity: 'e1', via: 'name' });
    // the table also disambiguates a duplicated name
    const dup = scene(ent('e1', 'Lamp', [light('L1')]), ent('e2', 'Lamp', [light('L2')]));
    expect(bindTimeline(a, dup, { bindings: { Lamp: 'e2' } }).bindings[0]!.entity).toBe('e2');
    // a table entry naming a missing entity is unresolved (no fallback to the name)
    const gone = bindTimeline(a, s, { bindings: { Lamp: 'nope' } });
    expect(gone.bindings[0]!.entity).toBeNull();
    expect(gone.warnings[0]).toMatch(/not in the scene/);
    // no entity of that name
    expect(bindTimeline(a, scene(ent('e3', 'X'))).warnings[0]).toMatch(/no entity is named/);
  });

  it('resolves {binding} values to entity ids', () => {
    const a = asset([
      {
        id: 'cam',
        kind: 'property',
        binding: 'Switcher',
        clips: [
          {
            id: 'c',
            start: 0,
            duration: 24_000,
            curves: [
              {
                component: 'cameraSwitch',
                property: 'live',
                keys: [
                  { tick: 0, value: { binding: 'Cam A' }, interpolation: 'constant' },
                  { tick: 12_000, value: { binding: 'Cam B' }, interpolation: 'constant' },
                ],
              },
            ],
          },
        ],
      },
    ]);
    const s = scene(
      ent('sw', 'Switcher', [{ id: 'k', type: 'cameraSwitch', data: { live: null } }]),
      ent('ca', 'Cam A'),
      ent('cb', 'Cam B'),
    );
    const b = bindTimeline(a, s);
    expect(b.warnings).toEqual([]);
    const o = createTimelineOutput(b);
    const key = timelineFieldKey('sw', 'components.k.data.live');
    evalBoundTimeline(b, 100, o);
    expect(read(b, o, key)).toBe('ca');
    evalBoundTimeline(b, 12_000, o);
    expect(read(b, o, key)).toBe('cb');
    // unresolved value: the curve is skipped with a warning
    const bad = bindTimeline(a, scene(s.entities[0]!, ent('ca', 'Cam A')));
    expect(bad.warnings[0]).toMatch(/\{binding: "Cam B"\} is unresolved/);
    expect(bad.tracks[0]!.boundClips[0]!.curves).toEqual([]);
  });

  it('warns about a missing component and a later track overwriting an earlier one', () => {
    const a = asset([
      lightTrack,
      {
        id: 'tr2',
        kind: 'property',
        binding: 'Lamp',
        clips: [
          {
            id: 'c',
            start: 0,
            duration: 24_000,
            curves: [
              { component: 'light', property: 'intensity', keys: [lin(0, 99)] },
              { component: 'light#1', property: 'intensity', keys: [lin(0, 1)] },
            ],
          },
        ],
      },
    ]);
    const b = bindTimeline(a, scene(ent('e1', 'Lamp', [light('L1'), script('S1'), script('S2')])));
    expect(b.warnings.some((w) => /tr1 and tr2 both write .*intensity.*tr2\) wins/.test(w))).toBe(
      true,
    );
    expect(b.warnings.some((w) => /no component light#1/.test(w))).toBe(true);
    const o = createTimelineOutput(b);
    evalBoundTimeline(b, 0, o);
    expect(read(b, o, timelineFieldKey('e1', 'components.L1.data.intensity'))).toBe(99);
  });

  it('binds param tracks and activation tracks', () => {
    const a = asset([
      {
        id: 'p',
        kind: 'param',
        param: 'fx.amount',
        liveOverride: true,
        clips: [{ id: 'c', start: 0, duration: 24_000, curves: [{ keys: [lin(0, 2)] }] }],
      },
      {
        id: 'act',
        kind: 'activation',
        binding: 'Lamp',
        clips: [
          {
            id: 'c',
            start: 12_000,
            duration: 12_000,
            preExtrapolation: 'none',
            postExtrapolation: 'none',
          },
        ],
      },
    ]);
    const b = bindTimeline(a, scene(ent('e1', 'Lamp')));
    const pi = b.fieldIndex.get(timelineParamKey('fx.amount'))!;
    expect(b.fields[pi]).toMatchObject({
      target: 'param',
      field: 'fx.amount',
      liveOverride: true,
      tuple: false,
    });
    expect(b.activations).toEqual([{ entity: 'e1' }]);
    const o = createTimelineOutput(b);
    evalBoundTimeline(b, 0, o);
    expect(o.fields[pi]!.numbers[0]).toBe(2);
    expect(o.activations[0]!.enabled).toBe(false);
    evalBoundTimeline(b, 12_000, o);
    expect(o.activations[0]!.enabled).toBe(true);
    evalBoundTimeline(b, 24_000, o);
    expect(o.activations[0]!.enabled).toBe(false);
  });
  it('a param track targeting panic.* is not bound: one warning (RA2)', () => {
    const a = asset([
      {
        id: 'pp',
        kind: 'param',
        param: 'panic.mode',
        clips: [{ id: 'c', start: 0, duration: 24_000, curves: [{ keys: [lin(0, 2)] }] }],
      },
    ]);
    const b = bindTimeline(a, scene(ent('e1', 'Lamp')));
    expect(b.fieldIndex.has(timelineParamKey('panic.mode'))).toBe(false);
    expect(b.tracks.length).toBe(0);
    expect(b.warnings.filter((w) => w.includes('panic.mode'))).toHaveLength(1);
  });
  it('G1d: a VFX param track of an old lane id follows the lane entity; one that cannot is warned', () => {
    const lane = (id: string, effect: string): Entity => ({
      ...ent(id, id),
      components: [{ id: 'c-particles', type: 'particles', data: { lane: effect } }],
    });
    const track = (id: string, param: string): TimelineTrack => ({
      id,
      kind: 'param',
      param,
      clips: [{ id: 'c', start: 0, duration: 24_000, curves: [{ keys: [lin(0, 2)] }] }],
    });
    const a = asset([
      track('kept', 'vfx.voxels.throttle'),
      track('moved', 'vfx.pointcloud.throttle'),
      track('lost', 'vfx.trails.throttle'),
      track('free', 'vfx.free-particles.throttle'),
      track('freeEntity', 'vfx.dust.throttle'),
    ]);
    // `pointcloud` was taken by another entity: the lane entity is `pointcloud-2`; no trails lane
    const b = bindTimeline(
      a,
      scene(
        ent('pointcloud', 'Box'),
        lane('voxels', 'voxels'),
        lane('pointcloud-2', 'pointcloud'),
        lane('dust', 'free-particles'),
      ),
    );
    expect(b.fieldIndex.has(timelineParamKey('vfx.voxels.throttle'))).toBe(true);
    expect(b.fieldIndex.has(timelineParamKey('vfx.pointcloud-2.throttle'))).toBe(true);
    expect(b.fieldIndex.has(timelineParamKey('vfx.pointcloud.throttle'))).toBe(false);
    // kept as it is (it moves nothing) and warned
    expect(b.fieldIndex.has(timelineParamKey('vfx.trails.throttle'))).toBe(true);
    expect(b.warnings).toEqual([
      'track lost: vfx.trails.throttle: no entity runs a VFX lane "trails" in this scene',
    ]);
    const out = createTimelineOutput(b);
    evalBoundTimeline(b, 0, out);
    expect(read(b, out, timelineParamKey('vfx.pointcloud-2.throttle'))).toBe(2);
  });
  it('activation clips default to extrapolation none; an explicit hold keeps the entity enabled (TL16)', () => {
    const track = (id: string, c: object): TimelineTrack =>
      ({
        id,
        kind: 'activation',
        binding: 'Lamp',
        clips: [{ id: 'c', start: 100, duration: 100, ...c }],
      }) as TimelineTrack;
    const enabledAt = (c: object, t: number) => {
      const b = bindTimeline(asset([track('act', c)]), scene(ent('e1', 'Lamp')));
      const o = createTimelineOutput(b);
      evalBoundTimeline(b, t, o);
      return o.activations[0]!.enabled;
    };
    for (const [t, want] of [
      [50, false],
      [100, true],
      [199, true],
      [200, false],
      [5000, false],
    ] as const)
      expect(enabledAt({}, t), `default at ${t}`).toBe(want);
    expect(enabledAt({ postExtrapolation: 'hold' }, 5000)).toBe(true);
    expect(enabledAt({ postExtrapolation: 'hold' }, 50)).toBe(false);
    expect(enabledAt({ preExtrapolation: 'hold' }, 50)).toBe(true);
    expect(enabledAt({ preExtrapolation: 'hold' }, 5000)).toBe(false);
  });
});
