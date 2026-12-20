// @vitest-environment jsdom
// SA04b (decision 0023): in Play a field a script writes is shown read-only with its effective
// value; the other rows of the same entity stay editable; "Driven by script" is the row label,
// its value names the fields.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST_PROCESS_ACTOR, postProcessData, type Entity } from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import { createEditorScene, undoEditorScene } from '../scene/scene-store';
import { effectiveEntityOf } from '../scripts/script-overrides';
import { entitySectionSpecs, SCRIPT_DRIVEN_ROW } from './entity-sections';
import { EntityRow, getComponentSections, rotationWithAxis, type EntityRowCtx } from './EntityRows';
import {
  roleFieldOf,
  rolePatchOf,
  roleSpec,
  rot,
  testEntity,
  withRole,
} from '@render-riff/scene/src/test-builders';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const lamp: Entity = testEntity({
  id: 'l',
  name: 'Lamp',
  parent: null,
  transform: { t: [0, 0.5, 0], r: rot(), s: [1, 1, 1] },
  role: 'light',
  sub: 'point',
  data: { color: [1, 1, 1], intensity: 4, range: 0 },
  components: [],
});

/** Every row of the entity's Transform and actor sections, as the inspector renders them. */
function renderRows(scriptFields: readonly string[], light: Entity = lamp) {
  const store = createEditorScene('main', { version: 7, entities: [light] } as never);
  const patch = {
    l: {
      transform: { t: [0, 1.5, 0] as [number, number, number] },
      ...rolePatchOf(light, { intensity: 9 }),
    },
  };
  const ctx: EntityRowCtx = {
    entity: scriptFields.length > 0 ? effectiveEntityOf(light, patch) : light,
    store,
    readOnly: false,
    ...(scriptFields.length > 0 ? { scriptFields } : {}),
  };
  const sections = entitySectionSpecs(light, getComponentSections(), appSceneRegistry, undefined, {
    scriptFields,
  }).filter((s) => s.id === 'entity-transform' || s.id === 'entity-a-light');
  act(() =>
    root.render(
      <>
        {sections.flatMap((s) =>
          s.rows.map((r) => (
            <EntityRow
              key={`${s.id}/${r.key}`}
              section={s}
              rowKey={r.key}
              label={r.label}
              ctx={ctx}
            />
          )),
        )}
      </>,
    ),
  );
  return sections;
}

const field = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const disabled = (id: string) => field(id).getAttribute('aria-disabled') === 'true';

describe('inspector rows of script-driven fields (SA04b)', () => {
  it('Play: driven fields read-only with their effective values; the others editable', () => {
    const sections = renderRows(['transform.t', roleFieldOf(lamp, 'intensity')]);
    const tr = sections.find((s) => s.id === 'entity-transform')!;
    expect(tr.rows[0]).toMatchObject({ key: SCRIPT_DRIVEN_ROW, label: 'Driven by script' });
    const labels = [...host.querySelectorAll('[data-testid="inspector-script-driven"]')].map(
      (x) => x.textContent,
    );
    // the label once per section, the value = the fields (not "Driven by script: ...")
    expect(labels).toEqual(['position', 'intensity']);
    for (const n of ['x', 'y', 'z'])
      expect(disabled(`inspector-transform-position-${n}`)).toBe(true);
    expect(field('inspector-transform-position-y').getAttribute('aria-valuenow')).toBe('1.5');
    for (const n of ['x', 'y', 'z']) {
      expect(disabled(`inspector-transform-rotation-${n}`)).toBe(false);
      expect(disabled(`inspector-transform-scale-${n}`)).toBe(false);
    }
    expect(disabled('inspector-light-intensity')).toBe(true);
    expect(field('inspector-light-intensity').getAttribute('aria-valuenow')).toBe('9');
    expect(disabled('inspector-light-range')).toBe(false);
    expect(disabled('inspector-light-color-r')).toBe(false);
  });

  it('Edit (nothing driven): every row editable, no "Driven by script"', () => {
    renderRows([]);
    expect(host.querySelector('[data-testid="inspector-script-driven"]')).toBeNull();
    expect(disabled('inspector-transform-position-y')).toBe(false);
    expect(field('inspector-transform-position-y').getAttribute('aria-valuenow')).toBe('0.5');
    expect(disabled('inspector-light-intensity')).toBe(false);
  });
});

describe('inspector rows of script-driven component props (SA05c)', () => {
  it('a driven prop of a component with rows is read-only with its effective value; a summary shows the effective data', () => {
    const orbit = appSceneRegistry.components.get('orbit')!.defaultData();
    const e: Entity = {
      ...lamp,
      components: [
        { id: 'ob', type: 'orbit', data: { ...orbit, distance: 4, yaw: 0 } },
        { id: 'sx', type: 'nope.script', data: { speed: 1 } },
      ],
    };
    const store = createEditorScene('main', { version: 7, entities: [e] } as never);
    const fields = ['components.ob.data.distance', 'components.sx.data.speed'];
    const patch = {
      l: { components: { ob: { data: { distance: 7 } }, sx: { data: { speed: 3 } } } },
    };
    const ctx: EntityRowCtx = {
      entity: effectiveEntityOf(e, patch),
      store,
      readOnly: false,
      scriptFields: fields,
    };
    const sections = entitySectionSpecs(e, getComponentSections(), appSceneRegistry, undefined, {
      scriptFields: fields,
    }).filter((s) => s.entity.componentId !== undefined);
    act(() =>
      root.render(
        <>
          {sections.flatMap((s) =>
            s.rows.map((r) => (
              <EntityRow
                key={`${s.id}/${r.key}`}
                section={s}
                rowKey={r.key}
                label={r.label}
                ctx={ctx}
              />
            )),
          )}
        </>,
      ),
    );
    const labels = [...host.querySelectorAll('[data-testid="inspector-script-driven"]')].map(
      (x) => x.textContent,
    );
    expect(labels).toEqual(['distance', 'speed']);
    expect(disabled('inspector-orbit-distance')).toBe(true);
    expect(field('inspector-orbit-distance').getAttribute('aria-valuenow')).toBe('7');
    expect(disabled('inspector-orbit-yaw')).toBe(false);
    expect(field('inspector-component-summary-nope.script').textContent).toBe('{"speed":3}');
  });
});

describe('component enabled toggle (SA05b)', () => {
  it('a Missing component gets a toggle bound to data.enabled (absent = on); click is one scene edit', () => {
    const e = {
      ...lamp,
      components: [{ id: 'mv', type: 'testMover', data: { amplitude: 0 } }],
    } as Entity;
    const store = createEditorScene('main', { version: 7, entities: [e] } as never);
    const ctx: EntityRowCtx = { entity: e, store, readOnly: false };
    const sec = entitySectionSpecs(e, getComponentSections(), appSceneRegistry).find(
      (s) => s.id === 'entity-c-testMover',
    )!;
    expect(sec.rows[0]!.key).toBe('component-enabled');
    act(() =>
      root.render(<EntityRow section={sec} rowKey="component-enabled" label="Enabled" ctx={ctx} />),
    );
    const t = field('inspector-component-enabled-mv');
    expect(t.getAttribute('aria-pressed')).toBe('true');
    act(() => t.click());
    const stored = store.doc.scene.entities[0]!.components[0]!.data as { enabled?: boolean };
    expect(stored.enabled).toBe(false);
  });
});

describe('inspector rows of script-driven nested fields (SB07: Post Process Volume)', () => {
  it('a driven nested field is read-only with its effective value; its siblings stay editable', () => {
    const v: Entity = withRole(
      { ...lamp, id: 'v' },
      roleSpec(POST_PROCESS_ACTOR, undefined, postProcessData({ 'bloom.intensity': 2 })),
    );
    const store = createEditorScene('main', { version: 7, entities: [v] } as never);
    const fields = [roleFieldOf(v, 'bloom', 'intensity')];
    const patch = { v: rolePatchOf(v, { bloom: { intensity: 7 } }) };
    const ctx: EntityRowCtx = {
      entity: effectiveEntityOf(v, patch),
      store,
      readOnly: false,
      scriptFields: fields,
    };
    const sections = entitySectionSpecs(v, getComponentSections(), appSceneRegistry, undefined, {
      scriptFields: fields,
    }).filter((s) => s.id === `entity-a-${POST_PROCESS_ACTOR}`);
    expect(sections).toHaveLength(1);
    act(() =>
      root.render(
        <>
          {sections[0]!.rows.map((r) => (
            <EntityRow
              key={r.key}
              section={sections[0]!}
              rowKey={r.key}
              label={r.label}
              ctx={ctx}
            />
          ))}
        </>,
      ),
    );
    expect(sections[0]!.rows[0]).toMatchObject({ key: SCRIPT_DRIVEN_ROW });
    expect(field('inspector-script-driven').textContent).toBe('bloom.intensity');
    expect(disabled('inspector-post-bloom-intensity')).toBe(true);
    expect(field('inspector-post-bloom-intensity').getAttribute('aria-valuenow')).toBe('7');
    expect(disabled('inspector-post-bloom-threshold')).toBe(false);
    expect(disabled('inspector-post-tonemap-exposure')).toBe(false);
  });
});

describe('rotation fields (V606, decision 0024 B): the stored degrees as they are', () => {
  it('shows the stored triple without wrapping or re-deriving it (720 stays 720)', () => {
    renderRows([], { ...lamp, transform: { ...lamp.transform, r: [720, 200, -30] } });
    const shown = ['x', 'y', 'z'].map((n) =>
      field(`inspector-transform-rotation-${n}`).getAttribute('aria-valuenow'),
    );
    expect(shown).toEqual(['720', '200', '-30']);
  });

  it('shows a triple at the lock (x = 90) as stored, not folded', () => {
    renderRows([], { ...lamp, transform: { ...lamp.transform, r: [90, 30, 20] } });
    const shown = ['x', 'y', 'z'].map((n) =>
      field(`inspector-transform-rotation-${n}`).getAttribute('aria-valuenow'),
    );
    expect(shown).toEqual(['90', '30', '20']);
  });

  it('a typed / dragged axis value is written as is; the other axes are kept', () => {
    expect(rotationWithAxis([10, 20, 30], 0, 720)).toEqual([720, 20, 30]);
    expect(rotationWithAxis([90, 30, 20], 2, -400)).toEqual([90, 30, -400]);
    expect(rotationWithAxis([0, 179, 0], 1, 181)).toEqual([0, 181, 0]);
  });
});

describe('kind switch and Remove in Play (V6R01)', () => {
  const lit = (): Entity => {
    const orbit = appSceneRegistry.components.get('orbit')!.defaultData();
    return { ...lamp, components: [...lamp.components, { id: 'ob', type: 'orbit', data: orbit }] };
  };
  function renderAll(scriptFields: readonly string[]) {
    const e = lit();
    const store = createEditorScene('main', { version: 7, entities: [e] } as never);
    const ctx: EntityRowCtx = {
      entity: e,
      store,
      readOnly: false,
      ...(scriptFields.length > 0 ? { scriptFields } : {}),
    };
    const sections = entitySectionSpecs(e, getComponentSections(), appSceneRegistry, undefined, {
      scriptFields,
    });
    act(() =>
      root.render(
        <>
          {sections.flatMap((s) =>
            s.rows.map((r) => (
              <EntityRow
                key={`${s.id}/${r.key}`}
                section={s}
                rowKey={r.key}
                label={r.label}
                ctx={ctx}
              />
            )),
          )}
        </>,
      ),
    );
  }
  const off = (id: string) => {
    const el = field(id);
    return el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled');
  };

  it('a component a script drives can neither switch its kind nor be removed', () => {
    renderAll([roleFieldOf(lamp, 'intensity'), 'components.ob.data.distance']);
    expect(off('inspector-actor-sub')).toBe(true);
    expect(off('inspector-remove-component-light')).toBe(true);
    expect(off('inspector-remove-component-orbit')).toBe(true);
  });

  it('a driven Orbit leaves the primary editable; nothing driven: all editable', () => {
    renderAll(['components.ob.data.distance']);
    expect(off('inspector-actor-sub')).toBe(false);
    expect(off('inspector-remove-component-light')).toBe(false);
    expect(off('inspector-remove-component-orbit')).toBe(true);
    renderAll([]);
    expect(off('inspector-remove-component-orbit')).toBe(false);
  });
});

describe('Position X (a vernia-ui NumberField like every number field)', () => {
  it('one drag is one undo step; a key is one edit', () => {
    Element.prototype.setPointerCapture ??= () => {};
    const store = createEditorScene('main', { version: 7, entities: [lamp] } as never);
    const render = () => {
      const entity = store.doc.scene.entities[0]!;
      const sections = entitySectionSpecs(entity, getComponentSections(), appSceneRegistry).filter(
        (s) => s.id === 'entity-transform',
      );
      const ctx: EntityRowCtx = { entity, store, readOnly: false };
      act(() =>
        root.render(
          <>
            {sections.flatMap((s) =>
              s.rows.map((r) => (
                <EntityRow
                  key={`${s.id}/${r.key}`}
                  section={s}
                  rowKey={r.key}
                  label={r.label}
                  ctx={ctx}
                />
              )),
            )}
          </>,
        ),
      );
    };
    render();
    const x = () => store.doc.scene.entities[0]!.transform.t[0];
    const px = () => field('inspector-transform-position-x');
    // every number field is the vernia-ui one (K2): Y is marked the same as X
    expect(px().closest('.rr-vernia')).not.toBeNull();
    expect(field('inspector-transform-position-y').closest('.rr-vernia')).not.toBeNull();
    const ptr = (type: string, clientX: number) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 });
      Object.defineProperty(e, 'pointerId', { value: 1 });
      act(() => void px().dispatchEvent(e));
    };
    ptr('pointerdown', 0);
    ptr('pointermove', 10);
    ptr('pointermove', 20);
    ptr('pointermove', 30);
    ptr('pointerup', 30);
    expect(x()).not.toBe(0);
    expect(store.doc.undo).toHaveLength(1);
    undoEditorScene(store);
    expect(x()).toBe(0); // the value before the drag, in one step
    render();
    act(
      () =>
        void px().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })),
    );
    expect(x()).toBeCloseTo(0.1, 6);
    expect(store.doc.undo).toHaveLength(1);
  });
});

describe('Scale (a kit VectorField with a ratio lock)', () => {
  it('a locked drag of X scales all three in ONE undo step; the lock is off by default', () => {
    Element.prototype.setPointerCapture ??= () => {};
    const e = { ...lamp, transform: { ...lamp.transform, s: [1, 2, 4] } };
    const store = createEditorScene('main', { version: 7, entities: [e] } as never);
    const render = () => {
      const entity = store.doc.scene.entities[0]!;
      const sections = entitySectionSpecs(entity, getComponentSections(), appSceneRegistry).filter(
        (s) => s.id === 'entity-transform',
      );
      const ctx: EntityRowCtx = { entity, store, readOnly: false };
      act(() =>
        root.render(
          <>
            {sections.flatMap((s) =>
              s.rows.map((r) => (
                <EntityRow
                  key={`${s.id}/${r.key}`}
                  section={s}
                  rowKey={r.key}
                  label={r.label}
                  ctx={ctx}
                />
              )),
            )}
          </>,
        ),
      );
    };
    render();
    const s = () => store.doc.scene.entities[0]!.transform.s;
    const sx = () => field('inspector-transform-scale-x');
    const chain = host.querySelector<HTMLElement>('[aria-pressed]')!;
    expect(chain.getAttribute('aria-pressed')).toBe('false');
    act(() => void chain.click());
    render();
    expect(chain.getAttribute('aria-pressed')).toBe('true');
    const ptr = (type: string, clientX: number) => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 });
      Object.defineProperty(ev, 'pointerId', { value: 1 });
      act(() => void sx().dispatchEvent(ev));
    };
    ptr('pointerdown', 0);
    ptr('pointermove', 10);
    ptr('pointermove', 30);
    ptr('pointerup', 30);
    render();
    const [x, y, z] = s() as number[];
    expect(x).not.toBe(1);
    expect(y! / x!).toBeCloseTo(2, 5);
    expect(z! / x!).toBeCloseTo(4, 5);
    expect(store.doc.undo).toHaveLength(1);
    undoEditorScene(store);
    expect(s()).toEqual([1, 2, 4]);
    act(() => void chain.click()); // back to off: the lock is session state, not a document
  });
});

describe('Transform of a Mesh actor (R5)', () => {
  it('Position / Rotation / Scale are kit VectorFields, Scale has the ratio lock', () => {
    const cube: Entity = testEntity({
      id: 'c',
      name: 'Cube',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'mesh',
      sub: 'cube',
      data: { color: [0.8, 0.8, 0.8] },
      components: [],
    });
    renderRows([], cube);
    for (const k of ['position', 'rotation', 'scale'])
      for (const a of ['x', 'y', 'z'])
        expect(field(`inspector-transform-${k}-${a}`).closest('.rr-vernia')).not.toBeNull();
    expect(host.querySelectorAll('[aria-pressed]').length).toBeGreaterThan(0);
  });
});
