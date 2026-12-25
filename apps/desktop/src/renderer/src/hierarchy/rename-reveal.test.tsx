// @vitest-environment jsdom
// SC1: `scene.rename` (F2) from the Scene view on an entity whose row is hidden: the Hierarchy is
// brought forward, the row's collapsed ancestors open and the name field is there with the focus.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entity } from '@render-riff/scene';
import { execCommand, registerCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { cubeEntity } from '../scene/scene-tree';
import { createEditorScene } from '../scene/scene-store';
import { getAppSelection, setSelection } from '../selection/selection';
import {
  entityItems,
  getHierarchyState,
  sceneEditScopeProps,
  setRenaming,
} from './hierarchy-state';
import { HierarchyPanel } from './HierarchyPanel';
import { startSceneEditCommands } from './scene-edit-commands';
import { collapsedIds, getTreeStore, setTreeRowCollapsed } from './tree-state';

const e = (id: string, parent: string | null = null): Entity => cubeEntity(id, id, parent);
const store = createEditorScene('main', {
  version: 8,
  entities: [e('a'), e('b', 'a'), e('c', 'b'), e('c1', 'c'), e('other'), e('o1', 'other')],
});
vi.mock('../scene/scene-boot', async (orig) => ({
  ...(await orig<typeof import('../scene/scene-boot')>()),
  getEditorScene: () => ({ store }),
}));
vi.mock('../host/engine-client', () => ({
  getEngineClient: () => ({
    send: () => true,
    request: () => Promise.resolve({}),
    on: () => () => {},
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let el: HTMLElement;
let offs: (() => void)[] = [];
const shown: { args: unknown; renaming: string | null }[] = [];

beforeEach(async () => {
  shown.length = 0;
  offs = [
    startSceneEditCommands(getWindowCommands()),
    registerCommand(getWindowCommands(), {
      id: 'panel.show',
      title: 'Show panel',
      run: (args) => void shown.push({ args, renaming: getHierarchyState().renaming }),
    }),
  ];
  el = document.createElement('div');
  // the Scene view has the focus
  const view = document.createElement('div');
  view.tabIndex = 0;
  for (const [k, v] of Object.entries(sceneEditScopeProps('scene-view'))) view.setAttribute(k, v);
  document.body.append(el, view);
  root = createRoot(el);
  await act(async () => root.render(<HierarchyPanel />));
  view.focus();
});

afterEach(async () => {
  await act(async () => root.unmount());
  for (const off of offs) off();
  setRenaming(getHierarchyState(), null);
  document.body.replaceChildren();
});

describe('rename from the Scene view (SC1)', () => {
  it('opens the collapsed ancestors only, shows the panel first, and the field has the focus', async () => {
    await act(async () => {
      for (const id of ['a', 'b', 'c', 'other'])
        setTreeRowCollapsed(getTreeStore(), 'main', id, true);
      setSelection(getAppSelection(), entityItems(['c']));
    });
    expect(el.querySelector('[data-testid="hierarchy-name-c"]')).toBeNull();
    await act(async () => {
      expect(execCommand(getWindowCommands(), 'scene.rename')).toBe(true);
    });
    const field = el.querySelector<HTMLInputElement>('[data-testid="hierarchy-rename"]');
    expect(field?.value ?? field?.querySelector('input')?.value).toBe('c');
    expect(document.activeElement?.closest('[data-testid="hierarchy-rename"]')).toBe(field);
    // the entity's own children and other branches stay collapsed
    expect(collapsedIds(getTreeStore().state, 'main')).toEqual(['c', 'other']);
    // before the field opens: activating the panel later could take the focus and close it
    expect(shown).toEqual([{ args: { id: 'hierarchy' }, renaming: null }]);
  });
});
