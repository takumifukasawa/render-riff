// SC03: the entity inspector sections (fixed Entity / Transform + a registry keyed by component
// type; an unregistered type = a read-only summary) and the number field's pure part.
import { legacyDefaultScene } from '@render-riff/scene/src/fixtures-v1';
import { describe, expect, it } from 'vitest';
import {
  componentList,
  createCoreRegistry,
  defaultScene,
  defineComponent,
  Entity as EntityToken,
  prop,
  propsMeta,
  syncProjectComponentTypes,
  type Entity,
} from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import { cubeEntity } from '../scene/scene-tree';
import {
  INACTIVE_ROW,
  addableComponentTypes,
  componentSummary,
  createComponentSections,
  entitySectionSpecs,
  findComponentSection,
  registerComponentSection,
  SCRIPT_CHANGED_ROW,
  SCRIPT_DRIVEN_ROW,
  SUMMARY_ROW,
  TIMELINE_DRIVEN_ROW,
} from './entity-sections';
import { keepPathOfRow } from './keep-paths';
import { filterSections, inspectorSections } from './inspector-model';
import { decimalsOf, formatNumber, parseNumberText, scrubValue } from '../kit';
import { getComponentSections } from './EntityRows';
import {
  primaryAnd,
  roleFieldOf,
  roleSpecOf,
  withRole,
} from '@render-riff/scene/src/test-builders';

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

  it("the app's registry has the mesh section (material values)", () => {
    const mesh = findComponentSection(getComponentSections(), 'mesh');
    expect(mesh?.rows.map((x) => x.key)).toEqual([
      'mesh-enabled', // V604: Mesh off = not drawn
      'mesh-material',
      'mesh-color',
      'mesh-roughness', // M1b: the built-in material's values
      'mesh-metallic',
      'mesh-emissive',
      'mesh-emissiveIntensity',
      'mesh-uvScale',
    ]);
  });

  it("the app's registry has on / off sections for the default entities' actors (SC05)", () => {
    const r = getComponentSections();
    expect(findComponentSection(r, 'grid')?.rows.map((x) => x.key)).toEqual(['grid-enabled']);
    expect(findComponentSection(r, 'particles')?.rows.map((x) => x.key)).toEqual([
      'particles-lane',
      'particles-live',
      'particles-enabled',
    ]);
    // the iPhone extension registers no section: its data has `enabled`, so a toggle is made
    const iphone = entitySectionSpecs(
      legacyDefaultScene().entities.find((e) => e.id === 'capture-source')!,
      r,
      appSceneRegistry,
    ).find((s) => s.id === 'entity-a-iphoneSource')!;
    expect(iphone.title).toBe('iPhone Source');
    // V604: the primary can be removed (-> Empty)
    expect(iphone.rows.map((x) => x.key)).toEqual(['iphoneSource-enabled', 'component-remove']);
    for (const e of legacyDefaultScene().entities)
      expect(entitySectionSpecs(e, r, appSceneRegistry).some((s) => s.entity.unknown)).toBe(false);
  });
});

describe('entitySectionSpecs', () => {
  const cube = cubeEntity('c', 'Cube', null);

  it('TL11: "Driven by timeline" first in Transform / the actor section for held fields', () => {
    const plain = entitySectionSpecs(cube, reg(), appSceneRegistry);
    expect(plain.flatMap((s) => s.rows.map((x) => x.key))).not.toContain(TIMELINE_DRIVEN_ROW);
    const t = entitySectionSpecs(cube, reg(), appSceneRegistry, undefined, {
      timelineFields: ['transform.t'],
    });
    const tr = t.find((s) => s.id === 'entity-transform')!;
    expect(tr.rows[0]!.key).toBe(TIMELINE_DRIVEN_ROW);
    expect(tr.rows[0]!.label).toBe('Driven by timeline');
    expect(tr.entity.timeline).toEqual(['transform.t']);
    const a = entitySectionSpecs(cube, reg(), appSceneRegistry, undefined, {
      timelineFields: [roleFieldOf(cube, 'color')],
    });
    expect(a.find((s) => s.id === 'entity-a-mesh')!.rows[0]!.key).toBe(TIMELINE_DRIVEN_ROW);
    expect(a.find((s) => s.id === 'entity-transform')!.rows[0]!.key).not.toBe(TIMELINE_DRIVEN_ROW);
  });

  it('SA04: "Driven by script" first in Transform / the actor section for overridden fields', () => {
    const plain = entitySectionSpecs(cube, reg(), appSceneRegistry);
    expect(plain.flatMap((s) => s.rows.map((x) => x.key))).not.toContain(SCRIPT_DRIVEN_ROW);
    const t = entitySectionSpecs(cube, reg(), appSceneRegistry, undefined, {
      scriptFields: ['transform.t'],
    });
    const tr = t.find((s) => s.id === 'entity-transform')!;
    expect(tr.rows[0]!.key).toBe(SCRIPT_DRIVEN_ROW);
    expect(tr.entity.script).toEqual(['transform.t']);
    // not the C401 "Driven by" lock: only the driven fields' rows are read-only (EntityRows.tsx)
    expect(tr.entity.driven).toBeUndefined();
    expect(t.find((s) => s.id === 'entity-a-mesh')!.rows[0]!.key).toBe('mesh-color');
    const a = entitySectionSpecs(cube, reg(), appSceneRegistry, undefined, {
      scriptFields: [roleFieldOf(cube, 'color')],
    });
    expect(a.find((s) => s.id === 'entity-transform')!.rows[0]!.key).not.toBe(SCRIPT_DRIVEN_ROW);
    const mesh = a.find((s) => s.id === 'entity-a-mesh')!;
    expect(mesh.rows.map((x) => x.key)).toEqual([
      SCRIPT_DRIVEN_ROW,
      'mesh-color',
      'component-remove',
    ]);
    expect(mesh.entity.script).toEqual(['color']);
  });

  it('SA05c: "Driven by script" first in a component section for its overridden props', () => {
    const e: Entity = {
      ...cube,
      components: [
        { id: 'x1', type: 'nope.script', data: { speed: 1 } },
        { id: 'x2', type: 'nope.script', data: { speed: 1 } },
      ],
    };
    const specs = entitySectionSpecs(e, reg(), appSceneRegistry, undefined, {
      scriptFields: ['components.x2.data.speed', 'components.x2.data.axis', 'transform.t'],
    });
    const first = specs.find((s) => s.entity.componentId === 'x1')!;
    const second = specs.find((s) => s.entity.componentId === 'x2')!;
    expect(first.rows.map((x) => x.key)).not.toContain(SCRIPT_DRIVEN_ROW);
    expect(first.entity.script).toBeUndefined();
    expect(second.rows[0]!.key).toBe(SCRIPT_DRIVEN_ROW);
    expect(second.entity.script).toEqual(['speed', 'axis']);
    expect(specs.find((s) => s.id === 'entity-transform')!.entity.script).toEqual(['transform.t']);
  });

  it('SC04: the iPhone Camera of a disabled iphone module shows its section inactive (data kept)', () => {
    const r = getComponentSections();
    const s = legacyDefaultScene();
    const phone = s.entities.find((e) => e.id === 'iphone-camera')!;
    const specs = entitySectionSpecs(phone, r, appSceneRegistry, s, {
      inactiveTypes: new Map([['iphoneCamera', 'render-riff/iphone']]),
    });
    const sec = specs.find((x) => x.id === 'entity-a-iphoneCamera')!;
    expect(sec.title).toBe('iPhone Camera (inactive)');
    expect(sec.rows[0]!.key).toBe(INACTIVE_ROW);
    expect(sec.entity.inactive).toBe('render-riff/iphone');
    // the other sections are as before
    expect(specs.find((x) => x.id === 'entity-transform')!.entity.inactive).toBeUndefined();
    expect(phone.components.some((c) => c.type === 'iphoneCamera')).toBe(true);
  });

  it('RC02 CC1: with iphone disabled the iPhone Camera transform is not driven; a Live on it warns', () => {
    const r = getComponentSections();
    const s = legacyDefaultScene();
    const inactiveTypes = new Map([['iphoneCamera', 'render-riff/iphone']]);
    const phone = s.entities.find((e) => e.id === 'iphone-camera')!;
    const t = entitySectionSpecs(phone, r, appSceneRegistry, s, { inactiveTypes }).find(
      (x) => x.id === 'entity-transform',
    )!;
    expect(t.rows.map((x) => x.key)).not.toContain('transform-driven');
    expect(t.entity.driven).toBeUndefined();
    const main = s.entities.find((e) => e.id === 'main-camera')!;
    const specs = entitySectionSpecs(main, r, appSceneRegistry, s, { inactiveTypes });
    const w = specs.find((x) => x.id === 'entity-camera-warnings')!;
    expect(w.entity.warnings![0]).toMatch(/iPhone Camera.*render-riff\/iphone.*disabled/);
    expect(specs.find((x) => x.id === 'entity-transform')!.entity.lock).toBeUndefined();
  });

  it('C401: cameras: sections, driven transform (iPhone Camera), Orbit / Follow, warnings', () => {
    const r = getComponentSections();
    const s = legacyDefaultScene(); // S401: the default has no iPhone; the iPhone Camera is in this one
    const by = (id: string) => s.entities.find((e) => e.id === id)!;
    const ids = (e: Entity) =>
      entitySectionSpecs(e, r, appSceneRegistry, s).map((x) => [x.id, x.title]);
    expect(ids(by('main-camera'))).toEqual([
      ['entity', 'Entity'],
      ['entity-transform', 'Transform'],
      ['entity-a-camera', 'Camera'],
    ]);
    const cam = entitySectionSpecs(by('main-camera'), r, appSceneRegistry);
    expect(cam[2]!.rows.map((x) => x.key)).toEqual([
      'camera-live',
      'camera-step',
      'camera-blend',
      'camera-fov',
      'camera-near',
      'camera-far',
      'component-remove',
    ]);
    // the iPhone Camera: generic capture-camera rows, a read-only transform driven by capture
    const phone = entitySectionSpecs(by('iphone-camera'), r, appSceneRegistry, s);
    expect(phone.map((x) => [x.id, x.title])).toEqual([
      ['entity', 'Entity'],
      ['entity-transform', 'Transform'],
      ['entity-a-iphoneCamera', 'iPhone Camera'],
    ]);
    expect(phone[1]!.rows[0]!.key).toBe('transform-driven');
    expect(phone[1]!.entity.driven).toBe('capture');
    // SC04: while playing, the iPhone module's component writes the pose: one label, "Driven by
    // capture" (not also "Driven by script")
    const playing = entitySectionSpecs(by('iphone-camera'), r, appSceneRegistry, s, {
      scriptFields: ['transform.t', 'transform.r'],
    });
    expect(playing[1]!.rows.map((x) => x.key)).toEqual(phone[1]!.rows.map((x) => x.key));
    expect(playing[1]!.entity.script).toBeUndefined();
    expect(phone[2]!.entity.sectionType).toBe('camera:capture');
    expect(phone[2]!.rows.map((x) => x.key)).toEqual([
      'capture-camera-enabled',
      'camera-blend-in',
      'capture-camera-lens',
      'component-remove',
    ]);
    // the Orbit Camera: Virtual Camera + Orbit (removable)
    const orbit = entitySectionSpecs(by('orbit-camera'), r, appSceneRegistry, s);
    expect(orbit.map((x) => x.id)).toEqual([
      'entity',
      'entity-transform',
      'entity-a-virtualCamera',
      'entity-c-orbit',
    ]);
    expect(orbit[3]!.rows.map((x) => x.key)).toEqual([
      'component-enabled',
      'orbit-target',
      'orbit-distance',
      'orbit-yaw',
      'orbit-pitch',
      'orbit-lag',
      'component-remove',
    ]);
    // a Follow with lag on the iPhone Camera: warnings section after Entity
    const lagged: Entity = {
      ...by('orbit-camera'),
      id: 'lagged',
      components: primaryAnd(
        by('orbit-camera'),
        componentList(['follow', { target: 'iphone-camera', positionLag: 0.2, rotationLag: 0 }]),
      ),
    };
    const s2 = { ...s, entities: [...s.entities, lagged] };
    const w = entitySectionSpecs(lagged, r, appSceneRegistry, s2);
    expect(w[1]!.id).toBe('entity-camera-warnings');
    expect(w[1]!.entity.warnings).toHaveLength(2);
    expect(w.at(-1)!.rows.map((x) => x.key)).toEqual([
      'component-enabled',
      'follow-target',
      'follow-positionLag',
      'follow-rotationLag',
      'component-remove',
    ]);
  });

  it('C402: the Main Camera under a Live shot: a Live note row first in Transform, rows read-only', () => {
    const r = getComponentSections();
    const s = legacyDefaultScene(); // Main Camera live on the iPhone Camera
    const main = s.entities.find((e) => e.id === 'main-camera')!;
    const t = entitySectionSpecs(main, r, appSceneRegistry, s)[1]!;
    expect(t.id).toBe('entity-transform');
    expect(t.rows.map((x) => x.key)).toEqual([
      'transform-live-lock',
      'transform-position',
      'transform-rotation',
      'transform-scale',
    ]);
    expect(t.entity.lock).toBe('Live: iPhone Camera drives the camera');
    // Live empty (the C402 default scene): no note, editable
    const d = defaultScene();
    const own = entitySectionSpecs(
      d.entities.find((e) => e.id === 'main-camera')!,
      r,
      appSceneRegistry,
      d,
    )[1]!;
    expect(own.rows[0]!.key).toBe('transform-position');
    expect(own.entity.lock).toBeUndefined();
  });

  it('Entity (type header, name, Add Component), Transform, the actor, then components', () => {
    const e = {
      ...cube,
      components: primaryAnd(
        cube,
        componentList(['output', { camera: null, resolution: '1080p', scale: 1 }]),
      ),
    };
    const specs = entitySectionSpecs(e, reg(), appSceneRegistry);
    expect(specs.map((s) => [s.id, s.title])).toEqual([
      ['entity', 'Entity'],
      ['entity-transform', 'Transform'],
      ['entity-a-mesh', 'Mesh'],
      ['entity-c-output', 'Output (legacy)'],
    ]);
    expect(specs[0]!.rows.map((r) => r.key)).toEqual([
      'entity-type',
      'entity-name',
      'entity-add-component',
    ]);
    expect(specs[1]!.rows.map((r) => r.label)).toEqual(['Position', 'Rotation', 'Scale']);
    expect(specs.every((s) => s.entity.id === 'c')).toBe(true);
    expect(specs[2]!.entity).toEqual({
      id: 'c',
      component: null,
      actor: 'mesh',
      componentId: cube.components[0]!.id,
    });
    // V604: the primary is not listed again among the components
    expect(specs.filter((s) => s.entity.componentId === cube.components[0]!.id)).toHaveLength(1);
    // a component that is not required has a Remove row
    expect(specs[3]!.rows.map((r) => r.key)).toEqual([
      'component-enabled',
      SUMMARY_ROW,
      'component-remove',
    ]);
  });

  it('V604: Add Component offers the primary types only while the entity has no role', () => {
    const ids = (e: Entity) => addableComponentTypes(appSceneRegistry, e).map((c) => c.id);
    const empty: Entity = { ...cube, components: [] };
    expect(ids(empty)).toEqual(expect.arrayContaining(['light', 'mesh', 'camera', 'orbit']));
    expect(ids(cube)).not.toContain('light');
    expect(ids(cube)).not.toContain('mesh');
    expect(ids(cube)).toContain('orbit');
    // a Missing role: no primary can be added (the applier refuses it too)
    const missing: Entity = {
      ...cube,
      components: [{ id: 'h', type: 'hologram', data: {} }],
    };
    expect(addableComponentTypes(appSceneRegistry, missing).some((c) => c.primary)).toBe(false);
  });

  it('SA01: one section per component item; a second of one type gets its own id', () => {
    const follow = { target: null, positionLag: 0, rotationLag: 0 };
    const e = {
      ...cube,
      components: primaryAnd(cube, [
        { id: 'c-a', type: 'follow', data: follow },
        { id: 'c-b', type: 'follow', data: { ...follow, positionLag: 1 } },
      ]),
    };
    const specs = entitySectionSpecs(e, reg(), appSceneRegistry).slice(3);
    expect(specs.map((s) => [s.id, s.entity.componentId])).toEqual([
      ['entity-c-follow', 'c-a'],
      ['entity-c-follow-2', 'c-b'],
    ]);
  });

  it('A402: the Light section shows range / cone rows for a spot only', () => {
    const sun = defaultScene().entities.find((e) => e.id === 'sun')!;
    const keys = (e: Entity) =>
      entitySectionSpecs(e, getComponentSections(), appSceneRegistry)
        .find((s) => s.id === 'entity-a-light')!
        .rows.map((r) => r.key);
    // V604: Light off = gives no light; the primary has a Remove (-> Empty)
    expect(keys(sun)).toEqual([
      'light-enabled',
      'light-color',
      'light-intensity',
      'light-cast-shadows',
      'component-remove',
    ]);
    const spot = withRole(sun, { ...roleSpecOf(sun), sub: 'spot' });
    expect(keys(spot)).toEqual([
      'light-enabled',
      'light-color',
      'light-intensity',
      'light-range',
      'light-inner-angle',
      'light-outer-angle',
      'light-cast-shadows',
      'component-remove',
    ]);
  });

  it('TL21: the Timeline Director section: timeline, then Edit Preview (no Keep path), then the rest', () => {
    const e = { ...cube, components: componentList(['timelineDirector', { timeline: 'intro' }]) };
    const sec = entitySectionSpecs(e, reg(), appSceneRegistry).find(
      (s) => s.id === 'entity-c-timelineDirector',
    )!;
    expect(sec.rows.map((r) => r.key)).toEqual([
      'component-enabled',
      'timelineDirector-timeline',
      'director-edit-preview',
      'timelineDirector-playOnAwake',
      'timelineDirector-wrap',
      'component-remove',
    ]);
    expect(keepPathOfRow(sec.entity, 'director-edit-preview', e)).toBeNull();
    expect(keepPathOfRow(sec.entity, 'timelineDirector-timeline', e)).not.toBeNull();
  });

  it('SB03: a project component: one row per prop; Missing again when its type goes', () => {
    const Spin = defineComponent({
      id: 'spin',
      props: {
        speed: prop.number({ default: 1, label: 'Speed' }),
        enabled: prop.boolean({ default: true }),
        target: prop.ref(EntityToken),
      },
    });
    const registry = createCoreRegistry();
    syncProjectComponentTypes(registry, [{ id: 'spin', label: 'Spin', props: propsMeta(Spin) }]);
    const e = { ...cube, components: componentList(['spin', { speed: 2 }]) };
    const spin = entitySectionSpecs(e, reg(), registry).find((s) => s.id === 'entity-c-spin')!;
    expect(spin.title).toBe('Spin');
    expect(spin.entity).toEqual({
      id: 'c',
      component: 'spin',
      componentId: 'c-spin',
      schema: true,
    });
    // `enabled` is the generic Enabled row
    expect(spin.rows.map((r) => [r.key, r.label])).toEqual([
      ['script-open', 'Script'], // SB06: Open in editor
      ['component-enabled', 'Enabled'],
      ['spin-speed', 'Speed'],
      ['spin-target', 'target'],
      ['component-remove', 'Remove'],
    ]);
    expect(keepPathOfRow(spin.entity, 'spin-speed', e)).toEqual([
      'components',
      'c-spin',
      'data',
      'speed',
    ]);
    // a save during Play: the section says so first
    const changed = entitySectionSpecs(e, reg(), registry, undefined, {
      scriptFields: ['components.c-spin.data.speed'],
      scriptsChanged: true,
    }).find((s) => s.id === 'entity-c-spin')!;
    expect(changed.rows.map((r) => r.key).slice(0, 4)).toEqual([
      'script-open',
      SCRIPT_CHANGED_ROW,
      SCRIPT_DRIVEN_ROW,
      'component-enabled',
    ]);
    expect(changed.entity.script).toEqual(['speed']);
    // core components never get the changed row
    const orbit = entitySectionSpecs(
      { ...cube, components: componentList(['orbit', {}]) },
      getComponentSections(),
      registry,
      undefined,
      { scriptsChanged: true },
    ).find((s) => s.id === 'entity-c-orbit')!;
    expect(orbit.rows.map((r) => r.key)).not.toContain(SCRIPT_CHANGED_ROW);
    // the script is gone: Missing, the summary (data kept)
    syncProjectComponentTypes(registry, []);
    const gone = entitySectionSpecs(e, reg(), registry).find((s) => s.id === 'entity-c-spin')!;
    expect(gone.title).toBe('Missing: spin (type not loaded)');
    expect(gone.rows.map((r) => r.key)).toEqual([
      'component-enabled',
      SUMMARY_ROW,
      'component-remove',
    ]);
  });

  it('V604: a Missing role: no role section; each Missing component titled Missing, a summary', () => {
    const e: Entity = {
      ...cube,
      components: [
        { id: 'c-hologram', type: 'hologram', data: { beams: 2 } },
        ...componentList(['wobble', { size: [4, 4], spacing: 1 }]),
      ],
    };
    const specs = entitySectionSpecs(e, reg(), appSceneRegistry);
    expect(specs.some((s) => s.id.startsWith('entity-a-'))).toBe(false);
    const hologram = specs.find((s) => s.id === 'entity-c-hologram')!;
    expect(hologram.title).toBe('Missing: hologram (type not loaded)');
    expect(hologram.entity).toMatchObject({ component: 'hologram', unknown: true });
    const wobble = specs.find((s) => s.id === 'entity-c-wobble')!;
    expect(wobble.title).toBe('Missing: wobble (type not loaded)');
    expect(wobble.entity).toEqual({
      id: 'c',
      component: 'wobble',
      componentId: 'c-wobble',
      unknown: true,
    });
    expect(wobble.rows.map((r) => r.key)).toEqual([
      'component-enabled',
      SUMMARY_ROW,
      'component-remove',
    ]);
    // nothing is locked: the applier refuses what would break the Missing data
    expect('missing' in specs[0]!.entity).toBe(false);
    expect(componentSummary({ size: [4, 4], spacing: 1 })).toBe('{"size":[4,4],"spacing":1}');
    expect(componentSummary({ long: 'x'.repeat(200) }, 20)).toHaveLength(20);
  });

  it('the inspector: only the selected entity sections (decision 0034); none when nothing is selected (the globals are in the Settings panel)', () => {
    const sectionsOf = () => entitySectionSpecs(cube, reg(), appSceneRegistry);
    const all = inspectorSections([{ kind: 'entity', id: 'c' }], sectionsOf);
    expect(all.map((s) => s.id)).toEqual(['entity', 'entity-transform', 'entity-a-mesh']);
    expect(inspectorSections([], sectionsOf)).toEqual([]);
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
    // global rows no longer match while something is selected
    expect(filterSections(all, 'bloom').map((s) => s.id)).not.toContain('post-volume');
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
