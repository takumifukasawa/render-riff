// M2b-3: the timeline editor and the params a mesh's material declares: `+ Track`, Record, labels.
import { afterEach, describe, expect, it } from 'vitest';
import {
  resolveMaterialValues,
  type Entity,
  type MaterialDeclaration,
  type MaterialParam,
} from '@render-riff/scene';
import { appSceneRegistry as registry } from '../scene/app-registry';
import { addTrackFromChoice, entityCurveValue, entityTrackChoices } from './edit-tracks';
import { gestureAsset } from './gesture-fixtures';
import { recordableField } from './record';
import { shownFieldValue } from './record-session';
import { bindingTrackGroups } from './track-menus';
import { componentPropLabel, isColorPropCurve } from './view-model-rows';
import { ent } from './view-model-fixtures';

const param = (name: string, type: MaterialParam['type'], size = 1): MaterialParam => ({
  ...{ name, type, size, offset: 0, default: new Array<number>(size).fill(0.5) },
  ...{ min: null, max: null, unit: null, doc: '' },
});
const declaration: MaterialDeclaration = {
  doc: null,
  params: [
    param('uv', 'vec2', 2),
    param('tint', 'vec3', 3),
    param('n', 'int'),
    param('on', 'bool'),
  ],
};
const know = () => {
  registry.materials = {
    revision: () => 1,
    declarations: () => 1,
    of: () => ({
      values: resolveMaterialValues({ roughness: 0.3, tint: [2, 3, 4] }, declaration),
      declaration,
    }),
  };
};
afterEach(() => {
  registry.materials = null;
});

const cube: Entity = {
  ...ent('m', 'Cube'),
  components: [{ id: 'm1', type: 'mesh', data: { kind: 'cube', material: 'a' } }],
};
const path = (...p: (string | number)[]) => ['components', 'm1', 'data', ...p];

describe('a mesh and its material', () => {
  it('+ Track offers the built-in values, and the number / vector params once they are known', () => {
    const offered = () =>
      entityTrackChoices(cube, registry).flatMap((c) =>
        c.kind === 'component' ? [[c.label, c.property, c.channels]] : [],
      );
    const builtin = [
      ['Mesh Colour', 'color', 3],
      ['Mesh Roughness', 'params.roughness', 0],
      ['Mesh Metallic', 'params.metallic', 0],
      ['Mesh Emissive', 'params.emissive', 3],
      ['Mesh Emissive Intensity', 'params.emissiveIntensity', 0],
    ];
    expect(offered()).toEqual(builtin);
    know();
    expect(offered()).toEqual([
      ...builtin,
      ['Mesh uv', 'params.uv', 2],
      ['Mesh tint', 'params.tint', 3],
      ['Mesh n', 'params.n', 0],
    ]);
    const group = bindingTrackGroups(cube, registry, gestureAsset(), 'Cube').find(
      (g) => g.id === 'mesh',
    )!;
    expect(group.items.map((i) => i.label)).toEqual([
      ...['Colour', 'Roughness', 'Metallic', 'Emissive', 'Emissive Intensity', 'uv', 'tint', 'n'],
    ]);
  });

  it('a new track starts from the material value', () => {
    know();
    const choice = entityTrackChoices(cube, registry).find((c) => c.label === 'Mesh tint')!;
    const r = addTrackFromChoice(gestureAsset(), choice, {
      binding: 'Cube',
      entity: cube,
      playheadTick: 0,
      tpf: 1000,
    });
    expect(JSON.stringify(r)).toMatch(/"channel":1,"keys":\[\{"tick":0,"value":3,/);
    const curve = { component: 'mesh', property: 'params.roughness' };
    expect(entityCurveValue(cube, curve as never)).toBe(0.3);
  });

  it('Record takes them by channel; a bool, an unknown name and a param not known do not record', () => {
    expect(recordableField(cube, registry, path('params', 'uv', 1))).toHaveProperty('problem');
    know();
    expect(recordableField(cube, registry, path('params', 'uv', 1))).toEqual({
      base: { component: 'mesh', property: 'params.uv' },
      channels: 2,
      channel: 1,
      prop: 'uv',
    });
    expect(recordableField(cube, registry, path('params', 'n'))).toMatchObject({ channels: 0 });
    const intensity = recordableField(cube, registry, path('params', 'emissiveIntensity'));
    expect(intensity).toMatchObject({ channels: 0 });
    for (const p of [path('params', 'uv', 2), path('params', 'on'), path('params', 'nope')])
      expect(recordableField(cube, registry, p)).toHaveProperty('problem');
    expect(shownFieldValue(cube, path('params', 'tint'))).toEqual([2, 3, 4]);
    expect(shownFieldValue(cube, path('params', 'tint', 2))).toBe(4);
  });

  it('a declared param has its own name in the rows, with x y z channels', () => {
    expect(componentPropLabel('mesh', 'params.tint', registry)).toBe('Mesh tint');
    expect(componentPropLabel('mesh', 'params.emissive', registry)).toBe('Mesh Emissive');
    expect(componentPropLabel('mesh', 'params.emissiveIntensity', registry)).toBe(
      'Mesh Emissive Intensity',
    );
    expect(isColorPropCurve({ component: 'mesh', property: 'params.tint' }, registry)).toBe(false);
    expect(isColorPropCurve({ component: 'mesh', property: 'color' }, registry)).toBe(true);
  });
});
