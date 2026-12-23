// @vitest-environment jsdom
// PNL01: Window > Panels > Scene view / Game view (command `panel.show`, what main/menu.ts sends)
// ends with that tab in the Production layout, visible and active, whatever the saved layout state
// holds: a fresh profile, the tab closed in the saved Production dock, a Show dock stored as
// Production (code over the deck: Production looked like Show and its centre group held only the
// code), or a saved grid whose group with the tab is hidden. The real dock library (dockview) runs
// in jsdom; the app's own `useUiLayout` holds the state as in App.tsx.
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PANELS } from '../../../shared/panels';
import type { UiLayoutApi } from '../../../shared/preload-api';
import { defaultUiLayoutState, type DockJson, type UiLayoutState } from '../../../shared/ui-layout';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { DockShell } from './DockShell';
import { closedPanels, DEFAULT_LAYOUTS } from './layouts';
import { panelPresence } from './panel-presence';
import { createPanelRegistry, registerPanel } from './panels';
import { useUiLayout } from './useUiLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  // dockview observes its element's size; jsdom has no ResizeObserver
  const g = globalThis as { ResizeObserver?: unknown };
  g.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
});

const registry = createPanelRegistry();
for (const p of PANELS)
  registerPanel(registry, { id: p.id, title: p.title, component: () => null });

function Host({ api }: { api: UiLayoutApi }) {
  const ui = useUiLayout(api);
  if (!ui.state) return null;
  return createElement(
    'div',
    { 'data-ui-layout': ui.state.active },
    createElement(DockShell, {
      registry,
      layout: ui.state.active,
      docks: ui.state.docks,
      closed: ui.state.closed,
      onChange: ui.onDockChange,
      onLayout: ui.setLayout,
    }),
  );
}

type Mounted = { el: HTMLElement; root: Root; saved: UiLayoutState[] };
const mounted: Mounted[] = [];

/** Let dockview's buffered events, the saver's debounce and React settle. */
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });

async function mount(init: UiLayoutState): Promise<Mounted> {
  const saved: UiLayoutState[] = [];
  const api: UiLayoutApi = {
    load: () => Promise.resolve(init),
    save: (s) => {
      saved.push(s);
      return Promise.resolve();
    },
    onFlush: () => () => {},
  };
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  // StrictMode as in editor-main.tsx (`npm run dev` runs it)
  await act(async () => root.render(createElement(StrictMode, null, createElement(Host, { api }))));
  await settle();
  const m = { el, root, saved };
  mounted.push(m);
  return m;
}

async function unmount(m: Mounted): Promise<void> {
  await act(async () => m.root.unmount());
  m.el.remove();
  mounted.splice(mounted.indexOf(m), 1);
}

afterEach(async () => {
  for (const m of [...mounted]) await unmount(m);
});

const layout = (m: Mounted) =>
  m.el.querySelector('[data-ui-layout]')?.getAttribute('data-ui-layout');
const tabs = (m: Mounted) => [...m.el.querySelectorAll('.dv-tab')];
const tab = (m: Mounted, title: string) => tabs(m).find((t) => t.textContent === title);
const titles = (m: Mounted) => tabs(m).map((t) => t.textContent);

async function run(id: string, args?: unknown): Promise<void> {
  await act(async () => {
    execCommand(getWindowCommands(), id, args);
  });
  await settle();
}

/** Window > Panels > <id> (main/menu.ts -> preload onShowPanel -> `panel.show`). */
const menuShowPanel = (id: string) => run('panel.show', { id });

async function closeTab(m: Mounted, title: string): Promise<void> {
  const action = tab(m, title)?.querySelector('.dv-default-tab-action');
  if (!action) throw new Error(`no close action on ${title}`);
  await act(async () => {
    action.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}

/** The tab is in a visible grid view (dockview marks a hidden view's container without `visible`). */
function shownTab(m: Mounted, title: string): boolean {
  const t = tab(m, title);
  if (!t) return false;
  const view = t.closest('.dv-view');
  return t.classList.contains('dv-active-tab') && (!view || view.classList.contains('visible'));
}

/** The saved layout state after the app ran from `init` and did `body`, then quit. */
async function savedAfter(init: UiLayoutState, body: (m: Mounted) => Promise<void>) {
  const m = await mount(init);
  await body(m);
  await unmount(m);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 300)); // the saver's debounce (or the unmount flush)
  });
  const last = m.saved[m.saved.length - 1];
  if (!last) throw new Error('nothing saved');
  return last;
}

const SCENE = 'Scene view';
const GAME = 'Game view';

async function expectShownInProduction(m: Mounted, id: string, title: string): Promise<void> {
  await menuShowPanel(id);
  expect(layout(m)).toBe('production');
  expect(shownTab(m, title), `${title} in ${titles(m).join(',')}`).toBe(true);
}

describe('PNL01: Window > Panels > Scene view / Game view', () => {
  it('a fresh profile: from Show, each ends visible and active in Production', async () => {
    const m = await mount({ ...defaultUiLayoutState(), active: 'show' });
    expect(layout(m)).toBe('show');
    await expectShownInProduction(m, 'scene-view', SCENE);
    await run('layout.toggleShowProduction');
    expect(layout(m)).toBe('show');
    await expectShownInProduction(m, 'game-view', GAME);
  });

  it('closed in the saved Production dock: re-added next to the code, from Show and from Production', async () => {
    const state = await savedAfter(defaultUiLayoutState(), async (m) => {
      await closeTab(m, SCENE);
      await closeTab(m, GAME);
      await run('layout.toggleShowProduction');
    });
    expect(state.active).toBe('show');
    expect(state.closed?.production).toEqual(['scene-view', 'game-view']);
    const m = await mount(state);
    await expectShownInProduction(m, 'scene-view', SCENE);
    await expectShownInProduction(m, 'game-view', GAME);
    // next to the code (its default group)
    const group = (title: string) => tab(m, title)?.closest('.dv-groupview');
    expect(group(SCENE)).toBe(group('Code'));
    expect(group(GAME)).toBe(group('Code'));
  });

  it('a Show dock stored as Production (code over the deck): Production is its default again, the tab visible', async () => {
    const fresh = await savedAfter({ ...defaultUiLayoutState(), active: 'show' }, async () => {
      await run('layout.toggleShowProduction');
      await run('layout.toggleShowProduction');
    });
    const showDock = fresh.docks.show as DockJson;
    const ids = Object.keys(showDock.panels);
    expect(ids.sort()).toEqual(['code', 'show-deck']);
    // what a Production dock that is really the Show dock is saved as: every other panel "closed"
    const state: UiLayoutState = {
      ...fresh,
      active: 'show',
      docks: { ...fresh.docks, production: showDock },
      closed: { production: closedPanels(DEFAULT_LAYOUTS.production, ids), show: [] },
    };
    const m = await mount(state);
    await expectShownInProduction(m, 'scene-view', SCENE);
    expect(titles(m)).not.toContain('Deck');
    for (const t of ['Code', GAME, 'Project', 'Hierarchy', 'Console', 'Inspector'])
      expect(titles(m), t).toContain(t);
    // switching by hand (F5 twice) shows Production with its centre tabs too
    await run('layout.toggleShowProduction');
    await run('layout.toggleShowProduction');
    expect(layout(m)).toBe('production');
    expect(titles(m)).toEqual(expect.arrayContaining(['Code', SCENE, GAME]));
    expect(titles(m)).not.toContain('Deck');
  });

  it('a saved grid whose group with the tab is hidden: the group is shown', async () => {
    const fresh = await savedAfter(defaultUiLayoutState(), async () => {});
    const prod = structuredClone(fresh.docks.production) as DockJson;
    // the centre column: code alone, then a hidden group with the Scene / Game view tabs
    type Leaf = { type: string; data: unknown; size: number; visible?: boolean };
    const root = (prod.grid as { root: { data: { data: Leaf[] }[] } }).root;
    const centre = root.data[1]!.data;
    centre[0]!.data = { views: ['code'], activeView: 'code', id: '1' };
    centre.splice(1, 0, {
      type: 'leaf',
      data: { views: ['scene-view', 'game-view'], activeView: 'scene-view', id: '9' },
      size: 0,
      visible: false,
    });
    const m = await mount({
      ...fresh,
      active: 'show',
      docks: { ...fresh.docks, production: prod },
    });
    await expectShownInProduction(m, 'scene-view', SCENE);
    await expectShownInProduction(m, 'game-view', GAME);
  });
});

describe('TB7c: panel presence (the Timeline Preview rule reads it)', () => {
  it('behind Console: hidden; its tab: shown; closed tab and Show: closed', async () => {
    const m = await mount(defaultUiLayoutState());
    expect(panelPresence('timeline')).toBe('hidden');
    expect(panelPresence('console')).toBe('shown');
    await menuShowPanel('timeline');
    expect(panelPresence('timeline')).toBe('shown');
    expect(panelPresence('console')).toBe('hidden');
    await run('layout.toggleShowProduction');
    expect(layout(m)).toBe('show');
    expect(panelPresence('timeline')).toBe('closed');
    await run('layout.toggleShowProduction');
    expect(panelPresence('timeline')).not.toBe('closed');
    await menuShowPanel('timeline');
    await closeTab(m, 'Timeline');
    expect(panelPresence('timeline')).toBe('closed');
  });
});
