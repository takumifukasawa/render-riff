// M3R1 (S5): colours of materials are r g b in the timeline: param tracks and a mesh's own curves.
import { afterEach, expect, it } from 'vitest';
import type { MaterialDeclaration, MaterialParam } from '@render-riff/scene';
import { createTimelineAsset, type TimelineAsset } from '@render-riff/timeline';
import type { DeclaredParam } from '../host/protocol';
import type { MaterialsReport } from '../host/protocol/material-report';
import { appSceneRegistry as registry } from '../scene/app-registry';
import { colourParamIds, meshColourCurves } from './colour-curves';
import { curveLabelOf } from './curve-draw';
import { toShownCurves } from './curve-view';
import { ent } from './view-model-fixtures';
import { buildRows, colourCurveKey } from './view-model-rows';

const vec3 = (name: string, over: Partial<MaterialParam> = {}): MaterialParam => ({
  ...{ name, type: 'vec3', size: 3, offset: 0, default: [0, 0, 0] },
  ...{ min: null, max: null, unit: null, doc: '' },
  ...over,
});
const declaration: MaterialDeclaration = {
  doc: null,
  params: [vec3('glow', { ui: 'color' }), vec3('dir')],
};
const report: MaterialsReport = {
  files: [],
  project: ['a'],
  materials: [{ id: 'a', state: 'ok', problem: null, shader: 'a.glsl', values: {}, declaration }],
};
const decl = (id: string, type: DeclaredParam['type'] = 'vec3'): DeclaredParam => ({
  ...{ id, type, range: null, tuple: 3, value: [0, 0, 0] },
});
afterEach(() => {
  registry.materials = null;
});

it('params: declared as color, the built-in colours of a material, and its marked params', () => {
  const list = [
    decl('bloom.tint', 'color'),
    ...['color', 'emissive', 'glow', 'dir'].map((n) => decl(`material.a.${n}`)),
    decl('post.x.color'),
  ];
  expect(colourParamIds(list, report)).toEqual([
    ...['bloom.tint', 'material.a.color', 'material.a.emissive', 'material.a.glow'],
  ]);
  expect(colourParamIds(list, null)).not.toContain('material.a.glow');
});

it("a mesh's curves on a marked param are r g b in the rows and at the curve's end", () => {
  registry.materials = {
    ...{ revision: () => 1, declarations: () => 1 },
    of: (id) => ({ values: null, declaration: id === 'a' ? declaration : null }),
  };
  const mesh = (id: string, name: string, material: string) => ({
    ...ent(id, name),
    components: [{ id: `${id}1`, type: 'mesh', data: { kind: 'cube', material } }],
  });
  const scene = { entities: [mesh('m', 'Cube', 'a'), mesh('n', 'Other', 'b')] } as never;
  const asset: TimelineAsset = createTimelineAsset(24_000);
  const keys = [{ tick: 0, value: 0, interpolation: 'linear' as const }];
  const curve = (property: string) =>
    [0, 1, 2].map((channel) => ({ component: 'mesh', property, channel, keys }));
  const track = (id: string, binding: string) => ({
    ...{ id, kind: 'property' as const, binding },
    clips: [
      {
        ...{ id: 'c', start: 0, duration: 1000 },
        curves: [...curve('params.glow'), ...curve('params.dir')],
      },
    ],
  });
  asset.tracks = [track('t', 'Cube'), track('u', 'Other')];
  const colorParams = new Set(meshColourCurves(asset, scene, undefined, registry));
  expect([...colorParams]).toEqual([colourCurveKey('t', 'mesh', 'params.glow')]);

  const rows = buildRows({ asset, scene, declaredParams: null, colorParams, registry });
  const letters = (binding: number, prop: number) =>
    rows[binding]!.children[prop]!.children.map((r) => r.label).join('');
  expect([letters(0, 0), letters(0, 1), letters(1, 0)]).toEqual(['rgb', 'xyz', 'xyz']);
  const [g, x] = ['params.glow:1', 'params.dir:0'].map(
    (c) => toShownCurves([{ trackId: 't', curve: `mesh/${c}` }], asset)[0]!,
  );
  expect(curveLabelOf(asset, g!, colorParams, registry)).toBe('g');
  expect(curveLabelOf(asset, x!, colorParams, registry)).toBe('x');
});
