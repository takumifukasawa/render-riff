import { describe, expect, it } from 'vitest';
import {
  createSceneRegistry,
  registerComponentType,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { bindCurve, evalCurve, type TimelineAsset } from '@render-riff/timeline';
import type { DeclaredParam } from '../host/protocol';
import {
  addKeysAtPlayhead,
  addTrackFromChoice,
  curveValueAt,
  entityCurveValue,
  entityTrackChoices,
  hasTrackFor,
  trackTargets,
  isEntityPlaceholder,
  isKeyableParam,
  newEntityTrack,
  newPropertyTrack,
  paramChannelValue,
  rebindRowOps,
  emptyRowHint,
  rowAddBlocked,
  rowRemoveBlocked,
  removeRowsOps,
  rowTrackIds,
  rowKeyTargets,
  type TrackChoice,
} from './edit-tracks';
import { shownFieldValue } from './record-session';
import {
  applyValid,
  customEaseAsset,
  cutAsset,
  gestureAsset,
  TPF,
  retimedAsset,
} from './gesture-fixtures';
import type { CurveSpec } from './gesture-refs';
import { removeTracksOps } from './gesture';
import { buildRows, flattenRows } from './view-model';
import { ent } from './view-model-fixtures';

/** TB7b (decision 0029 §7, D2, D4): + Track, remove, rebind and keys at the playhead. */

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
const cam: Entity = {
  id: 'e1',
  name: 'Cam',
  parent: null,
  transform: { t: [1, 2, 3], r: [0, 90, 0], s: [1, 1, 1] },
  components: [
    { id: 'a', type: 'spin', data: { speed: 4, tint: [0.5, 0.25, 1] } },
    { id: 'b', type: 'spin', data: { speed: 9 } },
  ],
} as unknown as Entity;
const bloom: DeclaredParam = {
  id: 'post.bloom',
  type: 'float',
  range: { min: 0, max: 4 },
  tuple: 0,
  value: 0.5,
};
const tint: DeclaredParam = {
  id: 'grade.tint',
  type: 'color',
  range: null,
  tuple: 3,
  value: [1, 0.5, 0],
};
const choice = (id: string): TrackChoice =>
  entityTrackChoices(cam, registry).find((c) => c.id === id)!;
/** gestureAsset without its Cam tracks (`mv`: Position + a light curve, `act`): no track for Cam yet. */
const bare = (): TimelineAsset => {
  const a = gestureAsset();
  a.tracks = a.tracks.filter((t) => t.id !== 'mv' && t.id !== 'act');
  return a;
};
const rows = (a: TimelineAsset) =>
  flattenRows(buildRows({ asset: a, scene: null, declaredParams: null }), new Set());
const rowById = (a: TimelineAsset, id: string) => rows(a).find((r) => r.row.id === id)!.row;

describe('timeline + Track', () => {
  it('lists transform, numeric schema props per component and Activation', () => {
    expect(entityTrackChoices(cam, registry).map((c) => c.id)).toEqual([
      'transform.t',
      'transform.r',
      'transform.s',
      'spin/speed',
      'spin/tint',
      'spin#1/speed',
      'spin#1/tint',
      'activation',
    ]);
    // 0036 §3: the Inspector / rows label (componentPropLabel), not the address
    expect(choice('spin#1/speed').label).toBe('Spin 2 Speed');
    expect(choice('spin/speed').label).toBe('Spin Speed');
  });

  it('offers numeric params only: no booleans, actions, enums', () => {
    const flag: DeclaredParam = {
      id: 'bloom.enabled',
      type: 'bool',
      range: null,
      tuple: 0,
      value: true,
    };
    const action: DeclaredParam = {
      id: 'camera.switch.next',
      type: 'bool',
      range: null,
      tuple: 0,
      value: false,
    };
    const mode: DeclaredParam = {
      id: 'camera.fitMode',
      type: 'enum',
      range: null,
      tuple: 0,
      options: ['a', 'b'],
      value: 'a',
    };
    const vec: DeclaredParam = {
      id: 'fx.offset',
      type: 'vec2',
      range: null,
      tuple: 2,
      value: [0, 0],
    };
    const ints: DeclaredParam = { id: 'fx.count', type: 'int', range: null, tuple: 0, value: 3 };
    const ids = [flag, action, mode, vec, ints, tint].filter(isKeyableParam).map((p) => p.id);
    expect(ids).toEqual(['fx.offset', 'fx.count', 'grade.tint']);
  });

  it('a transform track: one clip over the timeline, a key per channel at the playhead with the scene value', () => {
    const a = bare();
    const r = addTrackFromChoice(a, choice('transform.t'), {
      binding: 'Cam',
      entity: cam,
      playheadTick: 4100,
      tpf: TPF,
    });
    if ('problem' in r) throw new Error(r.problem);
    expect(r.trackId).toBe('Cam.t');
    const b = applyValid(a, r.ops);
    const t = b.tracks.find((x) => x.id === 'Cam.t')!;
    expect(t).toMatchObject({ kind: 'property', binding: 'Cam' });
    if (t.kind !== 'property') return;
    expect(t.clips[0]).toMatchObject({ start: 0, duration: a.duration });
    expect(t.clips[0]!.curves.map((c) => [c.channel, c.keys[0]!.tick, c.keys[0]!.value])).toEqual([
      [0, 4000, 1],
      [1, 4000, 2],
      [2, 4000, 3],
    ]);
    // a second Position track is refused (UX2), not given a fresh id
    const again = addTrackFromChoice(b, choice('transform.t'), {
      binding: 'Cam',
      entity: cam,
      playheadTick: 0,
      tpf: TPF,
    });
    expect(again).toEqual({ problem: 'Already has a track: Position' });
  });

  it('component, activation and param tracks', () => {
    const a = bare();
    const ctx = { binding: 'Cam', entity: cam, playheadTick: 0, tpf: TPF };
    const sp = addTrackFromChoice(a, choice('spin#1/speed'), ctx);
    if ('problem' in sp) throw new Error(sp.problem);
    const b = applyValid(a, sp.ops);
    const t = b.tracks.find((x) => x.id === sp.trackId)!;
    expect(t.kind === 'property' && t.clips[0]!.curves[0]).toMatchObject({
      component: 'spin#1',
      property: 'speed',
      keys: [{ value: 9 }],
    });
    const act = addTrackFromChoice(b, choice('activation'), ctx);
    if ('problem' in act) throw new Error(act.problem);
    const p = addTrackFromChoice(b, paramChoice(tint), { ...ctx, entity: null });
    if ('problem' in p) throw new Error(p.problem);
    const c = applyValid(applyValid(b, act.ops), p.ops);
    expect(c.tracks.find((x) => x.id === act.trackId)).toMatchObject({
      kind: 'activation',
      binding: 'Cam',
    });
    const pt = c.tracks.find((x) => x.id === p.trackId)!;
    expect(pt.kind === 'param' && pt.clips[0]!.curves.map((x) => x.keys[0]!.value)).toEqual([
      1, 0.5, 0,
    ]);
  });

  it('a prop without a value on the entity is refused with a reason', () => {
    const noValue = {
      ...cam,
      components: [{ id: 'a', type: 'spin', data: {} }],
    } as unknown as Entity;
    const r = addTrackFromChoice(bare(), choice('spin/speed'), {
      binding: 'Cam',
      entity: noValue,
      playheadTick: 0,
      tpf: TPF,
    });
    expect(r).toEqual({ problem: 'Spin Speed: no value on "Cam"' });
  });
});

describe('UX2: no duplicate tracks', () => {
  const ctx = { binding: 'Cam', entity: cam, playheadTick: 0, tpf: TPF };
  const withCamTracks = gestureAsset(); // mv: Position (x, y) + light.intensity, act: Activation on Cam

  it('same property = same binding + same property path, whatever channels / clips the track has', () => {
    // mv has only channels x / y of transform.t: Position is still taken
    expect(choice('transform.t').taken).toBeUndefined();
    const cs = entityTrackChoices(cam, registry, withCamTracks);
    const taken = cs.filter((c) => c.taken).map((c) => c.id);
    expect(taken).toEqual(['transform.t', 'activation']);
  });

  it('a track bound to another entity, or another property of the same entity, is not the same', () => {
    const other = { ...cam, name: 'Other' } as Entity;
    expect(entityTrackChoices(other, registry, withCamTracks).filter((c) => c.taken)).toEqual([]);
    expect(
      entityTrackChoices(cam, registry, withCamTracks).find((c) => c.id === 'transform.r')!.taken,
    ).toBeFalsy();
  });

  it('a component prop is the same only with the same component address (spin vs spin#1)', () => {
    const a = bare();
    const r = addTrackFromChoice(a, choice('spin#1/speed'), ctx);
    if ('problem' in r) throw new Error(r.problem);
    const b = applyValid(a, r.ops);
    const taken = entityTrackChoices(cam, registry, b)
      .filter((c) => c.taken)
      .map((c) => c.id);
    expect(taken).toEqual(['spin#1/speed']);
    expect(addTrackFromChoice(b, choice('spin#1/speed'), ctx)).toEqual({
      problem: 'Already has a track: Spin 2 Speed',
    });
    expect('ops' in addTrackFromChoice(b, choice('spin/speed'), ctx)).toBe(true);
  });

  it('addTrackFromChoice refuses Position / Activation / a param that already has a track, with the reason', () => {
    expect(addTrackFromChoice(withCamTracks, choice('transform.t'), ctx)).toEqual({
      problem: 'Already has a track: Position',
    });
    expect(addTrackFromChoice(withCamTracks, choice('activation'), ctx)).toEqual({
      problem: 'Already has a track: Activation',
    });
    const bl = paramChoice(bloom);
    expect(addTrackFromChoice(withCamTracks, bl, { ...ctx, entity: null })).toEqual({
      problem: 'Already has a track: post.bloom',
    });
  });
});

describe('TBR1 D3: the shared new property track builder', () => {
  it('builds <binding>.<prop> with one clip [0, duration) and only the given curves', () => {
    const a = gestureAsset();
    const r = newPropertyTrack(
      a,
      'Cam',
      't',
      [{ spec: { property: 'transform.t', channel: 1 }, value: 7 }],
      1200,
    );
    if ('problem' in r) throw new Error(r.problem);
    expect(r).toMatchObject({ trackId: 'Cam.t', clipId: 'Cam.t.clip' });
    const b = applyValid(a, r.ops);
    expect(b.tracks.at(-1)).toEqual({
      id: 'Cam.t',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'Cam.t.clip',
          start: 0,
          duration: a.duration,
          curves: [
            {
              property: 'transform.t',
              channel: 1,
              keys: [{ tick: 1200, value: 7, interpolation: 'cubic' }],
            },
          ],
        },
      ],
    });
    const again = newPropertyTrack(b, 'Cam', 't', [], 0);
    expect(again).toMatchObject({ trackId: 'Cam.t-2', clipId: 'Cam.t-2.clip' });
  });
});

describe('timeline remove / rebind', () => {
  it('removing a binding row removes every track under it', () => {
    const a = gestureAsset();
    const b = applyValid(a, removeRowsOps(a, [rowById(a, 'binding:Cam')]));
    expect(b.tracks.map((t) => t.id)).toEqual(['p1']);
  });

  it('RA1 (review S2): the Scene params row removes nothing and says why', () => {
    const a = gestureAsset();
    const params = rowById(a, 'params');
    expect(rowRemoveBlocked(params)).toBe('Remove each param track');
    expect(removeRowsOps(a, [params])).toEqual([]);
    expect(rowRemoveBlocked(rowById(a, 'binding:Cam'))).toBeNull();
  });
});

describe('timeline add key at the playhead (D2)', () => {
  it('a curve with keys takes its own value at the playhead', () => {
    const a = gestureAsset();
    const [x] = rowKeyTargets(a, rowById(a, 'binding:Cam/prop:transform.t/ch:0'));
    expect(curveValueAt(a, x!, 4000 + 200)).toBeCloseTo(0.5);
    const r = addKeysAtPlayhead(a, TPF, [x!], 4000 + 1200, () => 99);
    expect(r.problems).toEqual([]);
    const b = applyValid(a, r.ops);
    const c = b.tracks[0]!.kind === 'property' ? b.tracks[0]!.clips[0]!.curves[0]! : null;
    expect(c!.keys.find((k) => k.tick === 1200)!.value).toBeCloseTo(2 + (1 / 18.5) * 1, 0);
    expect(r.keys).toEqual([{ trackId: 'mv', clipId: 'c1', curve: 'transform.t:0', tick: 1200 }]);
  });

  it('RC2 M1: K inside a cubic segment keeps the drawn shape (user key, same curve)', () => {
    const a = gestureAsset();
    const clip = (a.tracks[0] as { clips: { curves: { keys: unknown[] }[] }[] }).clips[0]!;
    clip.curves[0]!.keys = [
      { tick: 0, value: 0, interpolation: 'cubic', tangentMode: 'user', tangent: 3 / 400 },
      { tick: 4000, value: 1, interpolation: 'cubic', tangentMode: 'user', tangent: 0 },
    ];
    const [x] = rowKeyTargets(a, rowById(a, 'binding:Cam/prop:transform.t/ch:0'));
    const before = bindCurve(clip.curves[0]!.keys as never, a.tickResolution);
    const r = addKeysAtPlayhead(a, TPF, [x!], 4000 + 1200, () => 99);
    expect(r.problems).toEqual([]);
    const b = applyValid(a, r.ops);
    const keys = (b.tracks[0] as unknown as { clips: { curves: { keys: never[] }[] }[] }).clips[0]!
      .curves[0]!.keys as { tick: number; tangentMode?: string }[];
    expect(keys.find((k) => k.tick === 1200)).toMatchObject({ tangentMode: 'user' });
    const after = bindCurve(keys as never, b.tickResolution);
    for (const t of [300, 800, 1600, 2400, 3600])
      expect(evalCurve(after, t)).toBeCloseTo(evalCurve(before, t), 9);
  });

  it('a binding row keys every curve under it; outside every clip the nearest clip grows (UX6)', () => {
    const a = gestureAsset();
    const targets = rowKeyTargets(a, rowById(a, 'binding:Cam'));
    expect(
      targets.map((t) => `${t.trackId}:${'property' in t.curve ? t.curve.property : ''}`),
    ).toEqual(['mv:transform.t', 'mv:transform.t', 'mv:intensity']);
    // c1 [4000, 12000), c2 [20000, 24000): 16000 is as far from both, the previous one grows once
    const r = addKeysAtPlayhead(a, TPF, targets, 16_000, () => 1);
    expect(r.problems).toEqual([]);
    expect(r.keys.map((k) => `${k.clipId}@${k.tick}`)).toEqual([
      'c1@12000',
      'c1@12000',
      'c1@12000',
    ]);
    const b = applyValid(a, r.ops);
    const mv = b.tracks.find((x) => x.id === 'mv') as { clips: { duration: number }[] };
    expect(mv.clips[0]!.duration).toBe(12_400);
  });

  it('TBR1 D1: K keys the frame the picture shows (frameLocked: floor), clamped to the last frame', () => {
    const a = gestureAsset();
    const [x] = rowKeyTargets(a, rowById(a, 'binding:Cam/prop:transform.t/ch:0'));
    const sub = addKeysAtPlayhead(a, TPF, [x!], 4000 + 1200 + 300, () => 1);
    expect(sub.keys[0]!.tick).toBe(1600);
    const locked = addKeysAtPlayhead(
      { ...a, evaluation: 'frameLocked' },
      TPF,
      [x!],
      4000 + 1200 + 300,
      () => 1,
    );
    expect(locked.keys[0]!.tick).toBe(1200);
    // a clip reaching the end: the playhead at `duration` keys the last frame
    const b = { ...a, duration: 12_000 };
    const end = addKeysAtPlayhead(b, TPF, [x!], 12_000, () => 1);
    expect(end.keys).toEqual([
      { trackId: 'mv', clipId: 'c1', curve: 'transform.t:0', tick: 8000 - TPF },
    ]);
  });

  it('scene / param fallback values', () => {
    expect(entityCurveValue(cam, { property: 'transform.r', channel: 1 })).toBe(90);
    const spec = (c: object) => c as CurveSpec;
    expect(entityCurveValue(cam, spec({ component: 'spin', property: 'tint', channel: 1 }))).toBe(
      0.25,
    );
    expect(entityCurveValue(cam, spec({ component: 'light', property: 'intensity' }))).toBeNull();
    expect(paramChannelValue(tint, 2)).toBe(0);
    expect(paramChannelValue(bloom, undefined)).toBe(0.5);
  });

  it('F4R: a value stored for another material is not the current one', () => {
    const registry = createSceneRegistry();
    const declaration = {
      doc: null,
      params: [
        {
          ...{ name: 'tint', type: 'vec3' as const, size: 3, offset: 0, default: [1, 2, 3] },
          ...{ min: null, max: null, unit: null, doc: '' },
        },
      ],
    };
    registry.materials = {
      revision: () => 0,
      declarations: () => 0,
      of: () => ({ values: null, declaration }),
    };
    const e = { id: 'm', name: 'm', transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] } };
    const data = { kind: 'cube', params: { tint: 7 } };
    const box = { ...e, components: [{ id: 'M', type: 'mesh', data }] } as never as Entity;
    const curve = { component: 'mesh', property: 'params.tint', channel: 1 } as never;
    expect(entityCurveValue(box, curve, registry)).toBe(2);
    const at = (...path: (string | number)[]) =>
      shownFieldValue(box, ['components', 'M', 'data', ...path] as never, registry);
    expect(at('params', 'tint')).toEqual([1, 2, 3]);
    expect(at('params', 'tint', 2)).toBe(3);
    expect(at('kind')).toBe('cube');
  });
});

/** AT2 (decision 0036 §1, §6): the clipless placeholder track keeps an entity row. */
describe('AT2 entity placeholder', () => {
  const sceneRows = (a: TimelineAsset, scene: Scene | null = null) =>
    buildRows({ asset: a, scene, declaredParams: null });
  const flat = (a: TimelineAsset) => flattenRows(sceneRows(a), new Set());
  const rowOf = (a: TimelineAsset, id: string) => flat(a).find((r) => r.row.id === id)!.row;

  it('adds a clipless property track with a unique id (one undo step: one op list)', () => {
    const a = bare();
    const r = newEntityTrack(a, 'Cube');
    expect('ops' in r).toBe(true);
    if (!('ops' in r)) return;
    expect(r.trackId).toBe('Cube');
    const b = applyValid(a, r.ops);
    expect(b.tracks.at(-1)).toEqual({ id: 'Cube', kind: 'property', binding: 'Cube', clips: [] });
    expect(isEntityPlaceholder(b.tracks.at(-1)!)).toBe(true);
    expect(isEntityPlaceholder(b.tracks[0]!)).toBe(false);
    // the id is free of tracks / clips: a track called "Cube" exists -> Cube-2
    const c = gestureAsset();
    c.tracks[0]!.id = 'Cube';
    const r2 = newEntityTrack(c, 'Cube');
    expect('trackId' in r2 && r2.trackId).toBe('Cube-2');
  });

  it('refuses a second placeholder for the same binding', () => {
    const a = bare();
    const r = newEntityTrack(a, 'Cube');
    if (!('ops' in r)) throw new Error('no ops');
    const b = applyValid(a, r.ops);
    expect(newEntityTrack(b, 'Cube')).toMatchObject({ problem: expect.stringContaining('Cube') });
  });

  it('the empty row exists, red when unresolved, with no key targets and no taken choices', () => {
    const a = bare();
    const r = newEntityTrack(a, 'Ghost');
    if (!('ops' in r)) throw new Error('no ops');
    const b = applyValid(a, r.ops);
    const scene = { version: 1, entities: [cam] } as unknown as Scene;
    const row = rowOf(b, 'binding:Ghost');
    expect(row.children).toEqual([]);
    const red = buildRows({ asset: b, scene, declaredParams: null }).find(
      (x) => x.id === 'binding:Ghost',
    )!;
    expect(red.problem?.kind).toBe('unresolved');
    expect(rowKeyTargets(b, row)).toEqual([]);
    expect(b.tracks.at(-1) && trackTargets(b.tracks.at(-1)!)).toEqual([]);
    const placed = newEntityTrack(a, 'Cam');
    if (!('ops' in placed)) throw new Error('no ops');
    const c = applyValid(a, placed.ops);
    expect(entityTrackChoices(cam, registry, c).filter((x) => x.taken)).toEqual([]);
    expect(hasTrackFor(c, choice('transform.t'), 'Cam')).toBe(false);
  });

  it('Remove goes by binding name: an empty row, an unresolved row, a duplicate-name row', () => {
    const a = bare();
    const r = newEntityTrack(a, 'Cube');
    if (!('ops' in r)) throw new Error('no ops');
    const b = applyValid(a, r.ops);
    const row = rowOf(b, 'binding:Cube');
    expect(rowTrackIds(row, b)).toEqual(['Cube']);
    expect(rowTrackIds(row)).toEqual([]);
    const gone = applyValid(b, removeRowsOps(b, [row]));
    expect(gone.tracks.map((t) => t.id)).toEqual(['p1']);
    // duplicate name: two entities named Cube resolve to one binding row; both tracks go
    const two = {
      version: 1,
      entities: [ent('e1', 'Cube'), ent('e2', 'Cube')],
    } as unknown as Scene;
    const withKeys = gestureAsset();
    withKeys.tracks.forEach((t) => t.kind !== 'param' && (t.binding = 'Cube'));
    const d = applyValid(withKeys, newEntityOps(withKeys, 'Cube'));
    const dup = sceneRows(d, two).find((x) => x.id === 'binding:Cube')!;
    expect(dup.problem?.kind).toBe('duplicate-name');
    const e = applyValid(d, removeRowsOps(d, [dup]));
    expect(e.tracks.map((t) => t.id)).toEqual(['p1']);
  });

  it('Rebind renames every track with the binding, the placeholder included; onto an existing row it merges', () => {
    const a = gestureAsset();
    const withPh = applyValid(a, newEntityOps(a, 'Cam'));
    const row = rowOf(withPh, 'binding:Cam');
    const b = applyValid(withPh, rebindRowOps(withPh, row, 'Hero'));
    expect(b.tracks.flatMap((t) => (t.kind === 'param' ? [] : [t.binding]))).toEqual([
      'Hero',
      'Hero',
      'Hero',
    ]);
    // an empty unresolved row can be rebound
    const lone = bare();
    const withLone = applyValid(lone, newEntityOps(lone, 'Old'));
    const c = applyValid(withLone, rebindRowOps(withLone, rowOf(withLone, 'binding:Old'), 'New'));
    expect(c.tracks.at(-1)).toMatchObject({ binding: 'New', clips: [] });
    // onto a row that already has its placeholder: one placeholder stays
    const both = applyValid(withPh, newEntityOps(withPh, 'Hero'));
    const m = applyValid(both, rebindRowOps(both, rowOf(both, 'binding:Cam'), 'Hero'));
    expect(m.tracks.filter(isEntityPlaceholder)).toHaveLength(1);
    expect(
      sceneRows(m)
        .filter((x) => x.kind === 'binding')
        .map((x) => x.id),
    ).toEqual(['binding:Hero']);
  });

  it('keep-row rule: the row stays after its last real track only with a placeholder', () => {
    const a = gestureAsset();
    const withPh = applyValid(a, newEntityOps(a, 'Cam'));
    const cam0 = rowOf(withPh, 'binding:Cam');
    const realIds = cam0.children.flatMap((c) => rowTrackIds(c));
    const rm = applyValid(withPh, removeTracksOpsFor(withPh, realIds));
    expect(rm.tracks.map((t) => t.id)).toEqual(['p1', 'Cam']);
    expect(sceneRows(rm).map((r) => r.id)).toContain('binding:Cam');
    // no placeholder (marker / Record made it): the row goes with its last track
    const plain = applyValid(a, removeTracksOpsFor(a, ['mv', 'act']));
    expect(sceneRows(plain).map((r) => r.id)).not.toContain('binding:Cam');
  });

  it('K: the Scene params row has no targets; an entity row keys its curves; an empty one none', () => {
    const a = gestureAsset();
    expect(rowKeyTargets(a, rowOf(a, 'params'))).toEqual([]);
    expect(rowKeyTargets(a, rowOf(a, 'param:p1')).length).toBe(1);
    expect(rowKeyTargets(a, rowOf(a, 'binding:Cam')).length).toBeGreaterThan(0);
    const b = applyValid(bare(), newEntityOps(bare(), 'Cube'));
    expect(rowKeyTargets(b, rowOf(b, 'binding:Cube'))).toEqual([]);
  });

  it('timeline.apply may add a clipless track and the file stays valid', () => {
    const a = bare();
    const b = applyValid(a, [
      {
        op: 'insert',
        path: ['tracks'],
        index: a.tracks.length,
        value: { id: 'X', kind: 'property', binding: 'X', clips: [] },
      },
    ] as never);
    expect(b.tracks.at(-1)!.id).toBe('X');
  });
});

/** AT4 (decision 0036 §3): when a row's `+` / "Add track…" cannot open its picker. */
describe('AT4 row add', () => {
  const rowsOf = (a: TimelineAsset, scene: Scene | null) =>
    flattenRows(buildRows({ asset: a, scene, declaredParams: null }), new Set()).map((r) => r.row);
  const withPh = (binding: string) => applyValid(bare(), newEntityOps(bare(), binding));

  it('a resolved entity row and the Scene params row can add', () => {
    const rows = rowsOf(withPh('Cam'), {
      version: 8,
      entities: [ent('e1', 'Cam')],
    } as unknown as Scene);
    expect(rowAddBlocked(rows.find((r) => r.id === 'binding:Cam')!)).toBeNull();
    const params = rowsOf(gestureAsset(), null).find((r) => r.kind === 'group')!;
    expect(rowAddBlocked(params)).toBeNull();
  });

  it('an unresolved row says Rebind first, with the resolver reason', () => {
    const rows = rowsOf(withPh('Ghost'), {
      version: 8,
      entities: [ent('e1', 'Cam')],
    } as unknown as Scene);
    expect(rowAddBlocked(rows.find((r) => r.id === 'binding:Ghost')!)).toMatch(/^Rebind first: /);
  });

  it('RA1 (review S3): an empty row hints "+ adds a property" only while its + can add', () => {
    const scene = { version: 8, entities: [ent('e1', 'Cam')] } as unknown as Scene;
    const ok = rowsOf(withPh('Cam'), scene).find((r) => r.id === 'binding:Cam')!;
    expect(emptyRowHint(ok)).toBe('+ adds a property');
    const ghost = rowsOf(withPh('Ghost'), scene).find((r) => r.id === 'binding:Ghost')!;
    expect(emptyRowHint(ghost)).toBe('Rebind first');
    const noScene = rowsOf(withPh('Cam'), null).find((r) => r.id === 'binding:Cam')!;
    expect(emptyRowHint(noScene)).toBeNull();
    const full = rowsOf(gestureAsset(), scene).find((r) => r.id === 'binding:Cam')!;
    expect(emptyRowHint(full)).toBeNull();
  });

  it('a property row is not an entity row; no scene: no entity to read', () => {
    const rows = rowsOf(gestureAsset(), {
      version: 8,
      entities: [ent('e1', 'Cam')],
    } as unknown as Scene);
    const leaf = rows.find((r) => r.kind === 'property')!;
    expect(rowAddBlocked(leaf)).toBe('Select an entity row');
    const noScene = rowsOf(withPh('Cam'), null).find((r) => r.id === 'binding:Cam')!;
    expect(rowAddBlocked(noScene)).toBe('No scene to read the entity from');
  });
});

/** The TrackChoice the param tree gives a declared param (track-menus `paramPickTree`). */
const paramChoice = (p: DeclaredParam): TrackChoice => ({
  id: `param:${p.id}`,
  label: p.id,
  kind: 'param',
  param: p,
});

const newEntityOps = (a: TimelineAsset, binding: string) => {
  const r = newEntityTrack(a, binding);
  if (!('ops' in r)) throw new Error(r.problem);
  return r.ops;
};
const removeTracksOpsFor = removeTracksOps;

describe('LS2c: K in a clip with loop / speed', () => {
  it('curveValueAt evaluates at u = r·speed, wrapped into the loop', () => {
    const sped = retimedAsset({ speed: 2 });
    const [x] = rowKeyTargets(sped, rowById(sped, 'binding:Cam/prop:transform.t/ch:0'));
    expect(curveValueAt(sped, x!, 4000 + 200)).toBeCloseTo(1);
    const looped = retimedAsset({ loop: { ticks: 800 } });
    expect(curveValueAt(looped, x!, 4000 + 1200)).toBeCloseTo(1);
  });

  it('K in a later cycle keys the first cycle at the wrapped u', () => {
    const a = retimedAsset({ loop: { ticks: 600 } });
    const [x] = rowKeyTargets(a, rowById(a, 'binding:Cam/prop:transform.t/ch:0'));
    const r = addKeysAtPlayhead(a, TPF, [x!], 4800, () => 99);
    expect(r.problems).toEqual([]);
    expect(r.keys).toEqual([{ trackId: 'mv', clipId: 'c1', curve: 'transform.t:0', tick: 200 }]);
    const b = applyValid(a, r.ops);
    const c = b.tracks[0]!.kind === 'property' ? b.tracks[0]!.clips[0]!.curves[0]! : null;
    expect(c!.keys.find((k) => k.tick === 200)!.value).toBeCloseTo(0.5);
  });
});

describe('TF1: custom easings and touching clips', () => {
  const X = 'binding:Cam/prop:transform.t/ch:0';
  const target = (a: TimelineAsset) => rowKeyTargets(a, rowById(a, X))[0]!;

  it('curveValueAt reads a custom-ease segment as the evaluator does', () => {
    const a = customEaseAsset();
    expect(curveValueAt(a, target(a), 4000)).toBe(0);
  });

  it('K on the cut keys the clip that is shown (the right one)', () => {
    const a = cutAsset();
    expect(curveValueAt(a, target(a), 4000)).toBe(50);
    const r = addKeysAtPlayhead(a, TPF, [target(a)], 4000, () => 99);
    expect(r.problems).toEqual([]);
    expect(r.keys).toEqual([{ trackId: 'mv', clipId: 'R', curve: 'transform.t:0', tick: 0 }]);
    const mv = applyValid(a, r.ops).tracks[0] as unknown as {
      clips: { curves: { keys: { tick: number; value: unknown }[] }[] }[];
    };
    expect(mv.clips[0]!.curves[0]!.keys).toHaveLength(1);
    expect(mv.clips[1]!.curves[0]!.keys[0]).toMatchObject({ tick: 0, value: 50 });
  });

  it('K on the cut when the right clip has no such curve: the scene value, in the right clip', () => {
    const a = cutAsset();
    const t = target(a);
    (a.tracks[0] as { clips: { curves: unknown[] }[] }).clips[1]!.curves = [];
    expect(curveValueAt(a, t, 4000)).toBeNull();
    const r = addKeysAtPlayhead(a, TPF, [t], 4000, () => 99);
    expect(r.keys).toEqual([{ trackId: 'mv', clipId: 'R', curve: 'transform.t:0', tick: 0 }]);
  });

  it('the end of the last clip still reads that clip', () => {
    const a = cutAsset();
    expect(curveValueAt(a, target(a), 8000)).toBe(50);
  });
});
