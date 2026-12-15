import { describe, expect, it } from 'vitest';
import {
  createSceneRegistry,
  registerComponentType,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { createTimelineAsset, type TimelineAsset, type TimelineTrack } from '@render-riff/timeline';
import type { DeclaredParam } from '../host/protocol';
import {
  bindingTrackGroups,
  entityPicks,
  highlightRanges,
  paramPickTree,
  searchTrackPicker,
  trackPickerModel,
  type ParamPickNode,
} from './track-menus';

import { componentPropLabel } from './view-model-rows';

/** AT1 (decision 0036 §2 / §3 / §4 / §5): the `+ Track` picker model and the per-row property list. */

const registry = createSceneRegistry();
registerComponentType(registry, {
  id: 'light',
  label: 'Light',
  owner: 'core',
  primary: true,
  addable: true,
  defaultData: () => ({ intensity: 1 }),
  props: [
    { key: 'enabled', kind: 'boolean', label: 'Enabled', default: true },
    { key: 'intensity', kind: 'number', label: 'Intensity', default: 1 },
    { key: 'color', kind: 'color', label: 'Colour', default: [1, 1, 1] },
  ],
});
registerComponentType(registry, {
  id: 'spin',
  label: 'Spin',
  owner: 'project',
  addable: true,
  defaultData: () => ({ speed: 1 }),
  props: [
    { key: 'speed', kind: 'number', label: 'Speed', default: 1 },
    { key: 'name', kind: 'string', label: 'Name', default: '' },
  ],
});

const T = { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] };
const ent = (
  id: string,
  name: string,
  parent: string | null = null,
  components: Entity['components'] = [],
): Entity => ({ id, name, parent, transform: T, components }) as unknown as Entity;
const sceneOf = (...entities: Entity[]): Scene => ({ version: 6, entities }) as unknown as Scene;

const asset = (tracks: TimelineTrack[] = []): TimelineAsset => {
  const a = createTimelineAsset(48_000);
  a.tracks = tracks;
  return a;
};
const prop = (id: string, binding: string, curves: string[] = []): TimelineTrack => ({
  id,
  kind: 'property',
  binding,
  clips: curves.length
    ? [
        {
          id: `${id}c`,
          start: 0,
          duration: 48_000,
          curves: curves.map((property) => ({ property, keys: [] })),
        } as never,
      ]
    : [],
});
const paramTrack = (id: string, param: string): TimelineTrack => ({
  id,
  kind: 'param',
  param,
  clips: [],
});

const dp = (id: string, type: DeclaredParam['type'] = 'float'): DeclaredParam => ({
  id,
  type,
  range: null,
  tuple: type === 'color' ? 3 : 0,
  value: 0,
});

describe('entityPicks (0036 §2)', () => {
  const scene = sceneOf(
    ent('a', 'Root'),
    ent('b', 'Child', 'a'),
    ent('c', 'Other'),
    ent('d', 'Grand', 'b'),
  );

  it('lists every entity in hierarchy order with its depth', () => {
    const picks = entityPicks(scene, [], asset());
    expect(picks.map((p) => [p.id, p.depth])).toEqual([
      ['a', 0],
      ['b', 1],
      ['d', 2],
      ['c', 0],
    ]);
  });

  it('puts the Hierarchy selection first and active; the rest keep hierarchy order', () => {
    const picks = entityPicks(scene, ['d', 'c'], asset());
    expect(picks.map((p) => p.id)).toEqual(['d', 'c', 'a', 'b']);
    expect(picks.map((p) => p.selected)).toEqual([true, true, false, false]);
    // a selected entity is listed once, flat (its place is the top block)
    expect(picks[0]!.depth).toBe(0);
  });

  it('ignores selected ids that are not in the scene', () => {
    expect(entityPicks(scene, ['zz'], asset()).map((p) => p.id)).toEqual(['a', 'b', 'd', 'c']);
  });

  it('taken: a binding that resolves by name', () => {
    const picks = entityPicks(scene, [], asset([prop('t', 'Child', ['transform.t'])]));
    expect(picks.filter((p) => p.taken).map((p) => p.id)).toEqual(['b']);
    expect(picks.find((p) => p.id === 'b')!.reason).toBe('Already in the timeline');
  });

  it('taken: a clipless placeholder, an activation and an event track count too', () => {
    const tracks: TimelineTrack[] = [
      prop('p', 'Root'),
      { id: 'act', kind: 'activation', binding: 'Other', clips: [] },
      { id: 'ev', kind: 'event', binding: 'Grand', markers: [] },
    ];
    const taken = entityPicks(scene, [], asset(tracks)).filter((p) => p.taken);
    expect(taken.map((p) => p.id).sort()).toEqual(['a', 'c', 'd']);
  });

  it('taken: a param track never takes an entity', () => {
    expect(entityPicks(scene, [], asset([paramTrack('x', 'Root')])).some((p) => p.taken)).toBe(
      false,
    );
  });

  it('taken: the director table first (a binding name that is not the entity name)', () => {
    const director = { bindings: { Hero: 'c' } };
    const picks = entityPicks(scene, [], asset([prop('t', 'Hero')]), director);
    expect(picks.filter((p) => p.taken).map((p) => p.id)).toEqual(['c']);
  });

  it('taken: the table wins over a same-named entity', () => {
    const director = { bindings: { Root: 'c' } };
    const picks = entityPicks(scene, [], asset([prop('t', 'Root')]), director);
    expect(picks.filter((p) => p.taken).map((p) => p.id)).toEqual(['c']);
  });

  it('duplicates: two entities named Cube both show; one binding takes both', () => {
    const dup = sceneOf(ent('x', 'Cube'), ent('y', 'Cube'));
    expect(entityPicks(dup, [], asset()).map((p) => p.taken)).toEqual([false, false]);
    const after = entityPicks(dup, [], asset([prop('t', 'Cube')]));
    expect(after.map((p) => p.taken)).toEqual([true, true]);
  });

  it('a renamed entity (the binding names nothing) shows as not taken', () => {
    const picks = entityPicks(scene, [], asset([prop('t', 'Old name')]));
    expect(picks.some((p) => p.taken)).toBe(false);
  });
});

describe('paramPickTree (0036 §4)', () => {
  const labels = (nodes: readonly ParamPickNode[]): string[] =>
    nodes.map((n) => (n.kind === 'level' ? `${n.label}/` : n.label));

  it('splits at dots and merges single-child levels', () => {
    const tree = paramPickTree(
      [
        dp('vfx.free-particles.opacity'),
        dp('vfx.free-particles.size'),
        dp('vfx.mode'),
        dp('camera.fov'),
      ],
      asset(),
    );
    expect(labels(tree)).toEqual(['vfx/', 'camera.fov']);
    const vfx = tree[0]!;
    if (vfx.kind !== 'level') throw new Error('level expected');
    expect(labels(vfx.children)).toEqual(['free-particles/', 'mode']);
    const free = vfx.children[0]!;
    if (free.kind !== 'level') throw new Error('level expected');
    expect(labels(free.children)).toEqual(['opacity', 'size']);
  });

  it('merges a chain of lone levels into one leaf label', () => {
    const tree = paramPickTree([dp('a.b.c.d')], asset());
    expect(labels(tree)).toEqual(['a.b.c.d']);
    const leaf = tree[0]!;
    expect(leaf.kind === 'leaf' && leaf.id).toBe('a.b.c.d');
  });

  it('merges a lone level into its lone child level too (label joined with a dot)', () => {
    const tree = paramPickTree([dp('fx.glow.a'), dp('fx.glow.b')], asset());
    expect(labels(tree)).toEqual(['fx.glow/']);
  });

  it('an id that is a leaf and a prefix shows a leaf and a level side by side', () => {
    const tree = paramPickTree([dp('bloom'), dp('bloom.intensity'), dp('bloom.radius')], asset());
    expect(labels(tree)).toEqual(['bloom/', 'bloom']);
  });

  it('leaf and prefix with one child: no merge (both stay)', () => {
    const tree = paramPickTree([dp('bloom'), dp('bloom.intensity')], asset());
    expect(labels(tree)).toEqual(['bloom', 'bloom.intensity']);
  });

  it('orders levels first (by name), then leaves in declared order', () => {
    const tree = paramPickTree(
      [dp('zed'), dp('beta.x'), dp('beta.y'), dp('alpha'), dp('alpha2.p'), dp('alpha2.q')],
      asset(),
    );
    expect(labels(tree)).toEqual(['alpha2/', 'beta/', 'zed', 'alpha']);
  });

  it('a vector / colour param is one leaf; non-keyable params are left out', () => {
    const tree = paramPickTree(
      [dp('grade.tint', 'color'), dp('grade.flag', 'bool'), dp('grade.mode', 'enum')],
      asset(),
    );
    expect(labels(tree)).toEqual(['grade.tint']);
  });

  it('marks a param that has a track taken, with the UX2 reason', () => {
    const tree = paramPickTree(
      [dp('post.bloom'), dp('post.blur')],
      asset([paramTrack('t', 'post.bloom')]),
    );
    const post = tree[0]!;
    if (post.kind !== 'level') throw new Error('level expected');
    expect(post.children.map((c) => c.kind === 'leaf' && [c.id, c.taken, c.reason])).toEqual([
      ['post.bloom', true, 'Already has a track'],
      ['post.blur', false, undefined],
    ]);
  });

  it('a leaf carries a TrackChoice that addTrackFromChoice understands', () => {
    const leaf = paramPickTree([dp('post.bloom')], asset())[0]!;
    expect(leaf.kind === 'leaf' && leaf.choice).toMatchObject({
      kind: 'param',
      id: 'param:post.bloom',
    });
  });
});

describe('bindingTrackGroups (0036 §3)', () => {
  const e = ent('e1', 'Lamp', null, [
    { id: 'L', type: 'light', data: { kind: 'point', intensity: 1 } },
    { id: 's1', type: 'spin', data: {} },
    { id: 's2', type: 'spin', data: {} },
  ] as never);

  it('groups like the Inspector: Transform, the primary, each component, Activation', () => {
    const groups = bindingTrackGroups(e, registry, asset(), 'Lamp');
    expect(groups.map((g) => g.label)).toEqual([
      'Transform',
      'Light',
      'Spin',
      'Spin 2',
      'Activation',
    ]);
    expect(groups[0]!.items.map((i) => i.label)).toEqual(['Position', 'Rotation', 'Scale']);
    // registry property labels, no group prefix; `enabled` and non-numeric props are left out
    expect(groups[1]!.items.map((i) => i.label)).toEqual(['Intensity', 'Colour']);
    expect(groups[2]!.items.map((i) => i.label)).toEqual(['Speed']);
    expect(groups[4]!.items.map((i) => i.label)).toEqual(['Activation']);
  });

  it('each item carries the TrackChoice (same ids as entityTrackChoices)', () => {
    const groups = bindingTrackGroups(e, registry, asset(), 'Lamp');
    expect(groups.flatMap((g) => g.items.map((i) => i.choice.id))).toEqual([
      'transform.t',
      'transform.r',
      'transform.s',
      'light/intensity',
      'light/color',
      'spin/speed',
      'spin#1/speed',
      'activation',
    ]);
  });

  it('RA1 (review S4): a group is titled with the label its created rows carry (the Inspector section)', () => {
    registerComponentType(registry, {
      id: 'lamp2',
      label: 'Lamp',
      owner: 'core',
      primary: true,
      addable: true,
      kinds: [{ id: 'point', label: 'Point' }],
      defaultData: () => ({}),
      props: [{ key: 'power', kind: 'number', label: 'Power', default: 1 }],
    } as never);
    const lamp = ent('e2', 'L2', null, [
      { id: 'P', type: 'lamp2', data: { kind: 'point' } },
      { id: 's1', type: 'spin', data: {} },
      { id: 's2', type: 'spin', data: {} },
    ] as never);
    const g = bindingTrackGroups(lamp, registry, asset(), 'L2');
    expect(g[1]!.label).toBe('Lamp');
    for (const group of g)
      for (const it of group.items)
        if (it.choice.kind === 'component')
          expect(componentPropLabel(it.choice.component, it.choice.property, registry)).toBe(
            `${group.label} ${it.label}`,
          );
  });

  it('taken items keep their place, disabled with "Already has a track" (UX2); by the row binding', () => {
    const a = asset([
      {
        id: 't',
        kind: 'property',
        binding: 'Lamp',
        clips: [
          {
            id: 'c',
            start: 0,
            duration: 48_000,
            curves: [
              { property: 'transform.r', keys: [] },
              { component: 'light', property: 'intensity', keys: [] },
            ],
          },
        ],
      } as never,
    ]);
    const groups = bindingTrackGroups(e, registry, a, 'Lamp');
    const items = groups.flatMap((g) => g.items);
    const state = (id: string) => items.find((i) => i.choice.id === id)!;
    expect(state('transform.r')).toMatchObject({ taken: true, reason: 'Already has a track' });
    expect(state('light/intensity').taken).toBe(true);
    expect(state('transform.t').taken).toBe(false);
    // another binding's tracks do not take them
    const other = bindingTrackGroups(e, registry, a, 'Elsewhere').flatMap((g) => g.items);
    expect(other.some((i) => i.taken)).toBe(false);
  });

  it('a group with no numeric props is left out', () => {
    const plain = ent('e3', 'Plain', null, [{ id: 'x', type: 'unknown-type', data: {} }] as never);
    expect(bindingTrackGroups(plain, registry, asset(), 'Plain').map((g) => g.label)).toEqual([
      'Transform',
      'Activation',
    ]);
  });
});

describe('trackPickerModel (0036 §2, §4)', () => {
  const scene = sceneOf(ent('a', 'Root'), ent('b', 'Child', 'a'));
  const base = {
    scene,
    selectedIds: ['b'],
    asset: asset(),
    director: null,
  };

  it('"Asking the output…" while params.declared has not answered', () => {
    const m = trackPickerModel({ ...base, params: null, outputLinked: true });
    expect(m.params.status).toBe('asking');
    expect(m.params.message).toBe('Asking the output…');
    expect(m.params.tree).toEqual([]);
  });

  it('"Start the output to list scene params" when no output is linked', () => {
    const m = trackPickerModel({ ...base, params: null, outputLinked: false });
    expect(m.params.status).toBe('no-output');
    expect(m.params.message).toBe('Start the output to list scene params');
  });

  it('"No keyable params" when the output declares none that can be keyed', () => {
    const m = trackPickerModel({ ...base, params: [dp('x.flag', 'bool')], outputLinked: true });
    expect(m.params.status).toBe('none');
    expect(m.params.message).toBe('No keyable params');
    expect(trackPickerModel({ ...base, params: [], outputLinked: true }).params.status).toBe(
      'none',
    );
  });

  it('ready: the tree, no message; entities first with the selection on top', () => {
    const m = trackPickerModel({ ...base, params: [dp('a.b'), dp('a.c')], outputLinked: true });
    expect(m.params.status).toBe('ready');
    expect(m.params.message).toBeNull();
    expect(m.params.tree).toHaveLength(1);
    expect(m.entities.map((p) => p.id)).toEqual(['b', 'a']);
    expect(m.activeEntityId).toBe('b');
  });

  it('no selection: no active entity', () => {
    const m = trackPickerModel({ ...base, selectedIds: [], params: null, outputLinked: true });
    expect(m.activeEntityId).toBeNull();
  });
});

describe('searchTrackPicker (0036 §5)', () => {
  const scene = sceneOf(ent('a', 'Main Camera'), ent('b', 'Cube'), ent('c', 'Cube light'));
  const params = [
    dp('vfx.free-particles.opacity'),
    dp('vfx.free-particles.size'),
    dp('vfx.pointcloudAvoid.color.alpha'),
    dp('vfx.pointcloudAvoid.color.red'),
    dp('camera.fov'),
  ];
  const model = trackPickerModel({
    scene,
    selectedIds: [],
    asset: asset([paramTrack('t', 'vfx.free-particles.size')]),
    director: null,
    params,
    outputLinked: true,
  });

  it('an empty query matches nothing (the tree shows instead)', () => {
    expect(searchTrackPicker(model, '')).toEqual([]);
    expect(searchTrackPicker(model, '   ')).toEqual([]);
  });

  it('matches param leaves on the displayed path and on the raw dotted id', () => {
    const byPath = searchTrackPicker(model, 'free-particles opacity');
    expect(byPath.map((r) => r.rawId)).toEqual(['vfx.free-particles.opacity']);
    // raw id across level boundaries
    const byRaw = searchTrackPicker(model, 'vfx.free');
    expect(byRaw.map((r) => r.rawId)).toEqual([
      'vfx.free-particles.opacity',
      'vfx.free-particles.size',
    ]);
  });

  it('words in any order, case-insensitive', () => {
    const r = searchTrackPicker(model, 'ALPHA color');
    expect(r.map((x) => x.rawId)).toEqual(['vfx.pointcloudAvoid.color.alpha']);
  });

  it('a merged leaf matches on its raw id', () => {
    expect(searchTrackPicker(model, 'camera.fov').map((r) => r.rawId)).toEqual(['camera.fov']);
  });

  it('results are a flat list of leaves with their path; taken ones stay with their reason', () => {
    const r = searchTrackPicker(model, 'vfx.free');
    expect(r[0]!.path).toEqual(['vfx', 'free-particles', 'opacity']);
    expect(r[1]).toMatchObject({ taken: true, reason: 'Already has a track' });
  });

  it('entities come first, matched on name; a level never appears', () => {
    const r = searchTrackPicker(model, 'cube');
    expect(r.map((x) => [x.kind, x.label])).toEqual([
      ['entity', 'Cube'],
      ['entity', 'Cube light'],
    ]);
  });

  it('no match: an empty list', () => {
    expect(searchTrackPicker(model, 'nothing-like-this')).toEqual([]);
  });

  it('every word must match', () => {
    expect(searchTrackPicker(model, 'camera nothing')).toEqual([]);
  });

  it('carries highlight ranges over the displayed text', () => {
    const [r] = searchTrackPicker(model, 'pointcloud alpha');
    expect(r!.kind).toBe('param');
    const shown = r!.path.join(' › ');
    expect(r!.ranges.map(([a, b]) => shown.slice(a, b))).toEqual(['pointcloud', 'alpha']);
  });
});

describe('highlightRanges', () => {
  it('finds each word, merges overlaps, ignores case', () => {
    expect(highlightRanges('Free-Particles', ['free', 'part'])).toEqual([
      [0, 4],
      [5, 9],
    ]);
    expect(highlightRanges('abcdef', ['abc', 'bcd'])).toEqual([[0, 4]]);
    expect(highlightRanges('abc', ['zzz'])).toEqual([]);
  });
});
