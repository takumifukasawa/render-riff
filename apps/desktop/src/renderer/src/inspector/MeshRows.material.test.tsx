// @vitest-environment jsdom
// M2b-3: the Mesh section of a mesh with a material file: the material's values, a row per declared
// param, why a stored value is ignored, and the choice of the material.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SDF_COLOR, type JsonObject, type MaterialParam } from '@render-riff/scene';
import { roleDataOf, rot, testEntity } from '@render-riff/scene/src/test-builders';
import { clearLatestEvents, setEngineClient } from '../host/engine-client';
import type { MaterialInfo, MaterialsReport } from '../host/protocol/material-report';
import type { EngineClient } from '../host/transport';
import { appSceneRegistry } from '../scene/app-registry';
import { createMaterialAnswers, editorMaterials } from '../scene/editor-materials';
import { entityItems } from '../hierarchy/hierarchy-state';
import { getAppSelection, setSelection } from '../selection/selection';
import { createEditorScene, undoEditorScene, type EditorScene } from '../scene/scene-store';
import { entitySectionSpecs } from './entity-sections';
import { EntityRow, getComponentSections } from './EntityRows';
import { fieldPathOfRow, keepPathOfRow } from './keep-paths';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const param = (
  p: Partial<MaterialParam> & Pick<MaterialParam, 'name' | 'type'>,
): MaterialParam => ({
  ...{ default: [0], min: null, max: null, unit: null, doc: '', offset: 0, size: 1 },
  ...p,
});
const stripes: MaterialInfo = {
  id: 'stripes',
  state: 'ok',
  problem: null,
  shader: 'stripes.glsl',
  values: { roughness: 0.3, tint: [2, 3, 4], width: 0.1, count: 3, flip: true },
  declaration: {
    doc: null,
    params: [
      param({ name: 'width', type: 'float', min: 0, max: 1, unit: 'm', doc: 'Stripe width.' }),
      param({ name: 'tint', type: 'vec3', default: [1, 1, 1], size: 3 }),
      param({ name: 'count', type: 'int', min: 1, max: 8 }),
      param({ name: 'flip', type: 'bool' }),
    ],
  },
};
const fractional: MaterialInfo = {
  ...stripes,
  values: { steps: 2 },
  declaration: {
    doc: null,
    params: [param({ name: 'steps', type: 'int', default: [2], min: 1.4, max: 3.5 })],
  },
};

let tell: (r: MaterialsReport) => void;
/** What `material.create` answers, and what it was asked. */
let creates: (params: unknown) => Promise<unknown>;
let host: HTMLDivElement;
let root: Root;
let store: EditorScene;
beforeEach(() => {
  setEngineClient({
    on: (type: string, cb: (e: unknown) => void) => {
      if (type === 'material.files') tell = (r) => cb({ type, ...r });
      return () => {};
    },
    connected: () => true,
    request: (type: string, req: { api: string; method: string; params: unknown }) => {
      expect([type, req.api, req.method]).toEqual(['doc.call', 'material', 'create']);
      return creates(req.params);
    },
  } as unknown as EngineClient);
  appSceneRegistry.materials = editorMaterials;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  clearLatestEvents(['material.files']);
  appSceneRegistry.materials = null;
});

const entity = () => store.doc.scene.entities[0]!;
const data = () => roleDataOf(entity());
const section = () =>
  entitySectionSpecs(entity(), getComponentSections(), appSceneRegistry).find((x) =>
    ['entity-a-mesh', 'entity-a-sdf'].includes(x.id),
  )!;

function render() {
  const s = section();
  act(() =>
    root.render(
      <>
        {s.rows.map((r) => (
          <EntityRow
            key={r.key}
            section={s}
            rowKey={r.key}
            label={r.label}
            ctx={{ entity: entity(), store, readOnly: false }}
          />
        ))}
      </>,
    ),
  );
}

function open(d: JsonObject, report: Partial<MaterialsReport> = {}) {
  const e = testEntity({
    id: 'm',
    name: 'Cube',
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: d,
    components: [],
  });
  store = createEditorScene('main', { version: 8, entities: [e] } as never);
  act(() => tell({ files: [], materials: [stripes], project: ['metal', 'stripes'], ...report }));
  render();
}

const el = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const shown = (id: string) => Number(el(id).getAttribute('aria-valuenow'));
const click = (id: string) => {
  act(() => el(id).click());
  render();
};
const source = (id: string) => el(`inspector-mesh-${id}-menu`).getAttribute('aria-label')!;

function type(id: string, text: string) {
  act(() => {
    el(id).focus();
    el(id).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  const i = host.querySelector<HTMLInputElement>('.rr-vernia input:focus')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(i, text);
    i.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => void i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  render();
}

describe('the rows of a mesh with a material file', () => {
  it('show the material values, a row per declared param after the built-in ones', () => {
    open({ material: 'stripes' });
    expect(shown('inspector-mesh-roughness')).toBe(0.3);
    expect(shown('inspector-mesh-metallic')).toBe(0);
    expect(
      section()
        .rows.map((r) => r.key)
        .slice(-5, -1),
    ).toEqual([...['mesh-param-width', 'mesh-param-tint', 'mesh-param-count', 'mesh-param-flip']]);
    expect(shown('inspector-mesh-param-width')).toBe(0.1);
    expect(['x', 'y', 'z'].map((a) => shown(`inspector-mesh-param-tint-${a}`))).toEqual([2, 3, 4]);
    expect(source('param-width')).toBe('width: material value');
    // the numbers have a key marker (Record), a bool has none
    const marked = section().rows.filter((r) =>
      fieldPathOfRow(section().entity, r.key, entity(), appSceneRegistry),
    );
    expect(marked.map((r) => r.key).filter((k) => k.startsWith('mesh-param-'))).toEqual([
      ...['mesh-param-width', 'mesh-param-tint', 'mesh-param-count'],
    ]);
  });

  it('an edit stores the own value (one step); Revert returns to the material value', () => {
    open({ material: 'stripes' });
    type('inspector-mesh-param-tint-y', '9');
    expect(data()['params']).toEqual({ tint: [2, 9, 4] });
    type('inspector-mesh-param-tint-x', '1');
    expect(data()['params']).toEqual({ tint: [1, 9, 4] });
    type('inspector-mesh-param-count', '4.6');
    click('inspector-mesh-param-flip');
    expect(data()['params']).toEqual({ tint: [1, 9, 4], count: 5, flip: false });
    expect(store.doc.undo).toHaveLength(4);
    act(() => el('inspector-mesh-param-tint-menu').click());
    click('mesh-value-revert');
    expect(data()['params']).toEqual({ count: 5, flip: false });
    expect(shown('inspector-mesh-param-tint-y')).toBe(3);
  });

  it('M4F3: UV Scale shows the material value or the own one; edit, undo, Revert', () => {
    const uv = () => ['u', 'v'].map((a) => shown(`inspector-mesh-uvScale-${a}`));
    const material = { ...stripes, values: { ...stripes.values, uvScale: [2, 3] } };
    open({ material: 'stripes' }, { materials: [material] });
    expect(uv()).toEqual([2, 3]);
    expect(source('uvScale')).toBe('UV Scale: material value');
    // the first edit stores both numbers; negative = mirrored
    type('inspector-mesh-uvScale-u', '-4');
    expect(data()['params']).toEqual({ uvScale: [-4, 3] });
    expect(source('uvScale')).toBe('UV Scale: set on this entity');
    type('inspector-mesh-uvScale-v', '5');
    expect(data()['params']).toEqual({ uvScale: [-4, 5] });
    expect(store.doc.undo).toHaveLength(2);
    act(() => void undoEditorScene(store));
    render();
    expect(uv()).toEqual([-4, 3]);
    const { rows, entity: binding } = section();
    expect(rows.filter((r) => r.label === 'UV Scale').map((r) => r.key)).toEqual(['mesh-uvScale']);
    expect(keepPathOfRow(binding, 'mesh-uvScale', entity())!.slice(-2)).toEqual([
      ...['params', 'uvScale'],
    ]);
    click('inspector-mesh-uvScale-menu');
    click('mesh-value-revert');
    expect(data()).not.toHaveProperty('params');
    expect(uv()).toEqual([2, 3]);
  });

  describe('M3e2: a vec3 marked `"ui": "color"`', () => {
    const colour = (p: Partial<MaterialParam>, glow: number[]): Partial<MaterialsReport> => ({
      materials: [
        {
          ...stripes,
          values: { glow },
          declaration: {
            doc: null,
            params: [
              param({ name: 'glow', type: 'vec3', default: [0, 0, 0], size: 3, ui: 'color', ...p }),
            ],
          },
        },
      ],
    });
    const hex = () => el('inspector-mesh-param-glow-hex') as HTMLInputElement;
    function typeHex(text: string) {
      act(() => {
        hex().focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          hex(),
          text,
        );
        hex().dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(
        () =>
          void hex().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
      );
      render();
    }

    it('is a hex over linear values and its scale up to the max; Revert as for Emissive', () => {
      open({ material: 'stripes' }, colour({ min: 0, max: 4 }, [2, 0, 0]));
      expect(hex().value.toLowerCase()).toContain('ff0000');
      expect(shown('inspector-mesh-param-glow-intensity')).toBe(2);
      typeHex('#808080');
      // linear, times the scale
      const grey = (data()['params'] as { glow: number[] }).glow;
      for (const v of grey) expect(v).toBeCloseTo(2 * 0.21586, 4);
      expect(source('param-glow')).toBe('glow: set on this entity');
      type('inspector-mesh-param-glow-intensity', '9');
      expect((data()['params'] as { glow: number[] }).glow[0]).toBeCloseTo(4 * 0.21586, 4);
      expect(store.doc.undo).toHaveLength(2);
      act(() => el('inspector-mesh-param-glow-menu').click());
      click('mesh-value-revert');
      expect(data()).toEqual({ kind: 'cube', material: 'stripes' });
      expect(shown('inspector-mesh-param-glow-intensity')).toBe(2);
    });

    it('is never written past a max with more decimals than the field keeps', () => {
      const max = 1.2345678;
      open({ material: 'stripes' }, colour({ min: 0, max }, [1, 0, 0]));
      type('inspector-mesh-param-glow-intensity', '9');
      expect(data()['params']).toEqual({ glow: [max, 0, 0] });
    });

    it('keeps the three numbers when its range does not fit a colour', () => {
      open({ material: 'stripes' }, colour({ min: -1, max: 1 }, [-0.5, 0, 0]));
      expect(hex()).toBeNull();
      expect(shown('inspector-mesh-param-glow-x')).toBe(-0.5);
    });
  });

  it('S3: an int whose range has fractional ends stops at the whole numbers inside it', () => {
    open({ material: 'stripes' }, { materials: [fractional] });
    const dragged = (dx: number) => {
      for (const [type, x] of [
        ['pointerdown', 0],
        ['pointermove', dx],
        ['pointerup', dx],
      ] as const)
        act(() => {
          const e = new MouseEvent(type, { bubbles: true, clientX: x, button: 0 });
          el('inspector-mesh-param-steps').dispatchEvent(Object.assign(e, { pointerId: 1 }));
        });
      render();
      return data()['params'];
    };
    expect(dragged(4000)).toEqual({ steps: 3 });
    expect(dragged(-4000)).toEqual({ steps: 2 });
  });

  it('S2: the Colour swatch shows the sRGB value as it is', () => {
    open({ material: 'stripes', color: [0.5, 0, 1] });
    expect(el('inspector-mesh-swatch').style.background).toBe('rgb(128, 0, 255)');
  });

  it('a value the material does not take is kept and marked with the reason', () => {
    open({ material: 'stripes', params: { width: 7, old: 2 } });
    expect(shown('inspector-mesh-param-width')).toBe(0.1);
    expect(source('param-width')).toMatch(/ignored: out of range \[0, 1\]/);
    expect(source('param-old')).toMatch(/ignored: the material has no such param/);
    expect(el('inspector-mesh-param-old').textContent).toBe('2');
    act(() => el('inspector-mesh-param-old-menu').click());
    click('mesh-value-revert');
    expect(data()['params']).toEqual({ width: 7 });
    // not known yet: nothing is judged
    act(() =>
      tell({ files: [], project: ['stripes'], materials: [{ ...stripes, declaration: null }] }),
    );
    render();
    expect(source('param-width')).toBe('width: set on this entity');
  });
});

describe('the Material row', () => {
  const options = () => {
    act(() => el('inspector-mesh-material').click());
    return [...document.querySelectorAll('[data-testid^="inspector-mesh-material-option-"]')].map(
      (o) => o.textContent!.trim(),
    );
  };

  it('offers Default and the project files; a choice is one undo step stored as mesh.material', () => {
    open({}, { project: ['default', 'metal', 'stripes'] });
    expect(el('inspector-mesh-material').textContent).toContain('Default');
    expect(options()).toEqual(['Default', 'metal', 'stripes', 'New Material…']);
    click('inspector-mesh-material-option-stripes');
    expect(data()).toEqual({ kind: 'cube', material: 'stripes' });
    expect(shown('inspector-mesh-roughness')).toBe(0.3);
    options();
    click('inspector-mesh-material-option-default');
    expect(data()).toEqual({ kind: 'cube' });
    expect(store.doc.undo).toHaveLength(2);
    act(() => void undoEditorScene(store));
    expect(data()['material']).toBe('stripes');
  });

  it('M3c: Edit selects the material; off with the reason when there is no file', () => {
    const edit = () => el('inspector-mesh-material-edit') as HTMLButtonElement;
    const tip = () => edit().closest('[data-tip]')?.getAttribute('data-tip');
    open({ material: 'stripes' });
    act(() => edit().click());
    expect(getAppSelection().items).toEqual([{ kind: 'material', id: 'stripes' }]);
    open({});
    expect(edit().disabled).toBe(true);
    expect(tip()).toMatch(/built-in look has no file/);
    open({}, { project: ['default'] });
    expect(edit().disabled).toBe(false);
    open({ material: 'gone' });
    expect(edit().disabled).toBe(true);
  });

  describe('M4R: New Material', () => {
    const field = () => el('inspector-new-material-name') as HTMLInputElement;
    const typeName = (text: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          field(),
          text,
        );
        field().dispatchEvent(new Event('input', { bubbles: true }));
      });
    const submit = () => act(async () => el('inspector-new-material-ok').click());
    const mesh = (id: string, d: JsonObject) =>
      testEntity({
        ...{ id, name: id, parent: null, role: 'mesh', sub: 'cube', data: d, components: [] },
        transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      });
    const materials = () => store.doc.scene.entities.map((e) => roleDataOf(e)['material']);
    const begin = () => {
      open({ material: 'metal' }, { project: ['metal', 'New-Material'] });
      store = createEditorScene('main', {
        version: 8,
        entities: [mesh('m', { material: 'metal' }), mesh('n', {}), mesh('o', {})],
      } as never);
      setSelection(getAppSelection(), entityItems(['m', 'n']));
      render();
      options();
      click('inspector-mesh-material-option-+new');
    };

    it('the file goes to every selected mesh in one undo step; the selection stays', async () => {
      const asked: unknown[] = [];
      creates = async (params) => (asked.push(params), { ok: true, result: {} });
      begin();
      expect(field().value).toBe('new-material-2'); // the first free name, ignoring case
      expect(materials()).toEqual(['metal', undefined, undefined]);
      typeName('gold');
      await submit();
      expect(asked).toEqual([{ name: 'gold', values: {} }]);
      expect(materials()).toEqual(['gold', 'gold', undefined]);
      expect(store.doc.undo).toHaveLength(1);
      expect(getAppSelection().items.map((x) => x.id)).toEqual(['m', 'n']);
      expect(field()).toBeNull();
      act(() => void undoEditorScene(store));
      expect(materials()).toEqual(['metal', undefined, undefined]);
    });

    it('a refused name says why and can be corrected; Escape leaves everything as it was', async () => {
      const message = 'materials/metal.material.json already exists';
      creates = async () => ({ ok: false, error: { code: 'invalid', message } });
      begin();
      typeName('metal');
      await submit();
      expect(el('inspector-new-material-problem').textContent).toBe(message);
      act(
        () =>
          void field().dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
          ),
      );
      expect(field()).toBeNull();
      expect(el('inspector-mesh-material').getAttribute('data-value')).toBe('metal');
      expect(materials()).toEqual(['metal', undefined, undefined]);
      expect(store.doc.undo).toHaveLength(0);
    });
  });

  describe('M4U: an SDF object', () => {
    const openSdf = (d: JsonObject) => {
      open({}, { project: ['default', 'metal'] });
      const sdf = testEntity({
        ...{ id: 's', name: 'Blob', parent: null, role: 'sdf', components: [] },
        data: { map: 'blob.glsl', size: [1, 1, 1], ...d },
        transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      });
      store = createEditorScene('main', { version: 8, entities: [sdf] } as never);
      render();
    };
    it('None is not `default`; the first material takes the default colour off, one undo step', () => {
      openSdf({ color: [...DEFAULT_SDF_COLOR] });
      expect(el('inspector-mesh-material').textContent).toContain('None');
      expect(el('inspector-mesh-material').getAttribute('data-tip')).toContain(
        'not the default material',
      );
      expect((el('inspector-mesh-material-edit') as HTMLButtonElement).disabled).toBe(true);
      expect(options()).toEqual(['None', 'default', 'metal', 'New Material…']);
      click('inspector-mesh-material-option-metal');
      expect(data()).toMatchObject({ material: 'metal' });
      expect(data()).not.toHaveProperty('color');
      expect(store.doc.undo).toHaveLength(1);
      act(() => void undoEditorScene(store));
      render();
      expect(data()).toMatchObject({ color: DEFAULT_SDF_COLOR });
      expect(data()).not.toHaveProperty('material');
    });
    it('M4F3: an own UV Scale has its row, and Revert removes it', () => {
      openSdf({ material: 'metal', params: { uvScale: [4, 4] } });
      expect(shown('inspector-mesh-uvScale-u')).toBe(4);
      expect(source('uvScale')).toBe('UV Scale: set on this entity');
      click('inspector-mesh-uvScale-menu');
      click('mesh-value-revert');
      expect(data()).not.toHaveProperty('params');
      expect(shown('inspector-mesh-uvScale-u')).toBe(1);
    });
    it('a colour somebody chose stays, and can be given back to the material', () => {
      openSdf({ color: [1, 0, 0], material: 'metal' });
      options();
      click('inspector-mesh-material-option-default');
      expect(data()).toMatchObject({ color: [1, 0, 0], material: 'default' });
      click('inspector-mesh-color-menu');
      click('mesh-value-revert');
      expect(data()).not.toHaveProperty('color');
      options();
      click('inspector-mesh-material-option-+none');
      expect(data()).not.toHaveProperty('material');
    });
  });

  it('a named file that is not there is shown as missing', () => {
    open({ material: 'gone' });
    expect(el('inspector-mesh-material').textContent).toContain('gone (missing)');
    expect(options()).toEqual([
      ...['Default', 'metal', 'stripes', 'gone (missing)', 'New Material…'],
    ]);
  });
});

it('createMaterialAnswers: computed once per report; an untold material is unknown', () => {
  let report: MaterialsReport | null = null;
  const m = createMaterialAnswers(() => report);
  expect(m.of('stripes')).toEqual({ values: null, declaration: null });
  const r = m.revision();
  report = { files: [], project: [], materials: [stripes] };
  expect(m.revision()).toBe(r + 1);
  expect(m.of('stripes')).toBe(m.of('stripes'));
  expect(m.of('stripes').values?.user?.get('tint')).toEqual([2, 3, 4]);
  expect(m.of('x').declaration).toBeNull();
});
