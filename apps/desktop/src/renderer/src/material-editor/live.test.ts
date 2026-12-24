// M3c: the live values of the materials as the editor knows them between two ticks.
import { afterEach, describe, expect, it } from 'vitest';
import type { Entity, MaterialParam } from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import { createMaterialAnswers } from '../scene/editor-materials';
import type { MaterialsReport } from '../host/protocol/material-report';
import { entityCurveValue } from '../timeline/edit-tracks';
import { shownFieldValue } from '../timeline/record-session';
import {
  createMaterialLive,
  liveMaterialValue,
  liveWrites,
  noteFileValues,
  settleMaterialLive,
  tickMaterialLive,
} from './live';

const rough = { name: 'roughness', vec4: false };
const uv = { name: 'uv', vec4: true };
const post = (o: Record<string, unknown>) => ({ post: { 'grade.gain': 1, ...o } as never });
const at = (roughness: number) => post({ 'material.a.roughness': roughness });

describe('the live value of a material', () => {
  it('is the one of the last tick; none without an output or for a material not in use', () => {
    const s = createMaterialLive();
    expect(liveMaterialValue(s, 'a', rough)).toBeNull();
    tickMaterialLive(s, at(0.4), 0);
    expect(liveMaterialValue(s, 'a', rough)).toBe(0.4);
    expect(liveMaterialValue(s, 'b', rough)).toBeNull();
    expect(liveWrites(s, 'b', rough, 1)).toEqual([]);
    const { revision } = s;
    tickMaterialLive(s, at(0.4), 250);
    expect(s.revision).toBe(revision);
    tickMaterialLive(s, null, 500);
    expect(liveMaterialValue(s, 'a', rough)).toBeNull();
  });

  it('a vec4 is four params', () => {
    const s = createMaterialLive();
    const v = { 'material.a.uv_x': 1, 'material.a.uv_y': 2, 'material.a.uv_z': 3 };
    tickMaterialLive(s, post(v), 0);
    expect(liveMaterialValue(s, 'a', uv)).toBeNull();
    tickMaterialLive(s, post({ ...v, 'material.a.uv_w': 4 }), 0);
    expect(liveMaterialValue(s, 'a', uv)).toEqual([1, 2, 3, 4]);
    expect(liveWrites(s, 'a', uv, [5, 6, 7, 8]).at(-1)).toEqual({
      id: 'material.a.uv_w',
      value: 8,
    });
  });

  it('a value just written counts until a tick has it, or its time is over', () => {
    const s = createMaterialLive();
    tickMaterialLive(s, at(0.4), 0);
    settleMaterialLive(s, 'a', rough, 0.9, 0);
    tickMaterialLive(s, at(0.4), 250);
    expect(liveMaterialValue(s, 'a', rough)).toBe(0.9);
    tickMaterialLive(s, at(0.9), 500);
    tickMaterialLive(s, at(0.2), 750);
    expect(liveMaterialValue(s, 'a', rough)).toBe(0.2);
    settleMaterialLive(s, 'a', rough, 0.9, 750);
    tickMaterialLive(s, at(0.2), 2000);
    expect(liveMaterialValue(s, 'a', rough)).toBe(0.2);
  });

  it('is not known from a change of the file value to the next tick; an older write is over', () => {
    const s = createMaterialLive();
    noteFileValues(s, 'doc', 'a', { roughness: 0.4 });
    tickMaterialLive(s, at(0.4), 0);
    noteFileValues(s, 'doc', 'a', { roughness: 0.4 });
    expect(liveMaterialValue(s, 'a', rough)).toBe(0.4);
    settleMaterialLive(s, 'a', rough, 0.7, 0);
    noteFileValues(s, 'doc', 'a', { roughness: 0.7 });
    expect(liveMaterialValue(s, 'a', rough)).toBe(0.7);
    noteFileValues(s, 'doc', 'a', { roughness: 0.4 });
    expect(liveMaterialValue(s, 'a', rough)).toBeNull();
    tickMaterialLive(s, at(0.4), 250);
    expect(liveMaterialValue(s, 'a', rough)).toBe(0.4);
  });
});

describe('a mesh of the material', () => {
  afterEach(() => {
    appSceneRegistry.materials = null;
  });

  it('+ Track and the first key of Record take the value the mesh is drawn with', () => {
    const param: MaterialParam = {
      ...{ name: 'width', type: 'float', default: [0.1], min: 0, max: 1 },
      ...{ unit: null, doc: '', offset: 0, size: 1 },
    };
    const report: MaterialsReport = {
      files: [],
      project: ['a'],
      materials: [
        {
          ...{ id: 'a', state: 'ok', problem: null, shader: 'a.glsl' },
          values: { roughness: 0.3, width: 0.1 },
          declaration: { doc: null, params: [param] },
        },
      ],
    };
    const live = createMaterialLive();
    const materials = createMaterialAnswers(() => report, live);
    appSceneRegistry.materials = materials;
    const mesh = (params?: object): Entity =>
      ({
        ...{ id: 'm', name: 'Cube', parent: null, enabled: true },
        transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
        components: [
          {
            id: 'm1',
            type: 'mesh',
            data: { kind: 'cube', material: 'a', ...(params && { params }) },
          },
        ],
      }) as never;
    const curve = (property: string) => ({ component: 'mesh', property }) as never;
    const path = ['components', 'm1', 'data', 'params', 'width'];
    expect(entityCurveValue(mesh(), curve('params.width'))).toBe(0.1);
    const before = [materials.revision(), materials.declarations()];

    tickMaterialLive(live, post({ 'material.a.width': 0.8, 'material.a.roughness': 0.6 }), 0);
    expect(entityCurveValue(mesh(), curve('params.width'))).toBe(0.8);
    expect(entityCurveValue(mesh(), curve('params.roughness'))).toBe(0.6);
    expect(shownFieldValue(mesh(), path)).toBe(0.8);
    // the values moved, the declarations did not
    expect(materials.revision()).not.toBe(before[0]);
    expect(materials.declarations()).toBe(before[1]);
    // the mesh's own value still wins
    expect(entityCurveValue(mesh({ width: 0.2 }), curve('params.width'))).toBe(0.2);
  });
});
