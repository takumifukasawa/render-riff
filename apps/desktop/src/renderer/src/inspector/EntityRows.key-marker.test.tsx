// @vitest-environment jsdom
// TBK6 (decision 0032 D2 / D3 / D11): key marker slots on entity rows, the action sent at
// pointerdown, and the notice overlay that takes no room.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appSceneRegistry } from '../scene/app-registry';
import { createEditorScene } from '../scene/scene-store';
import { entitySectionSpecs } from './entity-sections';
import { EntityRow, getComponentSections, type EntityRowCtx } from './EntityRows';
import { InspectorKeyNotice } from './Inspector';
import { markerPage, type MarkerPage } from './key-marker-fixtures';
import { KeyMarkerWiringProvider, type KeyClick } from './key-marker-wiring';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let p: MarkerPage;
let clicks: KeyClick[];
let onKey: (() => void) | null;
let store: ReturnType<typeof createEditorScene>;
const position = () => store.doc.scene.entities.find((e) => e.id === 'cube')!.transform.t;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  p = markerPage({ components: 1, tracks: 1, keys: 3 });
  clicks = [];
  onKey = null;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(readOnly = false) {
  const entity = p.entity();
  const ctx: EntityRowCtx = {
    entity,
    store: (store = createEditorScene('main', p.scene)),
    readOnly,
  };
  const sections = entitySectionSpecs(entity, getComponentSections(), appSceneRegistry);
  act(() =>
    root.render(
      <KeyMarkerWiringProvider
        wiring={{
          store: p.store,
          key: (c) => {
            onKey?.();
            clicks.push(c);
          },
        }}
      >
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
      </KeyMarkerWiringProvider>,
    ),
  );
}

const marker = (row: string) =>
  host.querySelector<HTMLElement>(`[data-testid="inspector-key-${row}"]`);
const down = (el: Element, button = 0) =>
  act(() => {
    el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button }));
  });
const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
/** A full press: pointerdown, then click (the action is sent on the click). */
const press = (el: Element, button = 0) => {
  down(el, button);
  click(el);
};
const vecRow = () =>
  [...host.querySelectorAll<HTMLElement>('[data-slot="key-marker"]')]
    .map((m) => m.dataset.testid!)
    .find((id) => id !== 'inspector-key-transform-position' && !id.includes('transform'))!;

describe('key markers on entity rows (0032)', () => {
  it('animatable rows get a marker, the others none', () => {
    render();
    expect(marker('transform-position')?.dataset.state).toBe('untracked');
    expect(marker('entity-name')).toBeNull();
    expect(host.querySelector('[data-row="entity-name"] [data-slot="key-marker"]')).toBeNull();
    expect(vecRow()).toBeTruthy();
  });

  it('the action decided at pointerdown is sent on click (add on untracked, remove on keyed)', () => {
    render();
    down(marker('transform-position')!);
    expect(clicks).toHaveLength(0);
    click(marker('transform-position')!);
    expect(clicks).toHaveLength(1);
    expect(clicks[0]).toMatchObject({
      entity: 'cube',
      action: 'add',
      label: 'Position',
      row: { kind: 'path', path: ['transform', 't'] },
    });
    const keyed = host.querySelector<HTMLElement>(`[data-state="keyed"]`)!;
    expect(keyed).toBeTruthy();
    press(keyed);
    expect(clicks[1]?.action).toBe('remove');
    expect(clicks[1]?.row.kind).toBe('path');
  });

  it('M1c: a mesh value the entity does not store has a marker; the click sends the material value', () => {
    render();
    for (const [row, shown] of [
      ['mesh-roughness', 0.5],
      ['mesh-metallic', 0],
      ['mesh-emissive', [0, 0, 0]],
      ['mesh-emissiveIntensity', 1],
      ['mesh-color', [0.8, 0.8, 0.8]],
    ] as const) {
      // in the row's columns, before the Menu: beside them it would wrap to a second line
      expect(marker(row)!.nextElementSibling?.className).toContain('rr-override-menu');
      press(marker(row)!);
      expect(clicks.at(-1)).toMatchObject({ action: 'add', shown });
    }
  });

  it('a secondary button and a blocked marker send nothing', () => {
    render();
    press(marker('transform-position')!, 2);
    act(() => {
      p.env.isLinked = false;
      p.notify();
    });
    const blocked = marker('transform-position')!;
    expect(blocked.dataset.blocked).toBeTruthy();
    press(blocked);
    expect(clicks).toHaveLength(0);
  });

  it('not the primary entity: an empty slot of the same box, no marker', () => {
    render();
    const before = host.querySelectorAll('[data-row]').length;
    act(() => {
      p.page.primary = 'dir';
      p.notify();
    });
    expect(marker('transform-position')).toBeNull();
    const empty = host.querySelector<HTMLElement>(
      '[data-testid="inspector-key-transform-position-empty"]',
    );
    expect(empty?.style.width).toBe('var(--vj-key-marker-slot)');
    expect(host.querySelectorAll('[data-row]').length).toBe(before);
  });

  it('L2: a read-only / locked row keeps an empty slot of the same box (the layout does not shift)', () => {
    render();
    const live = marker('transform-position')!;
    expect(live).toBeTruthy();
    const rows = host.querySelectorAll('[data-slot="key-marker"]').length;
    act(() => root.unmount());
    root = createRoot(host);
    render(true);
    expect(host.querySelector('[data-slot="key-marker"]')).toBeNull();
    const empties = host.querySelectorAll<HTMLElement>('.rr-key-marker-empty');
    expect(empties.length).toBe(rows);
    expect(empties[0]!.style.width).toBe('var(--vj-key-marker-slot)');
    expect(
      host.querySelector('[data-testid="inspector-key-transform-position-empty"]'),
    ).toBeTruthy();
  });

  it('M1: a typed value commits (blur) before the key is sent', () => {
    Element.prototype.setPointerCapture ??= () => {};
    const at: unknown[] = [];
    onKey = () => at.push(position());
    render();
    const spin = host.querySelector<HTMLElement>(
      '[data-row="transform-position"] [role="spinbutton"]',
    );
    expect(spin).toBeTruthy();
    // a click without a drag opens the typing field
    act(() => {
      spin!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
      spin!.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
    });
    const input = host.querySelector<HTMLInputElement>('[data-row="transform-position"] input')!;
    expect(input).toBeTruthy();
    act(() => {
      input.focus();
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, '7');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const before = position();
    press(marker('transform-position')!);
    expect(at).toHaveLength(1);
    expect(at[0]).not.toEqual(before); // the typed value was in the scene when the key was sent
    expect(at[0]).toMatchObject([7, expect.anything(), expect.anything()]);
  });
});

describe('the Inspector notice overlay', () => {
  it('is out of flow (absolute), so sections do not move', async () => {
    const { getRecordNoticeStore } = await import('../timeline/record-notice');
    const s = getRecordNoticeStore();
    act(() => root.render(<InspectorKeyNotice />));
    expect(host.querySelector('[data-testid="inspector-key-notice"]')).toBeNull();
    act(() => {
      s.notice = {
        id: 1,
        text: 'Keyed Cube Position at f0 in main',
        file: 'main',
        origin: 'click',
      };
      for (const cb of [...s.listeners]) cb();
    });
    const el = host.querySelector<HTMLElement>('[data-testid="inspector-key-notice"]')!;
    expect(el.textContent).toBe('Keyed Cube Position at f0 in main');
    expect(el.className).toContain('absolute');
    act(() => {
      s.notice = null;
      for (const cb of [...s.listeners]) cb();
    });
  });
});
