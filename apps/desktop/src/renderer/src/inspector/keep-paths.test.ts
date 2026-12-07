import { describe, expect, it } from 'vitest';
import type { Entity } from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import { getComponentSections } from './EntityRows';
import { entitySectionSpecs } from './entity-sections';
import { keepPathOfRow } from './keep-paths';

const entity = (actor: Entity['actor'], components: Entity['components'] = []): Entity => ({
  id: 'e',
  name: 'e',
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor,
  components,
});

const sectionsOf = (e: Entity) => entitySectionSpecs(e, getComponentSections(), appSceneRegistry);

/** `<section id>/<row key>` -> the path (null when the row has none). */
function pathsOf(e: Entity): Record<string, readonly (string | number)[] | null> {
  const out: Record<string, readonly (string | number)[] | null> = {};
  for (const s of sectionsOf(e))
    for (const r of s.rows) out[`${s.id}/${r.key}`] = keepPathOfRow(s.entity, r.key);
  return out;
}

describe('keepPathOfRow (SA07)', () => {
  it('transform rows are the whole tuple; name / type have none', () => {
    const p = pathsOf(entity({ type: 'mesh', sub: 'cube', data: { color: [1, 1, 1] } }));
    expect(p['entity-transform/transform-position']).toEqual(['transform', 't']);
    expect(p['entity-transform/transform-rotation']).toEqual(['transform', 'r']);
    expect(p['entity-transform/transform-scale']).toEqual(['transform', 's']);
    expect(p['entity/entity-name']).toBeNull();
    expect(p['entity-a-mesh/mesh-color']).toEqual(['actor', 'data', 'color']);
  });

  it('light rows are actor data keys', () => {
    const p = pathsOf(entity({ type: 'light', sub: 'spot', data: { color: [1, 1, 1] } }));
    expect(p['entity-a-light/light-intensity']).toEqual(['actor', 'data', 'intensity']);
    expect(p['entity-a-light/light-inner-angle']).toEqual(['actor', 'data', 'innerAngle']);
    expect(p['entity-a-light/light-cast-shadows']).toEqual(['actor', 'data', 'castShadows']);
  });

  it('component rows go through the component id; its enabled toggle and rows', () => {
    const p = pathsOf(
      entity({ type: 'empty', data: {} }, [
        {
          id: 'c-o',
          type: 'orbit',
          data: { target: null, distance: 4, yaw: 0, pitch: 0, lag: 0 },
        },
      ]),
    );
    expect(p['entity-c-orbit/orbit-distance']).toEqual(['components', 'c-o', 'data', 'distance']);
    expect(p['entity-c-orbit/orbit-target']).toEqual(['components', 'c-o', 'data', 'target']);
    expect(p['entity-c-orbit/component-enabled']).toEqual(['components', 'c-o', 'data', 'enabled']);
    expect(p['entity-c-orbit/component-remove']).toBeNull();
  });

  it('a component without a section (a script component): the summary row keeps all its props', () => {
    const p = pathsOf(
      entity({ type: 'empty', data: {} }, [{ id: 'c-x', type: 'someScript', data: { speed: 2 } }]),
    );
    expect(p['entity-c-someScript/summary']).toEqual(['components', 'c-x', 'data']);
  });

  it('post process volume rows go to their nested field', () => {
    const p = pathsOf(entity({ type: 'postProcess', data: {} }));
    const rows = Object.entries(p).filter(([k]) => k.includes('/post-') && !k.endsWith('lut-path'));
    expect(rows.length).toBeGreaterThan(3);
    for (const [, v] of rows) expect(v?.slice(0, 2)).toEqual(['actor', 'data']);
  });
});
