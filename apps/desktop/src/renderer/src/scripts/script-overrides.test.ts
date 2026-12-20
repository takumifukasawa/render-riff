import { describe, expect, it } from 'vitest';
import type { Entity, Scene } from '@render-riff/scene';
import {
  effectiveEntityOf,
  isScriptDrivenPath,
  mergeDrivenFields,
  timelineFieldsOf,
  scriptFieldOfPath,
  scriptDrivenOpIndex,
  scriptFieldsOf,
} from './script-overrides';
import {
  roleDataOf,
  rolePatchOf,
  rolePathOf,
  roleSpec,
  rot,
  testEntity,
  withRole,
} from '@render-riff/scene/src/test-builders';

describe('script overrides (editor side, SA04 / SA04b)', () => {
  const e = {
    entities: [
      { id: 'a', fields: ['transform.t'] },
      { id: 'b', fields: ['components.c-mesh.data.color'] },
    ],
  };
  it('gives the fields of one entity', () => {
    expect(scriptFieldsOf(e, 'b')).toEqual(['components.c-mesh.data.color']);
    expect(scriptFieldsOf(e, 'x')).toEqual([]);
    expect(scriptFieldsOf(null, 'a')).toEqual([]);
  });

  const cube: Entity = testEntity({
    id: 'a',
    name: 'A',
    parent: null,
    transform: { t: [0, 0.5, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [1, 1, 1] },
    components: [],
  });

  it('SA04b: the entity with the effective values of its overridden fields', () => {
    const p = { a: { transform: { t: [0, 1.5, 0] as [number, number, number] } } };
    const out = effectiveEntityOf(cube, p);
    expect(out.transform).toEqual({ t: [0, 1.5, 0], r: rot(), s: [1, 1, 1] });
    expect(roleDataOf(out)).toBe(roleDataOf(cube)); // untouched data is shared
    expect(cube.transform.t).toEqual([0, 0.5, 0]);
    expect(effectiveEntityOf(cube, { b: p.a })).toBe(cube);
    expect(effectiveEntityOf(cube, null)).toBe(cube);
  });

  it('SA04b: the field a row path edits, and whether a script writes it', () => {
    expect(scriptFieldOfPath(['transform', 't', 1])).toBe('transform.t');
    expect(scriptFieldOfPath(['transform', 'r'])).toBe('transform.r');
    expect(scriptFieldOfPath(rolePathOf('mesh', 'color', 0))).toBe('components.c-mesh.data.color');
    expect(scriptFieldOfPath(['name'])).toBeNull();
    // SA05c: a component data key
    expect(scriptFieldOfPath(['components', 'c1', 'data', 'speed'])).toBe(
      'components.c1.data.speed',
    );
    expect(scriptFieldOfPath(['components', 'c1', 'data', 'axis', 1])).toBe(
      'components.c1.data.axis',
    );
    expect(scriptFieldOfPath(['components', 'c1', 'data'])).toBeNull();
    expect(scriptFieldOfPath(['components', 0, 'data', 'speed'])).toBeNull();
    const fields = ['transform.t', 'components.c-light.data.intensity'];
    expect(isScriptDrivenPath(fields, ['transform', 't', 0])).toBe(true);
    expect(isScriptDrivenPath(fields, ['transform', 'r'])).toBe(false);
    expect(isScriptDrivenPath(fields, rolePathOf('light', 'intensity'))).toBe(true);
    expect(isScriptDrivenPath(fields, rolePathOf('light', 'range'))).toBe(false);
    expect(isScriptDrivenPath(undefined, ['transform', 't'])).toBe(false);
    expect(
      isScriptDrivenPath(['components.o.data.distance'], ['components', 'o', 'data', 'distance']),
    ).toBe(true);
    expect(
      isScriptDrivenPath(['components.o.data.distance'], ['components', 'o', 'data', 'yaw']),
    ).toBe(false);
  });

  it('SB07: nested data fields (the Post Process Volume): the field a row edits, driven rows', () => {
    expect(scriptFieldOfPath(rolePathOf('postProcess', 'bloom', 'intensity'))).toBe(
      'components.c-postProcess.data.bloom.intensity',
    );
    expect(scriptFieldOfPath(rolePathOf('postProcess', 'bloom', 'tint', 1))).toBe(
      'components.c-postProcess.data.bloom.tint',
    );
    expect(scriptFieldOfPath(['components', 'c1', 'data', 'cfg', 'size'])).toBe(
      'components.c1.data.cfg.size',
    );
    const fields = ['components.c-postProcess.data.bloom.intensity'];
    expect(isScriptDrivenPath(fields, rolePathOf('postProcess', 'bloom', 'intensity'))).toBe(true);
    expect(isScriptDrivenPath(fields, rolePathOf('postProcess', 'bloom', 'threshold'))).toBe(false);
    // a control editing the object holding a driven field is read-only too
    expect(isScriptDrivenPath(fields, rolePathOf('postProcess', 'bloom'))).toBe(true);
    expect(isScriptDrivenPath(fields, rolePathOf('mesh', 'bloomy'))).toBe(false);
    // the effective entity merges nested values
    const v: Entity = withRole(
      cube,
      roleSpec('postProcess', undefined, { bloom: { intensity: 1, threshold: 1 } }),
    );
    const out = effectiveEntityOf(v, { a: rolePatchOf(v, { bloom: { intensity: 6 } }) });
    expect(roleDataOf(out)['bloom']).toEqual({ intensity: 6, threshold: 1 });
  });

  it('SA05c: the effective values of overridden component props', () => {
    const e2: Entity = {
      ...cube,
      components: [{ id: 'sp', type: 'spin', data: { speed: 1, on: true } }],
    };
    const out = effectiveEntityOf(e2, { a: { components: { sp: { data: { speed: 4 } } } } });
    expect(out.components[0]!.data).toEqual({ speed: 4, on: true });
    expect(e2.components[0]!.data['speed']).toBe(1);
  });
});

describe('scriptDrivenOpIndex (decision 0023: the API refuses Play-time sets of driven fields)', () => {
  const driven = [
    { id: 'a', fields: ['transform.t'] },
    { id: 'b', fields: ['components.c-mesh.data.color', 'components.c-mesh.data.my.key'] },
    {
      id: 'v',
      fields: ['components.c-postProcess.data.bloom.intensity', 'components.n.data.cfg.size'],
    },
    { id: 'c', fields: ['components.sp.data.speed'] },
  ];
  const set = (id: string, path: (string | number)[]) => ({
    op: 'set' as const,
    id,
    path,
    value: 1,
  });
  it('finds the first set op on a driven field, its parent or a part of it', () => {
    expect(scriptDrivenOpIndex([set('a', ['transform', 't'])], driven)).toBe(0);
    expect(scriptDrivenOpIndex([set('a', ['name']), set('a', ['transform', 't', 1])], driven)).toBe(
      1,
    );
    expect(scriptDrivenOpIndex([set('a', ['transform'])], driven)).toBe(0);
    expect(scriptDrivenOpIndex([set('b', rolePathOf('mesh', 'color'))], driven)).toBe(0);
    // SB07: fields are nested (`components.c-mesh.data.my.key` = my -> key): the field, and a set of the
    // object holding it (the parent), are refused
    expect(scriptDrivenOpIndex([set('b', rolePathOf('mesh', 'my', 'key'))], driven)).toBe(0);
    expect(scriptDrivenOpIndex([set('b', rolePathOf('mesh', 'my'))], driven)).toBe(0);
    expect(
      scriptDrivenOpIndex([set('v', rolePathOf('postProcess', 'bloom', 'intensity'))], driven),
    ).toBe(0);
    expect(scriptDrivenOpIndex([set('v', rolePathOf('postProcess', 'bloom'))], driven)).toBe(0);
    expect(scriptDrivenOpIndex([set('v', ['components', 'n', 'data', 'cfg'])], driven)).toBe(0);
    expect(scriptDrivenOpIndex([set('b', ['components'])], driven)).toBe(0);
    // SA05c: a driven component prop, its component's whole data, the component list
    expect(scriptDrivenOpIndex([set('c', ['components', 'sp', 'data', 'speed'])], driven)).toBe(0);
    expect(scriptDrivenOpIndex([set('c', ['components', 'sp', 'data'])], driven)).toBe(0);
    expect(scriptDrivenOpIndex([set('c', ['components'])], driven)).toBe(0);
  });
  it('lets through fields no script writes, other entities and other ops', () => {
    expect(scriptDrivenOpIndex([set('a', ['transform', 's'])], driven)).toBe(-1);
    expect(scriptDrivenOpIndex([set('a', rolePathOf('mesh', 'color'))], driven)).toBe(-1);
    // SB07: a sibling of a driven nested field is not driven
    expect(
      scriptDrivenOpIndex([set('v', rolePathOf('postProcess', 'bloom', 'threshold'))], driven),
    ).toBe(-1);
    expect(scriptDrivenOpIndex([set('v', rolePathOf('postProcess', 'tonemap'))], driven)).toBe(-1);
    expect(
      scriptDrivenOpIndex([set('v', ['components', 'n', 'data', 'cfg', 'name'])], driven),
    ).toBe(-1);
    expect(scriptDrivenOpIndex([set('c', ['transform', 't'])], driven)).toBe(-1);
    expect(scriptDrivenOpIndex([set('c', ['components', 'sp', 'data', 'gain'])], driven)).toBe(-1);
    expect(scriptDrivenOpIndex([set('c', ['components', 'other', 'data', 'speed'])], driven)).toBe(
      -1,
    );
    expect(scriptDrivenOpIndex([{ op: 'remove', id: 'a' }], driven)).toBe(-1);
    expect(scriptDrivenOpIndex([set('a', ['transform', 't'])], [])).toBe(-1);
  });
});

describe('scriptDrivenOpIndex: a component addressed by index (RV02)', () => {
  const driven = [{ id: 'c', fields: ['components.sp.data.speed'] }];
  const scene = {
    entities: [
      {
        id: 'c',
        components: [
          { id: 'other', type: 'x', data: {} },
          { id: 'sp', type: 'spin', data: { speed: 1 } },
        ],
      },
    ],
  } as unknown as Scene;
  const set = (path: (string | number)[]) => ({ op: 'set' as const, id: 'c', path, value: 1 });
  it('resolves the index to the component id on the Play scene', () => {
    expect(scriptDrivenOpIndex([set(['components', 1, 'data', 'speed'])], driven, scene)).toBe(0);
    expect(scriptDrivenOpIndex([set(['components', 1, 'data'])], driven, scene)).toBe(0);
    expect(scriptDrivenOpIndex([set(['components', 1])], driven, scene)).toBe(0);
    expect(scriptDrivenOpIndex([set(['components', 0, 'data', 'speed'])], driven, scene)).toBe(-1);
    expect(scriptDrivenOpIndex([set(['components', 1, 'data', 'gain'])], driven, scene)).toBe(-1);
    expect(scriptDrivenOpIndex([set(['components', 5, 'data', 'speed'])], driven, scene)).toBe(-1);
  });
});

describe('TL11: the timeline layer held fields (editor side)', () => {
  it('timelineFieldsOf reads the timeline set of the event per entity', () => {
    const e = {
      entities: [{ id: 'a', fields: ['transform.t'] }],
      timeline: [{ id: 'b', fields: ['transform.r'] }],
    };
    expect(timelineFieldsOf(e, 'b')).toEqual(['transform.r']);
    expect(timelineFieldsOf(e, 'a')).toEqual([]);
    expect(timelineFieldsOf({ entities: [] }, 'a')).toEqual([]);
    expect(timelineFieldsOf(null, 'a')).toEqual([]);
  });

  it('mergeDrivenFields: script fields first, no duplicates', () => {
    expect(mergeDrivenFields(['transform.t'], [])).toEqual(['transform.t']);
    expect(mergeDrivenFields([], ['transform.r'])).toEqual(['transform.r']);
    expect(
      mergeDrivenFields(['transform.t', 'transform.r'], ['transform.r', 'transform.s']),
    ).toEqual(['transform.t', 'transform.r', 'transform.s']);
  });

  it('the held set drives the same op refusal as the script set (scriptDrivenOpIndex)', () => {
    const held = [{ id: 'a', fields: ['transform.t'] }];
    const set = (path: (string | number)[]) =>
      ({ op: 'set', id: 'a', path, value: [0, 0, 0] }) as const;
    expect(scriptDrivenOpIndex([set(['transform', 's']), set(['transform', 't', 1])], held)).toBe(
      1,
    );
    expect(scriptDrivenOpIndex([set(['transform', 's'])], held)).toBe(-1);
  });
});
