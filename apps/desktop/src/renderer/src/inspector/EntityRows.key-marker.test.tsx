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
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  p = markerPage({ components: 1, tracks: 1, keys: 3 });
  clicks = [];
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(readOnly = false) {
  const entity = p.entity();
  const ctx: EntityRowCtx = {
    entity,
    store: createEditorScene('main', p.scene),
    readOnly,
  };
  const sections = entitySectionSpecs(entity, getComponentSections(), appSceneRegistry);
  act(() =>
    root.render(
      <KeyMarkerWiringProvider wiring={{ store: p.store, key: (c) => void clicks.push(c) }}>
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

  it('the pointerdown action is the one sent (add on untracked, remove on keyed)', () => {
    render();
    down(marker('transform-position')!);
    expect(clicks).toHaveLength(1);
    expect(clicks[0]).toMatchObject({
      entity: 'cube',
      action: 'add',
      label: 'Position',
      row: { kind: 'path', path: ['transform', 't'] },
    });
    const keyed = host.querySelector<HTMLElement>(`[data-state="keyed"]`)!;
    expect(keyed).toBeTruthy();
    down(keyed);
    expect(clicks[1]?.action).toBe('remove');
    expect(clicks[1]?.row.kind).toBe('path');
  });

  it('a secondary button and a blocked marker send nothing', () => {
    render();
    down(marker('transform-position')!, 2);
    act(() => {
      p.env.isLinked = false;
      p.notify();
    });
    const blocked = marker('transform-position')!;
    expect(blocked.dataset.blocked).toBeTruthy();
    down(blocked);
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

  it('a read-only entity has no slot', () => {
    render(true);
    expect(host.querySelector('[data-slot="key-marker"]')).toBeNull();
    expect(host.querySelector('.rr-key-marker-empty')).toBeNull();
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
