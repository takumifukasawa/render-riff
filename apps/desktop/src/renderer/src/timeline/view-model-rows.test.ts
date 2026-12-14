import { describe, expect, it } from 'vitest';
import { createSceneRegistry, registerComponentType } from '@render-riff/scene';
import { createTimelineAsset } from '@render-riff/timeline';
import { ent, sampleAsset, sceneOf } from './view-model-fixtures';
import {
  buildRows,
  createFlattenMemo,
  createRowsMemo,
  flattenRows,
  type Row,
} from './view-model-rows';

const scene = sceneOf(ent('e1', 'Cam', ['light']), ent('e2', 'Other'));
const base = { asset: sampleAsset(), scene, declaredParams: new Set(['post.bloom']) };
const find = (rows: Row[], id: string): Row | undefined => {
  for (const r of rows) {
    if (r.id === id) return r;
    const c = find(r.children, id);
    if (c) return c;
  }
  return undefined;
};

describe('buildRows', () => {
  const rows = buildRows(base);
  it('groups tracks under one binding row, params at top level', () => {
    expect(rows.map((r) => [r.id, r.kind])).toEqual([
      ['binding:Cam', 'binding'],
      ['param:p1', 'param'],
    ]);
    const cam = rows[0]!;
    expect(cam.entityId).toBe('e1');
    expect(cam.children.map((c) => [c.kind, c.label])).toEqual([
      ['property', 'Position'],
      ['property', 'light intensity'],
      ['activation', 'Activation'],
      ['event', 'Events'],
    ]);
    expect(cam.children[0]!.children.map((c) => c.label)).toEqual(['x', 'y']);
    expect(cam.children[0]!.depth).toBe(1);
    expect(cam.children[0]!.children[0]!.depth).toBe(2);
  });
  it('merges the same curve across clips and makes keys absolute and sorted', () => {
    const x = find(rows, 'binding:Cam/prop:transform.t/ch:0')!;
    expect(x.keys.map((k) => k.tick)).toEqual([4000, 8000, 12000, 20000]);
    expect(x.clips.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(x.clips[0]).toMatchObject({ easeIn: 800, easeOut: 400, preExtrapolation: 'hold' });
    expect(new Set(x.keys.map((k) => k.id)).size).toBe(4);
  });
  it('a parent carries the union of its children (sorted), including markers', () => {
    const cam = rows[0]!;
    expect(cam.keys.map((k) => k.tick)).toEqual([4000, 4000, 6000, 6000, 8000, 12000, 20000]);
    expect(cam.keys.filter((k) => k.kind === 'marker')).toHaveLength(1);
    expect(cam.clips.map((c) => c.id)).toEqual(['a1', 'c1', 'c2']);
    const pos = cam.children[0]!;
    expect(pos.keys).toHaveLength(5);
  });
  it('activation defaults to no extrapolation', () => {
    expect(find(rows, 'binding:Cam/activation:act')!.clips[0]!.preExtrapolation).toBe('none');
  });
  it('has no problems when everything resolves', () => {
    const all: Row[] = [];
    const walk = (r: Row): void => (all.push(r), r.children.forEach(walk));
    rows.forEach(walk);
    expect(all.filter((r) => r.problem)).toEqual([]);
  });
});

describe('problems', () => {
  it('unresolved binding propagates to the children', () => {
    const rows = buildRows({ ...base, scene: sceneOf(ent('e2', 'Other')) });
    const cam = rows[0]!;
    expect(cam.problem?.kind).toBe('unresolved');
    expect(cam.children.every((c) => c.problem?.kind === 'unresolved')).toBe(true);
    expect(find(rows, 'binding:Cam/prop:transform.t/ch:1')!.problem?.kind).toBe('unresolved');
  });
  it('duplicate name is its own kind (0029 D4), unless the director binds it', () => {
    const dup = sceneOf(ent('e1', 'Cam', ['light']), ent('e3', 'Cam'));
    expect(buildRows({ ...base, scene: dup })[0]!.problem?.kind).toBe('duplicate-name');
    const ok = buildRows({ ...base, scene: dup, director: { bindings: { Cam: 'e3' } } })[0]!;
    expect(ok.problem).toBeNull();
    expect(ok.entityId).toBe('e3');
  });
  it('a component the entity lacks marks the property row only', () => {
    const rows = buildRows({ ...base, scene: sceneOf(ent('e1', 'Cam')) });
    expect(find(rows, 'binding:Cam/prop:light/intensity')!.problem?.kind).toBe('unresolved');
    expect(find(rows, 'binding:Cam/prop:transform.t')!.problem).toBeNull();
    expect(rows[0]!.problem).toBeNull();
  });
  it('undeclared param is unsupported; unknown declared list means no problem', () => {
    expect(buildRows({ ...base, declaredParams: new Set() })[1]!.problem?.kind).toBe('unsupported');
    expect(buildRows({ ...base, declaredParams: null })[1]!.problem).toBeNull();
  });
  it('no scene reports no binding problems', () => {
    expect(buildRows({ ...base, scene: null })[0]!.problem).toBeNull();
  });
});

describe('flattenRows', () => {
  const rows = buildRows(base);
  it('lists expanded rows, summary only on leaves and collapsed rows', () => {
    const flat = flattenRows(rows, new Set());
    expect(flat.map((f) => f.index)).toEqual(flat.map((_, i) => i));
    expect(flat[0]).toMatchObject({ expanded: true, drawKeys: false, drawClips: false });
    expect(flat.find((f) => f.row.id.endsWith('ch:0'))!.drawKeys).toBe(true);
    const collapsed = flattenRows(rows, new Set(['binding:Cam']));
    expect(collapsed.map((f) => f.row.id)).toEqual(['binding:Cam', 'param:p1']);
    expect(collapsed[0]).toMatchObject({
      expanded: false,
      drawKeys: true,
      drawClips: true,
      hasChildren: true,
    });
  });
});

describe('memo', () => {
  it('rebuilds only when an input identity changes', () => {
    const m = createRowsMemo();
    const a = m(base);
    expect(m({ ...base })).toBe(a);
    expect(m({ ...base, asset: sampleAsset() })).not.toBe(a);
    const f = createFlattenMemo();
    const c = new Set<string>();
    const x = f(a, c);
    expect(f(a, c)).toBe(x);
    expect(f(a, new Set())).not.toBe(x);
  });
});

describe('RC2 M3: colour props of components are r / g / b', () => {
  const registry = createSceneRegistry();
  registerComponentType(registry, {
    id: 'spin',
    label: 'Spin',
    owner: 'project',
    addable: true,
    defaultData: () => ({}),
    props: [
      { key: 'tint', kind: 'color', label: 'Tint', default: [1, 1, 1] },
      { key: 'axis', kind: 'vec3', label: 'Axis', default: [0, 1, 0] },
    ],
  });
  const key = { tick: 0, value: 0, interpolation: 'linear' as const };
  const asset = createTimelineAsset(24_000);
  asset.tracks = [
    {
      id: 'mv',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'c',
          start: 0,
          duration: 1000,
          curves: [0, 1, 2].flatMap((channel) => [
            { component: 'spin', property: 'tint', channel, keys: [key] },
            { component: 'spin', property: 'axis', channel, keys: [key] },
          ]),
        },
      ],
    },
  ];
  it('by the registry prop kind, never by name', () => {
    const rows = buildRows({ asset, scene, declaredParams: null, registry });
    const cam = rows[0]!;
    const labels = (label: string) =>
      cam.children.find((c) => c.label === `spin ${label}`)!.children.map((c) => c.label);
    expect(labels('tint')).toEqual(['r', 'g', 'b']);
    expect(labels('axis')).toEqual(['x', 'y', 'z']);
  });
});
