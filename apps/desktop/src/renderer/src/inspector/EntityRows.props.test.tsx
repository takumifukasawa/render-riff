// @vitest-environment jsdom
// SB03 (decision 0022 C): a project script component's props in the inspector: one control per
// prop kind, an edit is one undo step in Edit, a prop a script writes is read-only in Play, the ref
// picker offers only the entities having that component, Add Component lists project components in
// their own group, and the component is Missing again when its type goes.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineClient } from '../host/engine-client';
import {
  defineComponent,
  Entity as EntityToken,
  prop,
  propsMeta,
  type Entity,
} from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import { createEditorScene, undoEditorScene, type EditorScene } from '../scene/scene-store';
import { syncProjectComponents } from '../scripts/project-components';
import { entitySectionSpecs } from './entity-sections';
import { EntityRow, getComponentSections, type EntityRowCtx } from './EntityRows';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const Spin = defineComponent({
  id: 'sb03Spin',
  props: {
    speed: prop.number({ default: 1, min: 0, max: 10, label: 'Speed' }),
    on: prop.boolean({ default: true }),
    mode: prop.enum(['loop', 'once']),
    tint: prop.color({ default: [1, 0.5, 0] }),
    axis: prop.vec3({ default: [0, 1, 0] }),
    tag: prop.string({ default: 'a' }),
    target: prop.ref(EntityToken),
  },
});
const Pulse = defineComponent({ id: 'sb03Pulse', props: { of: prop.ref(Spin) } });

const schemas = [
  { id: Spin.id, file: 'scripts/spin.ts', exportName: 'Spin', props: propsMeta(Spin) },
  { id: Pulse.id, file: 'scripts/pulse.ts', exportName: 'Pulse', props: propsMeta(Pulse) },
];

const cube = (id: string, name: string, components: Entity['components'] = []): Entity =>
  testEntity({
    id,
    name,
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [1, 1, 1] },
    components,
  });

let host: HTMLDivElement;
let root: Root;
let store: EditorScene;
beforeEach(() => {
  syncProjectComponents(appSceneRegistry, schemas);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  store = createEditorScene('main', {
    version: 8,
    entities: [
      cube('a', 'A', [{ id: 'c-spin', type: Spin.id, data: { speed: 2 } }]),
      cube('b', 'B', [{ id: 'c-spin', type: Spin.id, data: {} }]),
      cube('c', 'C', [{ id: 'c-pulse', type: Pulse.id, data: { of: null } }]),
    ],
  } as never);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  syncProjectComponents(appSceneRegistry, []);
});

function render(id: string, o: { scriptFields?: string[]; scriptsChanged?: boolean } = {}) {
  const e = store.doc.scene.entities.find((x) => x.id === id)!;
  const ctx: EntityRowCtx = {
    entity: e,
    store,
    readOnly: false,
    ...(o.scriptFields ? { scriptFields: o.scriptFields } : {}),
  };
  const sections = entitySectionSpecs(e, getComponentSections(), appSceneRegistry, undefined, o);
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

const field = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const spinData = () => store.doc.scene.entities[0]!.components.at(-1)!.data;

describe('project component props (SB03)', () => {
  it('one control per prop kind, with the stored value or the default', () => {
    const sections = render('a');
    const s = sections.find((x) => x.id === `entity-c-${Spin.id}`)!;
    expect(s.title).toBe('Spin');
    expect(field(`inspector-prop-${Spin.id}-speed-slider`)?.getAttribute('aria-valuenow')).toBe(
      '2',
    );
    expect(field(`inspector-prop-${Spin.id}-on`)?.getAttribute('aria-checked')).toBe('true');
    expect(field(`inspector-prop-${Spin.id}-mode`)).toBeTruthy();
    expect((field(`inspector-prop-${Spin.id}-tint`) as HTMLInputElement).value).toBe('#ff8000');
    expect(field(`inspector-prop-${Spin.id}-axis-y`)?.getAttribute('aria-valuenow')).toBe('1');
    expect((field(`inspector-prop-${Spin.id}-tag`) as HTMLInputElement).value).toBe('a');
    expect(field(`inspector-prop-${Spin.id}-target`)).toBeTruthy();
  });

  it('Edit: a click is one undoable edit of the authored data', () => {
    render('a');
    act(() => field(`inspector-prop-${Spin.id}-on`)!.click());
    expect(spinData()['on']).toBe(false);
    undoEditorScene(store);
    expect(spinData()['on']).toBeUndefined();
  });

  it('a colour picker drag is one undo step; Escape mid-drag leaves no step (R3, K9)', () => {
    render('a');
    const tint = `inspector-prop-${Spin.id}-tint`;
    const open = () => act(() => field(`${tint}-swatch`)!.click());
    const drag = (steps: Array<[string, number, number]>) => {
      const plane = document.querySelector<HTMLElement>('.vn-color-plane')!;
      plane.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 }) as DOMRect;
      plane.setPointerCapture = () => {};
      plane.releasePointerCapture = () => {};
      plane.hasPointerCapture = () => true;
      for (const [type, x, y] of steps)
        act(() => {
          const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 });
          Object.defineProperty(e, 'pointerId', { value: 1 });
          plane.dispatchEvent(e);
        });
      return plane;
    };
    open();
    drag([
      ['pointerdown', 20, 20],
      ['pointermove', 60, 40],
      ['pointermove', 80, 50],
      ['pointerup', 80, 50],
    ]);
    expect(spinData()['tint']).toBeDefined();
    expect(store.doc.undo).toHaveLength(1);
    undoEditorScene(store);
    expect(spinData()['tint']).toBeUndefined();
    expect(store.doc.undo).toHaveLength(0);
    // Escape mid-drag: vernia-ui restores the colour and ends the drag as 'cancel' (popover stays
    // open), so no undo step is left
    const plane = drag([
      ['pointerdown', 20, 20],
      ['pointermove', 60, 40],
    ]);
    act(() => {
      plane.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(document.querySelector('.vn-color-popover')).not.toBeNull();
    expect(spinData()['tint']).toBeUndefined();
    expect(store.doc.undo).toHaveLength(0);
  });

  it('a number with both bounds is a slider: a drag is one undo step, keys and typing one each', () => {
    render('a');
    const track = field(`inspector-prop-${Spin.id}-speed-slider`)!;
    track.setPointerCapture = () => {};
    track.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 10 }) as DOMRect;
    const ptr = (type: string, x: number) =>
      act(() => {
        const ev = new MouseEvent(type, { clientX: x, button: 0, bubbles: true, cancelable: true });
        Object.defineProperty(ev, 'pointerId', { value: 1 });
        track.dispatchEvent(ev);
      });
    ptr('pointerdown', 30);
    ptr('pointermove', 60);
    ptr('pointermove', 80);
    expect(spinData()['speed']).not.toBe(2); // live while dragging
    ptr('pointerup', 80);
    expect(store.doc.undo).toHaveLength(1);
    undoEditorScene(store);
    expect(spinData()['speed']).toBe(2); // the value before the drag, in one step
    // a key is its own step
    act(() => {
      track.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(spinData()['speed']).toBeGreaterThan(2);
    expect(store.doc.undo).toHaveLength(1);
  });

  it('a number with one bound or none stays a number field (drag / type)', () => {
    render('a');
    expect(field(`inspector-prop-${Spin.id}-speed-slider`)).toBeTruthy();
    syncProjectComponents(appSceneRegistry, [
      {
        id: Spin.id,
        file: 'scripts/spin.ts',
        exportName: 'Spin',
        props: propsMeta(
          defineComponent({ id: Spin.id, props: { speed: prop.number({ default: 1, min: 0 }) } }),
        ),
      },
    ]);
    render('a');
    expect(field(`inspector-prop-${Spin.id}-speed-slider`)).toBeNull();
    expect(field(`inspector-prop-${Spin.id}-speed`)?.getAttribute('role')).toBe('spinbutton');
  });

  it('Play: a prop a script writes is read-only; the others stay editable', () => {
    render('a', { scriptFields: ['components.c-spin.data.on'] });
    expect(field('inspector-script-driven')?.textContent).toBe('on');
    expect((field(`inspector-prop-${Spin.id}-on`) as HTMLButtonElement).disabled).toBe(true);
    expect(field(`inspector-prop-${Spin.id}-speed-slider`)?.getAttribute('aria-disabled')).not.toBe(
      'true',
    );
  });

  it('a save during Play: "changed: Restart to apply" on the section', () => {
    render('a', { scriptsChanged: true });
    expect(field('inspector-script-changed')?.textContent).toBe('changed: Restart to apply');
  });

  it('SB06: Open in editor hands the script file of the component to main', () => {
    const open = vi.fn(async () => ({ ok: true }));
    (window as unknown as { api: unknown }).api = { scriptTools: { open } };
    const subs: Record<string, (e: unknown) => void> = {};
    setEngineClient({ on: (t: string, cb: (e: unknown) => void) => (subs[t] = cb) } as never);
    subs['scripts.state']!({
      type: 'scripts.state',
      generation: 1,
      loading: false,
      changed: false,
      components: [{ id: Spin.id, file: 'scripts/spin.ts', exportName: 'Spin', props: [] }],
      diagnostics: [],
    });
    render('a');
    expect(field('inspector-script-file')?.textContent).toBe('scripts/spin.ts');
    act(() => field('inspector-script-open')!.click());
    expect(open).toHaveBeenCalledWith('scripts/spin.ts');
  });

  it('ref(<component>): the picker offers the entities having that component', () => {
    render('c');
    const sel = field(`inspector-prop-${Pulse.id}-of`)!;
    act(() => sel.click());
    const labels = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
    expect(labels).toEqual(['(none)', 'A', 'B']);
  });

  it('Add Component: project components in their own group', () => {
    render('c');
    act(() => field('inspector-add-component')!.click());
    const menu = document.querySelector('[data-testid="inspector-add-component-menu"]')!;
    expect(menu.textContent).toContain('Project scripts');
    expect(field(`inspector-add-component-${Spin.id}`)).toBeTruthy();
    // Pulse is already on C
    expect(field(`inspector-add-component-${Pulse.id}`)).toBeNull();
    act(() => field(`inspector-add-component-${Spin.id}`)!.click());
    const c = store.doc.scene.entities.find((e) => e.id === 'c')!;
    expect(c.components.find((x) => x.type === Spin.id)?.data).toMatchObject({
      speed: 1,
      mode: 'loop',
    });
  });

  it('the type is gone: Missing, the data kept', () => {
    syncProjectComponents(appSceneRegistry, []);
    const sections = render('a');
    const s = sections.find((x) => x.id === `entity-c-${Spin.id}`)!;
    expect(s.title).toBe(`Missing: ${Spin.id} (type not loaded)`);
    expect(field(`inspector-component-summary-${Spin.id}`)?.textContent).toBe('{"speed":2}');
  });
});
