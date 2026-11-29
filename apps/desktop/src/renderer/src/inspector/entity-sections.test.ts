// SC03: the entity inspector sections (fixed Entity / Transform + a registry keyed by component
// type; an unregistered type = a read-only summary) and the number field's pure part.
import { describe, expect, it } from 'vitest';
import { defaultScene, type Entity } from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import { cubeEntity } from '../scene/scene-tree';
import {
  componentSummary,
  createComponentSections,
  entitySectionSpecs,
  findComponentSection,
  registerComponentSection,
  SUMMARY_ROW,
} from './entity-sections';
import { filterSections, globalSections, inspectorSections } from './inspector-model';
import { decimalsOf, formatNumber, parseNumberText, scrubValue } from './number-field-model';
import { getComponentSections } from './EntityRows';

const reg = () => {
  const r = createComponentSections<string>();
  registerComponentSection(r, {
    type: 'mesh',
    title: 'Mesh',
    rows: [{ key: 'mesh-color', label: 'Colour', keywords: ['color'], render: 'color' }],
  });
  return r;
};

describe('component section registry', () => {
  it('register / find / unregister; a type registers once', () => {
    const r = reg();
    expect(findComponentSection(r, 'mesh')?.title).toBe('Mesh');
    expect(() => registerComponentSection(r, { type: 'mesh', title: 'X', rows: [] })).toThrow(
      /already registered/,
    );
    const off = registerComponentSection(r, { type: 'grid', title: 'Grid', rows: [] });
    expect(findComponentSection(r, 'grid')).toBeDefined();
    off();
    expect(findComponentSection(r, 'grid')).toBeUndefined();
  });

  it("the app's registry has the mesh section (colour)", () => {
    const mesh = findComponentSection(getComponentSections(), 'mesh');
    expect(mesh?.rows.map((x) => x.key)).toEqual(['mesh-color']);
  });

  it("the app's registry has on / off sections for the default entities' actors (SC05)", () => {
    const r = getComponentSections();
    expect(findComponentSection(r, 'grid')?.rows.map((x) => x.key)).toEqual(['grid-enabled']);
    expect(findComponentSection(r, 'particles')?.rows.map((x) => x.key)).toEqual([
      'particles-lane',
      'particles-enabled',
    ]);
    // the iPhone extension registers no section: its data has `enabled`, so a toggle is made
    const iphone = entitySectionSpecs(defaultScene().entities[2]!, r, appSceneRegistry).find(
      (s) => s.id === 'entity-a-iphoneSource',
    )!;
    expect(iphone.title).toBe('iPhone Source');
    expect(iphone.rows.map((x) => x.key)).toEqual(['iphoneSource-enabled']);
    for (const e of defaultScene().entities)
      expect(entitySectionSpecs(e, r, appSceneRegistry).some((s) => s.entity.unknown)).toBe(false);
  });
});

describe('entitySectionSpecs', () => {
  const cube = cubeEntity('c', 'Cube', null);

  it('Entity (type header, name, Add Component), Transform, the actor, then components', () => {
    const e = { ...cube, components: { camera: { fov: 1, near: 0.1, far: 9, role: 'game' } } };
    const specs = entitySectionSpecs(e, reg(), appSceneRegistry);
    expect(specs.map((s) => [s.id, s.title])).toEqual([
      ['entity', 'Entity'],
      ['entity-transform', 'Transform'],
      ['entity-a-mesh', 'Mesh'],
      ['entity-c-camera', 'Camera (legacy)'],
    ]);
    expect(specs[0]!.rows.map((r) => r.key)).toEqual([
      'entity-type',
      'entity-name',
      'entity-add-component',
    ]);
    expect(specs[1]!.rows.map((r) => r.label)).toEqual(['Position', 'Rotation', 'Scale']);
    expect(specs.every((s) => s.entity.id === 'c')).toBe(true);
    expect(specs[2]!.entity).toEqual({ id: 'c', component: null, actor: 'mesh' });
    // a component that is not required has a Remove row
    expect(specs[3]!.rows.map((r) => r.key)).toEqual([SUMMARY_ROW, 'component-remove']);
  });

  it('A401: Missing actor / component: titled Missing, read-only summary', () => {
    const e = {
      ...cube,
      actor: { type: 'hologram', data: { beams: 2 } },
      components: { wobble: { size: [4, 4], spacing: 1 } },
    } as unknown as Entity;
    const specs = entitySectionSpecs(e, reg(), appSceneRegistry);
    const actor = specs.find((s) => s.id === 'entity-a-hologram')!;
    expect(actor.title).toBe('Missing: hologram (extension not loaded)');
    expect(actor.entity).toMatchObject({ actor: 'hologram', unknown: true, missing: true });
    const wobble = specs.find((s) => s.id === 'entity-c-wobble')!;
    expect(wobble.title).toBe('Missing: wobble (extension not loaded)');
    expect(wobble.entity).toEqual({ id: 'c', component: 'wobble', unknown: true, missing: true });
    expect(wobble.rows.map((r) => r.key)).toEqual([SUMMARY_ROW, 'component-remove']);
    expect(specs[0]!.entity.missing).toBe(true);
    expect(componentSummary({ size: [4, 4], spacing: 1 })).toBe('{"size":[4,4],"spacing":1}');
    expect(componentSummary({ long: 'x'.repeat(200) }, 20)).toHaveLength(20);
  });

  it('the inspector: the selected entity first, then the global sections; search works on them', () => {
    const sectionsOf = () => entitySectionSpecs(cube, reg(), appSceneRegistry);
    const all = inspectorSections([{ kind: 'entity', id: 'c' }], sectionsOf);
    expect(all.map((s) => s.id)).toEqual([
      'entity',
      'entity-transform',
      'entity-a-mesh',
      ...globalSections().map((s) => s.id),
    ]);
    expect(inspectorSections([], sectionsOf).map((s) => s.id)).toEqual(
      globalSections().map((s) => s.id),
    );
    // several selected: the first one's sections only (ids never repeat)
    expect(
      inspectorSections(
        [
          { kind: 'entity', id: 'c' },
          { kind: 'entity', id: 'd' },
        ],
        sectionsOf,
      ).filter((s) => s.id === 'entity'),
    ).toHaveLength(1);
    const r = filterSections(all, 'rotation');
    expect(r.map((s) => s.id)).toEqual(['entity-transform']);
    expect(r[0]!.rows.map((x) => x.label)).toEqual(['Rotation']);
    expect(filterSections(all, 'color').map((s) => s.id)).toContain('entity-a-mesh');
  });
});

describe('number field model', () => {
  it('scrub: step per pixel, Shift x10, Alt x0.1, tidy rounding', () => {
    expect(scrubValue(1, 25, 0.01)).toBe(1.25);
    expect(scrubValue(1, -25, 0.01)).toBe(0.75);
    expect(scrubValue(0, 10, 0.01, { shift: true })).toBe(1);
    expect(scrubValue(0, 10, 0.01, { alt: true })).toBe(0.01);
    expect(scrubValue(0, 3, 0.1)).toBe(0.3); // not 0.30000000000000004
  });

  it('decimals, parsing, formatting', () => {
    expect([decimalsOf(1), decimalsOf(0.01), decimalsOf(0.25), decimalsOf(1e-7)]).toEqual([
      0, 2, 2, 7,
    ]);
    expect(parseNumberText(' 2.5 ')).toBe(2.5);
    expect(parseNumberText('-3')).toBe(-3);
    expect(parseNumberText('')).toBeNull();
    expect(parseNumberText('abc')).toBeNull();
    expect(parseNumberText('Infinity')).toBeNull();
    expect(formatNumber(1.5, 3)).toBe('1.5');
    expect(formatNumber(2, 3)).toBe('2');
    expect(formatNumber(-0.0001, 3)).toBe('0');
    expect(formatNumber(0.1234, 3)).toBe('0.123');
  });
});
