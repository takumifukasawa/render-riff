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
 * of the layout's default and the library accepts it; otherwise (none saved, unknown panel, library error) the layout's default, logged.
 */
import 'dockview-react/dist/styles/dockview.css';
import './dock.css';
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
import {
  DEFAULT_LAYOUTS,
  savedDockUsable,
  savedPanelIds,
  tabsOf,
  type LayoutTree,
  type TabsNode,
} from './layouts';
import { findPanel, listPanels, type PanelRegistry } from './panels';

const THEME: DockviewTheme = {
  name: 'render-riff',
  className: 'dockview-theme-dark rr-dock',
  colorScheme: 'dark',
};

/** Puts the panel's kept-alive host element into the dock panel while that is mounted. */
function PanelSlot({ host }: { host: HTMLElement }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.appendChild(host);
    return () => {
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
  }
  return el;
}

/** No panel menu yet to bring a closed panel back: tabs have no close button. */
function Tab(props: IDockviewPanelHeaderProps) {
  return <DockviewDefaultTab {...props} hideClose />;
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
): 'saved' | 'default' {
  if (saved) {
    const ids = savedPanelIds(saved);
    if (savedDockUsable(ids, DEFAULT_LAYOUTS[name], (id) => findPanel(reg, id) !== undefined)) {
      try {
        api.fromJSON(saved as unknown as SerializedDockview);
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
  const tree = DEFAULT_LAYOUTS[name];
  buildLayoutTree(api, tree, reg);
  // the first build can run before the dock has been measured: size again on the next frame
  requestAnimationFrame(() => applyTreeSizes(api, tree));
  return 'default';
}

export type DockShellProps = {
  registry: PanelRegistry;
  layout: UiLayoutName;
  /** Saved docking states (read when a layout is loaded). */
  docks: Partial<Record<UiLayoutName, DockJson>>;
  /** The user changed the dock of `layout` (drag, resize, tab switch). */
  onChange: (layout: UiLayoutName, dock: DockJson) => void;
};

export function DockShell({ registry, layout, docks, onChange }: DockShellProps) {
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

  const latest = useRef({ layout, docks, onChange, registry });
  useEffect(() => {
    latest.current = { layout, docks, onChange, registry };
  });
  const apiRef = useRef<DockviewApi | null>(null);
  const shown = useRef<UiLayoutName | null>(null);
  const loading = useRef(false);

  const show = (api: DockviewApi, name: UiLayoutName) => {
    loading.current = true;
    try {
      loadDock(api, name, latest.current.docks[name], latest.current.registry);
    } finally {
      loading.current = false;
    }
    shown.current = name;
  };

  const onReady = (e: DockviewReadyEvent) => {
    apiRef.current = e.api;
    const save = () => {
      const name = shown.current;
      if (loading.current || !name) return;
      latest.current.onChange(name, e.api.toJSON() as unknown as DockJson);
    };
    e.api.onDidLayoutChange(save);
    // a tab click inside a group changes no layout, but the active tab is part of the saved state
    e.api.onDidActivePanelChange(save);
    show(e.api, latest.current.layout);
  };

  useEffect(() => {
    const api = apiRef.current;
    if (api && shown.current !== layout) show(api, layout);
  }, [layout]);

  return (
    <>
      <DockviewReact
        className="h-full w-full"
        theme={THEME}
        components={components}
        defaultTabComponent={Tab}
        onReady={onReady}
        disableFloatingGroups
        getTabContextMenuItems={() => []}
      />
      {panels.map((p) => createPortal(<p.component />, panelHost(hosts, p.id), p.id))}
    </>
  );
}
