import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  registerComponentType,
  unregisterComponentType,
  type Entity,
  type SceneRegistry,
} from '@render-riff/scene';
import { roleSpec, testEntity } from '@render-riff/scene/src/test-builders';
import { appSceneRegistry } from '../scene/app-registry';
import { entityTrackChoices } from '../timeline/edit-tracks';
import { recordableField } from '../timeline/record';
import { getComponentSections } from './EntityRows';
import { entitySectionSpecs } from './entity-sections';
import { fieldPathOfRow } from './keep-paths';
import { markerFieldOfParam, markerFieldOfRow } from './key-marker-rows';

/** TBK3 (decision 0032 D3): which inspector rows get a key marker, and for which field. */

const registry: SceneRegistry = appSceneRegistry;
const PROJECT_TYPE = 'tbk3Project';

beforeAll(() => {
  // a project script component (SB03: one row per schema prop, no section of its own)
  registerComponentType(registry, {
    id: PROJECT_TYPE,
    label: 'TBK3 Project',
    owner: 'project',
    addable: true,
    defaultData: () => ({ speed: 1, offset: [0, 0, 0], tint: [1, 1, 1], label: 'x' }),
    props: [
      { key: 'speed', label: 'Speed', kind: 'number' },
      { key: 'offset', label: 'Offset', kind: 'vec3' },
      { key: 'tint', label: 'Tint', kind: 'color' },
      { key: 'label', label: 'Label', kind: 'string' },
    ] as never,
  });
});
afterAll(() => void unregisterComponentType(registry, PROJECT_TYPE));

/** Entities carrying `type`: one per kind (rows can depend on the kind), as role or as component. */
function carriers(type: string): Entity[] {
  const def = registry.components.get(type)!;
  const kinds = def.kinds.length > 0 ? def.kinds.map((k) => k.id) : [undefined];
  return kinds.map((kind) => {
    const required = (def.requires ?? []).map((r, i) => ({
      id: `c-req-${i}`,
      type: r,
      data: registry.components.get(r)?.defaultData() ?? {},
    }));
    if (def.primary)
      return testEntity({
        id: 'e',
        role: roleSpec(type, kind, def.defaultData(kind)),
        components: required,
      });
    return testEntity({
      id: 'e',
      role: roleSpec('empty'),
      components: [...required, { id: 'c-x', type, data: def.defaultData(kind) }],
    });
  });
}

/** Field ids (`+ Track` choice ids) the rows of `e` give a marker to. */
function markedFields(e: Entity): Set<string> {
  const out = new Set<string>();
  for (const s of entitySectionSpecs(e, getComponentSections(), registry))
    for (const r of s.rows) {
      const path = fieldPathOfRow(s.entity, r.key, e, registry);
      if (!path) continue;
      const f = recordableField(e, registry, path);
      expect(f, `${s.id}/${r.key} -> ${path.join('.')}`).not.toHaveProperty('problem');
      if ('problem' in f) continue;
      out.add('component' in f.base ? `${f.base.component}/${f.base.property}` : f.base.property);
    }
  return out;
}

describe('fieldPathOfRow (D3)', () => {
  it('every `+ Track`-offered prop of every component type has a row with a recordable marker path', () => {
    const types = [...registry.components.keys()];
    expect(types).toContain(PROJECT_TYPE);
    const missing: string[] = [];
    const all = new Set<string>();
    for (const type of types) {
      const offered = new Set<string>();
      const marked = new Set<string>();
      for (const e of carriers(type)) {
        for (const c of entityTrackChoices(e, registry))
          if (c.kind === 'component' || c.kind === 'transform') offered.add(c.id);
        for (const f of markedFields(e)) marked.add(f);
      }
      for (const id of offered) if (!marked.has(id)) missing.push(`${type}: ${id}`);
      for (const id of offered) all.add(id);
    }
    expect(missing).toEqual([]);
    // the check saw schema props (vec3 / colour / number), not only the transform
    expect([...all]).toEqual(
      expect.arrayContaining([
        `${PROJECT_TYPE}/speed`,
        `${PROJECT_TYPE}/offset`,
        `${PROJECT_TYPE}/tint`,
      ]),
    );
  });

  it('a non-recordable row has no path: name, enabled, summary, string props, nested post props', () => {
    const e = carriers(PROJECT_TYPE)[0]!;
    const sections = entitySectionSpecs(e, getComponentSections(), registry);
    const of = (key: string) => {
      const s = sections.find((x) => x.rows.some((r) => r.key === key))!;
      return fieldPathOfRow(s.entity, key, e, registry);
    };
    expect(of('entity-name')).toBeNull();
    expect(of('component-enabled')).toBeNull();
    expect(of(`${PROJECT_TYPE}-label`)).toBeNull();
    expect(of(`${PROJECT_TYPE}-speed`)).toEqual(['components', 'c-x', 'data', 'speed']);
    expect(of('transform-rotation')).toEqual(['transform', 'r']);

    const unknown = testEntity({
      id: 'u',
      role: roleSpec('empty'),
      components: [{ id: 'c-s', type: 'someScript', data: { speed: 2 } }],
    });
    const us = entitySectionSpecs(unknown, getComponentSections(), registry);
    const sum = us.find((x) => x.rows.some((r) => r.key === 'summary'))!;
    expect(fieldPathOfRow(sum.entity, 'summary', unknown, registry)).toBeNull();

    const post = carriers('postProcess')[0];
    if (post) {
      const ps = entitySectionSpecs(post, getComponentSections(), registry);
      for (const s of ps)
        for (const r of s.rows)
          if (r.key.startsWith('post-'))
            expect(fieldPathOfRow(s.entity, r.key, post, registry)).toBeNull();
    }
  });
});

describe('markerFieldOfRow / markerFieldOfParam', () => {
  it('a row with a path gives the path field; others null', () => {
    const e = carriers(PROJECT_TYPE)[0]!;
    const sections = entitySectionSpecs(e, getComponentSections(), registry);
    const t = sections.find((s) => s.id === 'entity-transform')!;
    const pos = markerFieldOfRow(t.entity, 'transform-position', e, registry);
    expect(pos).toMatchObject({ kind: 'path', key: 'transform.t', channels: 3 });
    expect(markerFieldOfRow(sections[0]!.entity, 'entity-name', e, registry)).toBeNull();
  });

  it('a numeric param row gives the param field (one channel for a component slider)', () => {
    expect(markerFieldOfParam('bloom.strength')).toEqual({
      kind: 'param',
      key: 'param:bloom.strength',
      param: 'bloom.strength',
    });
    expect(markerFieldOfParam('tint', 1)).toMatchObject({ kind: 'param', channel: 1 });
  });
});
