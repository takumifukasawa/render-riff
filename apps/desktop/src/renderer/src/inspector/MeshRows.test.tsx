// @vitest-environment jsdom
// M1b: the Mesh section's material rows: they show what the mesh is drawn with, write the entity's own
// value (one undo step), mark it, and "Revert to material value" removes it again.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JsonObject } from '@render-riff/scene';
import { roleDataOf, rot, testEntity } from '@render-riff/scene/src/test-builders';
import { appSceneRegistry } from '../scene/app-registry';
import { createEditorScene, undoEditorScene, type EditorScene } from '../scene/scene-store';
import { entitySectionSpecs } from './entity-sections';
import { EntityRow, getComponentSections } from './EntityRows';
import { clearMeshValueEdit, isColourParam, meshParamEdit } from './mesh-values';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let store: EditorScene;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const entity = () => store.doc.scene.entities[0]!;
const data = () => roleDataOf(entity());

function render() {
  const e = entity();
  const s = entitySectionSpecs(e, getComponentSections(), appSceneRegistry).find(
    (x) => x.id === 'entity-a-mesh',
  )!;
  act(() =>
    root.render(
      <>
        {s.rows.map((r) => (
          <EntityRow
            key={r.key}
            section={s}
            rowKey={r.key}
            label={r.label}
            ctx={{ entity: e, store, readOnly: false }}
          />
        ))}
      </>,
    ),
  );
}

function open(d: JsonObject) {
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
  render();
}

const el = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
/** The text box of a colour field. */
const hex = (id: string) => {
  const x = el(id);
  return (x instanceof HTMLInputElement ? x : x.querySelector('input'))!;
};
const shown = (id: string) => Number(el(id).getAttribute('aria-valuenow'));

/** Enter `text` in the input `i` and press Enter. */
function enter(i: HTMLInputElement, text: string) {
  act(() => {
    i.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(i, text);
    i.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => {
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  render();
}

/** Open the number field `id`, type `text`, Enter. */
function type(id: string, text: string) {
  act(() => {
    el(id).focus();
    el(id).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  enter(host.querySelector<HTMLInputElement>('.rr-vernia input:focus, input:focus')!, text);
}

const marked = (name: string) =>
  el(`inspector-mesh-${name}-menu`).closest('.rr-override')!.getAttribute('data-overridden');

describe('Mesh material rows (M1b)', () => {
  it('a mesh with nothing stored shows the built-in values, unmarked; grey, not black', () => {
    open({});
    for (const c of ['r', 'g', 'b']) expect(shown(`inspector-mesh-color-${c}`)).toBe(0.8);
    expect(el('inspector-mesh-swatch').style.background).not.toMatch(/rgb\(0,? 0,? 0\)/);
    expect(shown('inspector-mesh-roughness')).toBe(0.5);
    expect(shown('inspector-mesh-metallic')).toBe(0);
    expect(hex('inspector-mesh-emissive-hex').value.toLowerCase()).toContain('000000');
    expect(shown('inspector-mesh-emissiveIntensity')).toBe(1);
    for (const a of ['u', 'v']) expect(shown(`inspector-mesh-uvScale-${a}`)).toBe(1);
    for (const n of ['color', 'roughness', 'metallic', 'emissive', 'emissiveIntensity', 'uvScale'])
      expect(marked(n)).toBeNull();
  });

  it('typed values are stored on the entity, one undo step each, and marked', () => {
    open({});
    type('inspector-mesh-roughness', '0.2');
    expect(data()).toEqual({ kind: 'cube', params: { roughness: 0.2 } });
    type('inspector-mesh-metallic', '1');
    expect(data()).toEqual({ kind: 'cube', params: { roughness: 0.2, metallic: 1 } });
    type('inspector-mesh-color-g', '0');
    expect(data()['color']).toEqual([0.8, 0, 0.8]);
    type('inspector-mesh-color-r', '1');
    expect(data()['color']).toEqual([1, 0, 0.8]);
    expect([marked('roughness'), marked('metallic'), marked('color'), marked('emissive')]).toEqual([
      'true',
      'true',
      'true',
      null,
    ]);
    expect(store.doc.undo).toHaveLength(4);
    for (let i = 0; i < 4; i++) undoEditorScene(store);
    expect(data()).toEqual({ kind: 'cube' });
  });

  it('Emissive: a linear colour by hex, then its intensity', () => {
    open({ params: { roughness: 0.2 } });
    enter(hex('inspector-mesh-emissive-hex'), '#ff0000');
    expect(data()['params']).toEqual({ roughness: 0.2, emissive: [1, 0, 0] });
    type('inspector-mesh-emissive-intensity', '4');
    expect(data()['params']).toEqual({ roughness: 0.2, emissive: [4, 0, 0] });
    expect(store.doc.undo).toHaveLength(2);
  });

  it('M3e2: Emissive Intensity is a number of its own, 0 to 10, with Revert', () => {
    open({ params: { emissive: [2, 0, 0] } });
    type('inspector-mesh-emissiveIntensity', '3');
    expect(data()['params']).toEqual({ emissive: [2, 0, 0], emissiveIntensity: 3 });
    type('inspector-mesh-emissiveIntensity', '99');
    expect(data()['params']).toEqual({ emissive: [2, 0, 0], emissiveIntensity: 10 });
    expect(marked('emissiveIntensity')).toBe('true');
    // the scale of the stored colour is another number, with another name
    expect(shown('inspector-mesh-emissive-intensity')).toBe(2);
    expect(el('inspector-mesh-emissive-intensity').getAttribute('aria-label')).toBe(
      'Emissive colour scale',
    );
    act(() => el('inspector-mesh-emissiveIntensity-menu').click());
    act(() => document.querySelector<HTMLElement>('[data-testid="mesh-value-revert"]')!.click());
    render();
    expect(data()['params']).toEqual({ emissive: [2, 0, 0] });
    expect(shown('inspector-mesh-emissiveIntensity')).toBe(1);
    expect(store.doc.undo).toHaveLength(3);
  });

  it('Revert to material value removes the own value (one undo step)', () => {
    open({ color: [1, 0, 0], params: { roughness: 0.2 } });
    const revert = (name: string) => {
      act(() => el(`inspector-mesh-${name}-menu`).click());
      const item = document.querySelector<HTMLElement>('[data-testid="mesh-value-revert"]')!;
      act(() => item.click());
      render();
    };
    revert('roughness');
    expect(data()).toEqual({ kind: 'cube', color: [1, 0, 0] });
    revert('color');
    expect(data()).toEqual({ kind: 'cube' });
    expect(store.doc.undo).toHaveLength(2);
    undoEditorScene(store);
    expect(data()['color']).toEqual([1, 0, 0]);
  });

  it('a stored value that does not fit is marked and named in the Menu, the built-in one is shown', () => {
    open({ params: { roughness: 7 } });
    expect(shown('inspector-mesh-roughness')).toBe(0.5);
    expect(marked('roughness')).toBe('true');
    expect(el('inspector-mesh-roughness-menu').getAttribute('aria-label')).toMatch(/ignored/);
  });
});

describe('mesh-values', () => {
  it('isColourParam: the mark, and a range a hex + scale cannot leave', () => {
    const p = (min: number | null, max: number | null, ui?: 'color') =>
      isColourParam({
        ...{ name: 'tint', type: 'vec3', default: [1, 1, 1], unit: null, doc: '', offset: 0 },
        ...{ size: 3, min, max, ...(ui ? { ui } : {}) },
      });
    expect([p(null, null), p(0, 1)]).toEqual([false, false]);
    expect([p(null, null, 'color'), p(0, 1, 'color'), p(0, 4, 'color')]).toEqual([
      ...[true, true, true],
    ]);
    expect([p(-1, 1, 'color'), p(0.1, 1, 'color'), p(0, 0.5, 'color')]).toEqual([
      ...[false, false, false],
    ]);
  });

  it('the first param brings its object, the last one takes it away', () => {
    expect(meshParamEdit({}, 'metallic').keys).toEqual(['params']);
    expect(meshParamEdit({}, 'metallic').wrap(1)).toEqual({ metallic: 1 });
    expect(meshParamEdit({ params: {} }, 'metallic').keys).toEqual(['params', 'metallic']);
    const two = { params: { metallic: 1, roughness: 1 } };
    expect(clearMeshValueEdit(two, 'metallic')).toEqual({ keys: ['params', 'metallic'] });
    expect(clearMeshValueEdit({ params: { metallic: 1 } }, 'metallic')).toEqual({
      keys: ['params'],
    });
    expect(clearMeshValueEdit({}, 'color')).toBeNull();
  });
});
