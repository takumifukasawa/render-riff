/**
 * The editor window's docking shell (U02, decision 0013): dockview (decision 0013 addendum) holding
 * the registered panels (shell/panels.ts) in one of the named layouts (shell/layouts.ts).
 *
 * Panels are kept alive: each panel's React tree is rendered ONCE into its own host element
 * (a portal), and the dock only moves that element into whichever dock panel shows it. So switching
 * layouts (which rebuilds the dock) never remounts the code editor or the controls: CodeMirror
 * keeps its document, undo history and selection, controls keep their local state.
 *
 * Loading a layout: its saved docking state when it only names registered panels, holds every panel
 * of the layout's default (or the user closed it, U07) and the library accepts it; otherwise (none
 * saved, unknown panel, library error) the layout's default, logged.
 *
 * U07: tabs can be closed (the panel's tree stays alive in its host, so nothing is lost) and command
 * `panel.show` (Window > Panels menu) brings a panel back. Below the narrow breakpoint
 * (shell/narrow.ts) Production's side panels leave the dock for a labelled rail + resizable drawer,
 * with one console line under the dock; the narrow dock is not saved (the wide one is kept).
 *
 * V01: the Code and Deck tabs have no close action (layouts.ts `isClosablePanel`); each host keeps
 * its focus and scroll offsets across a reparent (shell/view-keeper.ts). The narrow window and
 * closed panels: the narrow dock is derived (Production's centre group, every one of its default
 * panels) and never saved, so a tab closed there comes back on the next rebuild, and nothing done
 * at a narrow width (closing a centre tab, opening a rail panel from Window > Panels) changes the
 * saved wide dock: a panel closed in the wide dock is still closed after widening.
 *
 * PB05: spring-loaded tabs (shell/spring-tabs.ts): a Project panel drag hovering a tab header
 * ~500 ms activates it; the active tab is saved like after a click (onDidActivePanelChange).
 */
import 'dockview-react/dist/styles/dockview.css';
import './dock.css';
import { Button } from '../kit';
import {
  DockviewDefaultTab,
  DockviewReact,
  type AddPanelPositionOptions,
  type DockviewApi,
  type DockviewReadyEvent,
  type DockviewTheme,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
  type SerializedDockview,
} from 'dockview-react';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FunctionComponent,
} from 'react';
import { createPortal } from 'react-dom';
import type { DockJson, UiLayoutName } from '../../../shared/ui-layout';
import { enumArgSchema } from '../commands/args-schema';
import { execCommand } from '../commands/registry';
import { getWindowCommands, useCommand } from '../commands/window-commands';
import { ConsoleLine } from '../console/ConsoleLine';
import { isProjectDrag } from '../project/project-dnd';
import {
  closedPanels,
  DEFAULT_LAYOUTS,
  isClosablePanel,
  layoutForPanel,
  panelsToMigrate,
  reAddPosition,
  savedDockUsable,
  savedPanelIds,
  tabsOf,
  withoutPanels,
  type LayoutTree,
  type TabsNode,
} from './layouts';
import {
  clampDrawerWidth,
  DRAWER_DEFAULT,
  dockTree,
  isNarrowWidth,
  RAIL_PANELS,
  usesRail,
} from './narrow';
import { findPanel, listPanels, type PanelRegistry } from './panels';
import { dockPanelPresence, setPanelPresences } from './panel-presence';
import { installDockDragPreview } from './dock-drag-preview';
import { attachSpringTabs } from './spring-tabs';
import { createViewKeeper, restoreViewKeeper, type ViewKeeper } from './view-keeper';

/**
 * RF04: one function for every render. DockviewReact compares its option props by identity after
 * each render and calls `updateOptions` for a changed one, which lays the whole dock out again
 * (`_syncFloatingOverlayHost` -> getBoundingClientRect = a forced layout of the editor): an inline
 * `() => []` cost ~8 ms of editor main thread on EVERY re-render, i.e. on every gizmo drag step.
 */
const NO_TAB_MENU_ITEMS = (): [] => [];

const THEME: DockviewTheme = {
  name: 'render-riff',
  className: 'dockview-theme-dark rr-dock',
  colorScheme: 'dark',
};

/** Each kept-alive host's focus / scroll keeper (V01), created with the host. */
const keepers = new WeakMap<HTMLElement, ViewKeeper>();

/**
 * Puts the panel's kept-alive host element into the dock panel while that is mounted, and gives it
 * back its focus and scroll offsets (V01).
 */
function PanelSlot({ host }: { host: HTMLElement }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.appendChild(host);
    // now, and once the rebuild that moved it has finished (other dock panels mount after this one)
    const keeper = keepers.get(host);
    let frame = 0;
    if (keeper) {
      restoreViewKeeper(keeper);
      frame = requestAnimationFrame(() => restoreViewKeeper(keeper));
    }
    return () => {
      cancelAnimationFrame(frame);
      if (host.parentNode === el) el.removeChild(host);
    };
  }, [host]);
  return <div ref={ref} className="h-full w-full" />;
}

/** The kept-alive host element of panel `id` (created on first use). */
function panelHost(hosts: Map<string, HTMLDivElement>, id: string): HTMLDivElement {
  let el = hosts.get(id);
  if (!el) {
    el = document.createElement('div');
    el.className = 'h-full w-full overflow-auto';
    el.dataset['panel'] = id;
    hosts.set(id, el);
    keepers.set(el, createViewKeeper(el));
  }
  return el;
}

/**
 * U07: tabs can be closed; Window > Panels (command `panel.show`) brings a panel back. V01: not the
 * Code and Deck tabs (no close button, no middle-click close).
 */
function Tab(props: IDockviewPanelHeaderProps) {
  return <DockviewDefaultTab {...props} hideClose={!isClosablePanel(props.api.id)} />;
}

type Dir = 'left' | 'right' | 'above' | 'below';
const after = (d: 'row' | 'column'): Dir => (d === 'row' ? 'right' : 'below');
const before = (d: 'row' | 'column'): Dir => (d === 'row' ? 'left' : 'above');
const sizeOpt = (d: 'row' | 'column', size: number | undefined) =>
  size === undefined ? {} : d === 'row' ? { initialWidth: size } : { initialHeight: size };

/**
 * Builds `tree` into the (cleared) dock. The first child without a size is added first and the
 * others around it at the outer edges, so every sized group gets its initial size on add.
 */
export function buildLayoutTree(api: DockviewApi, tree: LayoutTree, reg: PanelRegistry): void {
  api.clear();
  const title = (id: string) => findPanel(reg, id)?.title ?? id;
  type First = {
    position?: AddPanelPositionOptions;
    initialWidth?: number;
    initialHeight?: number;
  };
  const addTabs = (t: TabsNode, first: First) => {
    const [head, ...rest] = t.panels;
    if (!head) return;
    api.addPanel({ id: head, component: head, title: title(head), ...first });
    for (const id of rest)
      api.addPanel({
        id,
        component: id,
        title: title(id),
        position: { referencePanel: head, direction: 'within' },
        inactive: true,
      });
  };
  const kids = tree.children;
  const start = Math.max(
    0,
    kids.findIndex((c) => c.size === undefined),
  );
  const order = [start, ...kids.keys()].filter((i, k, a) => a.indexOf(i) === k);
  for (const i of order) {
    const child = kids[i]!;
    const position =
      i === start
        ? undefined
        : { direction: i > start ? after(tree.direction) : before(tree.direction) };
    const leaves = child.kind === 'tabs' ? [child] : child.children;
    const leafHead = leaves[0];
    if (!leafHead) continue;
    addTabs(leafHead, {
      ...(position ? { position } : {}),
      ...sizeOpt(tree.direction, child.size),
    });
    if (child.kind === 'split') {
      for (let j = 1; j < leaves.length; j++) {
        const leaf = leaves[j]!;
        addTabs(leaf, {
          position: {
            referencePanel: leaves[j - 1]!.panels[0]!,
            direction: after(child.direction),
          },
          ...sizeOpt(child.direction, leaf.size),
        });
      }
    }
  }
  for (const t of tabsOf(tree)) api.getPanel(t.active ?? t.panels[0] ?? '')?.api.setActive();
  applyTreeSizes(api, tree);
}

/**
 * Sets the sized groups of `tree` to their px size (the add-time initial size is not honoured for
 * every position, e.g. a group added at the left edge). Also re-run once the dock has its real size.
 */
export function applyTreeSizes(api: DockviewApi, tree: LayoutTree): void {
  const set = (panelId: string | undefined, d: 'row' | 'column', size: number | undefined) => {
    if (size === undefined || !panelId) return;
    api.getPanel(panelId)?.group.api.setSize(d === 'row' ? { width: size } : { height: size });
  };
  for (const child of tree.children) {
    const leaves = child.kind === 'tabs' ? [child] : child.children;
    set(leaves[0]?.panels[0], tree.direction, child.size);
    if (child.kind === 'split')
      for (const leaf of child.children) set(leaf.panels[0], child.direction, leaf.size);
  }
}

/** Loads `saved` if it is usable, else the default of `name`. Returns what was loaded. */
export function loadDock(
  api: DockviewApi,
  name: UiLayoutName,
  saved: DockJson | undefined,
  reg: PanelRegistry,
  log: (msg: string) => void = (m) => console.warn(m),
  closed: readonly string[] = [],
  /** Decision 0042: panels of plugins that are off (taken out of a saved dock, not placed). */
  hidden: readonly string[] = [],
): 'saved' | 'default' {
  const tree = withoutPanels(DEFAULT_LAYOUTS[name], hidden);
  if (saved) {
    const ids = savedPanelIds(saved);
    const known = (id: string) => findPanel(reg, id) !== undefined;
    if (savedDockUsable(ids, tree, known, closed)) {
      try {
        api.fromJSON(saved as unknown as SerializedDockview);
        for (const id of hidden) {
          const p = api.getPanel(id);
          if (p) api.removePanel(p);
        }
        migrateDock(api, tree, ids ?? [], closed, reg);
        return 'saved';
      } catch (e) {
        log(
          `[ui-layout] saved ${name} layout could not be loaded, using the default: ${String(e)}`,
        );
      }
    } else {
      log(`[ui-layout] saved ${name} layout names unknown panels or lacks one, using the default`);
    }
  }
  buildTree(api, tree, reg);
  return 'default';
}

/**
 * S4: adds the panels a dock saved before they existed lacks (layouts.ts `panelsToMigrate`), each as
 * a tab of its default group, then keeps the tab that was active there active.
 */
function migrateDock(
  api: DockviewApi,
  tree: LayoutTree,
  ids: readonly string[],
  closed: readonly string[],
  reg: PanelRegistry,
): void {
  for (const id of panelsToMigrate(tree, ids, closed)) {
    const group = tabsOf(tree).find((t) => t.panels.includes(id));
    const keep = group?.panels.map((p) => api.getPanel(p)).find((p) => p?.api.isActive);
    revealInDock(api, tree, id, reg);
    keep?.api.setActive();
  }
}

/** Builds `tree` and sizes it again on the next frame (the dock may not be measured yet). */
function buildTree(api: DockviewApi, tree: LayoutTree, reg: PanelRegistry): void {
  buildLayoutTree(api, tree, reg);
  requestAnimationFrame(() => applyTreeSizes(api, tree));
}

/**
 * U07: shows panel `id` in the dock: activates its tab, or adds it back where `tree` places it
 * (layouts.ts `reAddPosition`) when it was closed. PNL01: a tab in a group a saved grid keeps
 * hidden, or behind another maximized group, is shown too (the menu never leaves it unreachable).
 */
export function revealInDock(
  api: DockviewApi,
  tree: LayoutTree,
  id: string,
  reg: PanelRegistry,
): void {
  const open = api.getPanel(id);
  if (open) {
    const group = open.group.api;
    if (api.hasMaximizedGroup() && !group.isMaximized()) api.exitMaximizedGroup();
    if (!group.isVisible) group.setVisible(true);
    open.api.setActive();
    return;
  }
  const present = api.panels.map((p) => p.id);
  const title = findPanel(reg, id)?.title ?? id;
  if (present.length === 0) {
    api.addPanel({ id, component: id, title });
    return;
  }
  const pos = reAddPosition(tree, id, present);
  if (pos.direction === 'within') {
    api.addPanel({ id, component: id, title, position: pos });
    return;
  }
  const { initialWidth, initialHeight, referencePanel, direction } = pos;
  api.addPanel({
    id,
    component: id,
    title,
    position: referencePanel ? { referencePanel, direction } : { direction },
    ...(initialWidth === undefined ? {} : { initialWidth }),
    ...(initialHeight === undefined ? {} : { initialHeight }),
  });
}

/** The window's inner width, kept up to date. */
function useWindowWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    on();
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}

const DRAWER_ID = 'rr-panel-drawer';

/** The narrow window's labelled rail (U07): one full-word button per side panel. */
function Rail({
  reg,
  hidden,
  open,
  onPick,
  onWidth,
}: {
  reg: PanelRegistry;
  hidden: readonly string[];
  open: string | null;
  onPick: (id: string) => void;
  /** The rail's width (px), told once it is laid out: its longest label decides it. */
  onWidth: (w: number) => void;
}) {
  return (
    <nav
      ref={(el) => {
        if (el) onWidth(el.offsetWidth);
      }}
      aria-label="Panels"
      data-testid="panel-rail"
      className="rr-rail bg-vj-panel border-vj-panel-border flex shrink-0 flex-col gap-1 overflow-y-auto border-r p-1"
    >
      {RAIL_PANELS.filter((id) => !hidden.includes(id)).map((id) => {
        const on = open === id;
        return (
          <Button
            key={id}
            variant={on ? 'primary' : 'default'}
            data-testid={`rail-${id}`}
            aria-expanded={on}
            aria-controls={on ? DRAWER_ID : undefined}
            tip={on ? `Close the ${findPanel(reg, id)?.title} drawer` : undefined}
            className="rr-rail-btn"
            onClick={() => onPick(id)}
          >
            {findPanel(reg, id)?.title ?? id}
          </Button>
        );
      })}
    </nav>
  );
}

/** The drawer (U07): the chosen side panel's kept-alive host, a Close button, a resize handle. */
function Drawer({
  title,
  host,
  width,
  onWidth,
  onClose,
}: {
  title: string;
  host: HTMLElement;
  width: number;
  onWidth: (w: number) => void;
  onClose: () => void;
}) {
  const drag = useRef<{ x: number; w: number } | null>(null);
  return (
    <>
      <section
        id={DRAWER_ID}
        aria-label={`${title} drawer`}
        data-testid="panel-drawer"
        className="bg-vj-panel flex min-w-0 shrink-0 flex-col"
        style={{ width }}
      >
        <div className="rr-drawer-head">
          <span className="min-w-0 flex-1 truncate font-semibold">{title}</span>
          <Button data-testid="panel-drawer-close" onClick={onClose}>
            Close
          </Button>
        </div>
        <div className="min-h-0 flex-1">
          <PanelSlot host={host} />
        </div>
      </section>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize the ${title} drawer`}
        aria-valuenow={width}
        tabIndex={0}
        data-testid="panel-drawer-resize"
        className="rr-sash"
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, w: width };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (drag.current) onWidth(drag.current.w + e.clientX - drag.current.x);
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            onWidth(width + (e.key === 'ArrowRight' ? 16 : -16));
          }
        }}
      />
    </>
  );
}

export type DockShellProps = {
  registry: PanelRegistry;
  layout: UiLayoutName;
  /** Saved docking states (read when a layout is loaded). */
  docks: Partial<Record<UiLayoutName, DockJson>>;
  /** Per layout, the default panels the user closed (saved with its dock, U07). */
  closed?: Partial<Record<UiLayoutName, readonly string[]>>;
  /**
   * The user changed the dock of `layout` (drag, resize, tab switch, close); `closed` = the panels
   * of the layout's default it no longer holds.
   */
  onChange: (layout: UiLayoutName, dock: DockJson, closed: string[]) => void;
  /** U07: command `panel.show` needs the other layout (e.g. the deck asked for in Production). */
  onLayout?: (layout: UiLayoutName) => void;
  /**
   * Decision 0042: the panels of plugins that are off: not in the dock, the rail or `panel.show`.
   * A change rebuilds the dock (a saved dock keeps the user's arrangement of the rest).
   */
  hidden?: readonly string[];
};

type Shown = { layout: UiLayoutName; rail: boolean };

const NO_HIDDEN: readonly string[] = [];

export function DockShell({
  registry,
  layout,
  docks,
  closed,
  onChange,
  onLayout,
  hidden = NO_HIDDEN,
}: DockShellProps) {
  const panels = listPanels(registry);
  // one kept-alive host element per panel id (created once, never replaced)
  const [hosts] = useState(() => new Map<string, HTMLDivElement>());
  const components = useMemo(() => {
    const out: Record<string, FunctionComponent<IDockviewPanelProps>> = {};
    for (const p of listPanels(registry)) {
      const el = panelHost(hosts, p.id);
      out[p.id] = () => <PanelSlot host={el} />;
    }
    return out;
  }, [registry, hosts]);

  const width = useWindowWidth();
  const narrow = isNarrowWidth(width);
  const rail = usesRail(layout, narrow);
  const [drawerPick, setDrawer] = useState<string | null>(null);
  // decision 0042: the drawer of a panel that went away is closed
  const drawer = drawerPick && !hidden.includes(drawerPick) ? drawerPick : null;
  const [railWidth, setRailWidth] = useState(0);
  const [drawerWidth, setDrawerWidth] = useState(DRAWER_DEFAULT);
  const shownDrawerWidth = clampDrawerWidth(drawerWidth, width, railWidth);

  const latest = useRef({ layout, rail, docks, closed, onChange, onLayout, registry, hidden });
  useEffect(() => {
    latest.current = { layout, rail, docks, closed, onChange, onLayout, registry, hidden };
  });
  /** The tree the dock shows now: the layout's (or the narrow one) without the hidden panels. */
  const shownTree = (name: UiLayoutName, withRail: boolean) =>
    withoutPanels(dockTree(name, withRail), latest.current.hidden);
  const apiRef = useRef<DockviewApi | null>(null);
  const shown = useRef<Shown | null>(null);
  /** The hidden panels the dock was last built with (decision 0042: a change rebuilds it). */
  const shownHidden = useRef('');
  const loading = useRef(false);
  /**
   * The root element: `data-dock-shown` names the dock tree actually built (set by `show`, which
   * runs in an effect after the commit that flips `data-dock-narrow`). Until both agree, the menu
   * and `reveal` still see the previous width (`latest` is synced in the same effect pass).
   */
  const rootRef = useRef<HTMLDivElement>(null);
  /** A panel `panel.show` asked for while switching to the layout that holds it. */
  const pending = useRef<string | null>(null);
  const drawerRef = useRef(drawer);

  /** TB7c: which panels are shown / hidden / closed (shell/panel-presence.ts); not mid-rebuild. */
  const publishPresence = () => {
    const api = apiRef.current;
    if (!api || loading.current) return;
    const l = latest.current;
    setPanelPresences(
      dockPanelPresence(
        listPanels(l.registry).map((p) => p.id),
        api.panels,
        { on: l.rail, panels: RAIL_PANELS, drawer: drawerRef.current },
      ),
    );
  };

  const show = (api: DockviewApi, name: UiLayoutName, withRail: boolean) => {
    shownHidden.current = latest.current.hidden.join(',');
    loading.current = true;
    try {
      const l = latest.current;
      if (withRail) buildTree(api, shownTree(name, true), l.registry);
      else
        loadDock(api, name, l.docks[name], l.registry, undefined, l.closed?.[name] ?? [], l.hidden);
    } finally {
      loading.current = false;
    }
    shown.current = { layout: name, rail: withRail };
    rootRef.current?.setAttribute('data-dock-shown', `${name}:${withRail ? 'rail' : 'off'}`);
    publishPresence();
  };

  /** Shows `id` where the current view has it: the drawer (rail panels when narrow) or the dock. */
  const reveal = (id: string) => {
    const l = latest.current;
    if (l.hidden.includes(id)) return;
    if (l.rail && RAIL_PANELS.includes(id)) {
      setDrawer(id);
      return;
    }
    const api = apiRef.current;
    if (api) revealInDock(api, shownTree(l.layout, l.rail), id, l.registry);
  };

  useCommand(
    'panel.show',
    'Show panel',
    (args) => {
      const id = (args as { id?: unknown } | undefined)?.id;
      if (typeof id !== 'string' || !findPanel(latest.current.registry, id)) return;
      // decision 0042: a plugin that is off has no panel to show
      if (latest.current.hidden.includes(id)) return;
      const target = layoutForPanel(latest.current.layout, id);
      // P404: Play brings the Game view tab forward only where it is (never switches the layout:
      // pressing Play in Show must not leave Show)
      if (target !== latest.current.layout && (args as { keepLayout?: unknown }).keepLayout) return;
      if (target !== latest.current.layout && latest.current.onLayout) {
        pending.current = id;
        latest.current.onLayout(target);
        return;
      }
      reveal(id);
    },
    undefined,
    // K401: `panel.show <id>` in the command palette
    {
      args: {
        schema: {
          type: 'object',
          required: ['id'],
          properties: {
            id: enumArgSchema(listPanels(registry).map((p) => p.id)),
            keepLayout: { type: 'boolean' },
          },
          additionalProperties: false,
        },
      },
    },
  );

  // Window > Panels > <panel> (main/menu.ts) runs the same command
  useEffect(
    () =>
      window.api?.menu?.onShowPanel((id) => execCommand(getWindowCommands(), 'panel.show', { id })),
    [],
  );

  const onReady = (e: DockviewReadyEvent) => {
    apiRef.current = e.api;
    const save = () => {
      const s = shown.current;
      // the narrow Production dock is derived (centre group only): the wide one stays saved
      if (loading.current || !s || s.rail) return;
      const dock = e.api.toJSON() as unknown as DockJson;
      const ids = e.api.panels.map((p) => p.id);
      const l = latest.current;
      // decision 0042: a hidden plugin panel the user had closed stays closed for when it is back
      const keep = (l.closed?.[s.layout] ?? []).filter((id) => l.hidden.includes(id));
      const tree = withoutPanels(DEFAULT_LAYOUTS[s.layout], l.hidden);
      l.onChange(s.layout, dock, [...closedPanels(tree, ids), ...keep]);
    };
    e.api.onDidLayoutChange(save);
    // a tab click inside a group changes no layout, but the active tab is part of the saved state
    e.api.onDidActivePanelChange(save);
    // TB7c: panel presence (a tab switch in an unfocused group only changes a panel's visibility)
    e.api.onDidLayoutChange(publishPresence);
    e.api.onDidActivePanelChange(publishPresence);
    e.api.onDidRemovePanel(publishPresence);
    e.api.onDidAddPanel((p) => {
      p.api.onDidVisibilityChange(publishPresence);
      publishPresence();
    });
    show(e.api, latest.current.layout, latest.current.rail);
  };

  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    const s = shown.current;
    if (!s || s.layout !== layout || s.rail !== rail || shownHidden.current !== hidden.join(','))
      show(api, layout, rail);
    const id = pending.current;
    if (id && layoutForPanel(layout, id) === layout) {
      pending.current = null;
      reveal(id);
    }
  }, [layout, rail, hidden]);

  // TB7c: the drawer (narrow rail) opening / closing changes presence too
  useEffect(() => {
    drawerRef.current = drawer;
    publishPresence();
  }, [drawer, rail, layout]);

  // UI07: a tab / group drag shows the kit drag chip, not dockview's own ghost
  useEffect(() => installDockDragPreview(), []);

  // PB05 (0016 Q127): a Project panel drag hovering a tab header ~500 ms activates that tab
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    return attachSpringTabs(root, {
      accepts: isProjectDrag,
      activate: (id) => apiRef.current?.getPanel(id)?.api.setActive(),
    });
  }, []);

  const drawerPanel = rail && drawer ? findPanel(registry, drawer) : undefined;
  return (
    <div
      ref={rootRef}
      className="flex h-full w-full flex-col"
      data-dock-narrow={rail ? 'rail' : 'off'}
    >
      <div className="flex min-h-0 flex-1">
        {rail && (
          <Rail
            reg={registry}
            hidden={hidden}
            open={drawer}
            onPick={(id) => setDrawer(drawer === id ? null : id)}
            onWidth={setRailWidth}
          />
        )}
        {drawerPanel && (
          <Drawer
            title={drawerPanel.title}
            host={panelHost(hosts, drawerPanel.id)}
            width={shownDrawerWidth}
            onWidth={(w) => setDrawerWidth(clampDrawerWidth(w, width, railWidth))}
            onClose={() => setDrawer(null)}
          />
        )}
        <div className="h-full min-w-0 flex-1">
          <DockviewReact
            className="h-full w-full"
            theme={THEME}
            components={components}
            defaultTabComponent={Tab}
            onReady={onReady}
            disableFloatingGroups
            getTabContextMenuItems={NO_TAB_MENU_ITEMS}
          />
        </div>
      </div>
      {rail && <ConsoleLine onOpen={() => setDrawer('console')} />}
      {panels.map((p) => createPortal(<p.component />, panelHost(hosts, p.id), p.id))}
    </div>
  );
}
