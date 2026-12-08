// @vitest-environment jsdom
// SA07: "Keep after Stop" on inspector rows: only in Play, also on a read-only (script-driven) row,
// pressed while marked, and it goes through the command `scene.keepAfterStop`.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Entity } from '@render-riff/scene';
import { registerCommands } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { appSceneRegistry } from '../scene/app-registry';
import { setKeepAfterStop } from '../scene/scene-keep';
import { beginPlayEditorScene, createEditorScene, type EditorScene } from '../scene/scene-store';
import { entitySectionSpecs } from './entity-sections';
import { EntityRow, getComponentSections, type EntityRowCtx } from './EntityRows';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let store: EditorScene;
let ran: unknown[];
let off: () => void;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  store = createEditorScene('main', { version: 5, entities: [mesh] } as never);
  ran = [];
  off = registerCommands(getWindowCommands(), [
    {
      id: 'scene.keepAfterStop',
      title: 'Keep value after Stop',
      run: (args) => {
        ran.push(args);
        const a = args as { id: string; path: (string | number)[]; keep?: boolean };
        setKeepAfterStop(store, { id: a.id, path: a.path }, a.keep);
        render();
      },
    },
  ]);
});
afterEach(() => {
  off();
  act(() => root.unmount());
  host.remove();
});

const mesh: Entity = testEntity({
  id: 'm',
  name: 'Cube',
  parent: null,
  transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'mesh',
  sub: 'cube',
  data: { color: [1, 1, 1] },
  components: [],
});

function render(opts: { keep?: boolean; readOnlyT?: boolean } = {}) {
  last = { ...last, ...opts };
  const ctx: EntityRowCtx = {
    entity: mesh,
    store,
    readOnly: false,
    ...(last.readOnlyT ? { scriptFields: ['transform.t'] } : {}),
    ...(last.keep ? { keep: store.keeps } : {}),
  };
  const sections = entitySectionSpecs(mesh, getComponentSections(), appSceneRegistry).filter(
    (s) => s.id === 'entity-transform' || s.id === 'entity-a-mesh',
  );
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
let last: { keep?: boolean; readOnlyT?: boolean } = {};

const btn = (row: string) =>
  host.querySelector<HTMLButtonElement>(`[data-testid="inspector-keep-${row}"]`);

describe('Keep button of inspector rows (SA07)', () => {
  it('Edit: no Keep buttons', () => {
    last = {};
    render();
    expect(host.querySelectorAll('[data-testid^="inspector-keep-"]')).toHaveLength(0);
  });

  it('Play: Keep on value rows, pressed while marked, through the command', () => {
    last = {};
    beginPlayEditorScene(store);
    render({ keep: true });
    expect(btn('transform-position')?.getAttribute('aria-pressed')).toBe('false');
    expect(btn('mesh-color')).toBeTruthy();
    expect(btn('entity-name')).toBeNull();
    act(() => btn('transform-position')!.click());
    expect(ran).toEqual([{ id: 'm', path: ['transform', 't'], keep: true }]);
    expect(btn('transform-position')?.getAttribute('aria-pressed')).toBe('true');
    expect(btn('transform-scale')?.getAttribute('aria-pressed')).toBe('false');
    act(() => btn('transform-position')!.click()); // flips off
    expect(ran[1]).toEqual({ id: 'm', path: ['transform', 't'], keep: false });
    expect(btn('transform-position')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('a script-driven (read-only) row can be kept', () => {
    last = {};
    beginPlayEditorScene(store);
    render({ keep: true, readOnlyT: true });
    const b = btn('transform-position')!;
    expect(b.disabled).toBe(false);
    act(() => b.click());
    expect(store.keeps).toEqual([{ id: 'm', path: ['transform', 't'] }]);
  });
});
