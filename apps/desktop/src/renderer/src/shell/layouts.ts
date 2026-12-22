/**
 * The two named layouts' defaults (U02, decision 0013), as plain data. A saved docking state of a
 * layout (shared/ui-layout.ts) replaces its default; this is what a first start, an unknown version
 * or a corrupt / unusable saved state falls back to.
 *
 * Shape: the root is a split of `tabs` groups or of one-level splits of `tabs` groups (enough for
 * the IDE-style layouts; shell/DockShell.tsx builds it with the docking library's add calls).
 * `size` is the group's initial px size along its parent split (width in a row, height in a
 * column); a group without `size` takes the rest.
 */
import { PANEL_IDS, PANEL_MODULES } from '../../../shared/panels';
import type { UiLayoutName } from '../../../shared/ui-layout';

export type TabsNode = {
  kind: 'tabs';
  panels: readonly string[];
  /** Active tab (default: the first). */
  active?: string;
  size?: number;
};

export type SplitNode<C> = {
  kind: 'split';
  direction: 'row' | 'column';
  children: readonly C[];
  size?: number;
};

export type LayoutTree = SplitNode<TabsNode | SplitNode<TabsNode>>;

export { PANEL_IDS } from '../../../shared/panels';

const P = PANEL_IDS;

export const DEFAULT_LAYOUTS: Record<UiLayoutName, LayoutTree> = {
  // left Project | Hierarchy | Source (U08: the input and its clip playback sit with the project
  // and the scene tree, the things that make the picture, not with the bottom readouts); centre
  // Code | Scene view | Game view over Console | Timeline (TB7a: 280 px, decision 0029 D3) |
  // Developer | Frame Debugger | Stage 3 (U10); right Inspector.
  production: {
    kind: 'split',
    direction: 'row',
    children: [
      // F5-7: the Remote panel beside the iPhone panel (a plugin panel: added back to saved docks)
      { kind: 'tabs', panels: [P.project, P.hierarchy, P.source, P.remote], size: 220 },
      {
        kind: 'split',
        direction: 'column',
        children: [
          { kind: 'tabs', panels: [P.code, P.sceneView, P.gameView] },
          {
            kind: 'tabs',
            panels: [P.console, P.timeline, P.developer, P.frameDebugger, P.stage3],
            size: 280,
          },
        ],
      },
      {
        kind: 'tabs',
        panels: [P.inspector, P.vfxStack, P.settings, P.midi],
        active: P.inspector,
        size: 360,
      },
    ],
  },
  // the stage (code over the image) over the performance deck (U06: editor looks, MIDI faders,
  // output state; the inspector is in Production); no Developer panel in Show (decision 0013: no
  // developer readouts)
  show: {
    kind: 'split',
    direction: 'column',
    children: [
      { kind: 'tabs', panels: [P.code] },
      // U09: 250 px, so the deck (~208 px + the tab bar) does not scroll at 1440x900
      { kind: 'tabs', panels: [P.showDeck], size: 250 },
    ],
  },
};

/**
 * V01: panels whose tab has no close action (decision 0013: the code with its error strip and the
 * Show deck are always there, so a show never starts from a broken arrangement). A saved `closed`
 * naming one of them is ignored.
 */
const UNCLOSABLE: readonly string[] = [P.code, P.showDeck];

export const isClosablePanel = (id: string): boolean => !UNCLOSABLE.includes(id);

/** Every `tabs` group of the tree, in order (depth first). */
export function tabsOf(tree: LayoutTree): TabsNode[] {
  return tree.children.flatMap((c) => (c.kind === 'tabs' ? [c] : [...c.children]));
}

/** Every panel id the tree places, in order. */
export function panelIdsOf(tree: LayoutTree): string[] {
  return tabsOf(tree).flatMap((t) => [...t.panels]);
}

/**
 * Whether a saved docking state of a layout (its panel ids, `savedPanelIds`) may be loaded: it names
 * only registered panels and holds every panel the layout's default places, except the ones the
 * user closed (`closed`, U07: recorded when the dock was saved). A panel missing without being
 * closed means the state predates that panel (e.g. a Show layout saved before the show deck, U06):
 * it starts from the default instead.
 *
 * PNL01: nor may it hold an always-there panel (not closable, V01) the layout's default does not
 * place: the Deck in Production. Such a dock is the other layout's (a Show dock stored as
 * Production: code over the deck, every Production panel listed closed); loaded, Production looked
 * like Show and its centre group held only the code. It starts from the default instead.
 */
export function savedDockUsable(
  ids: readonly string[] | null,
  tree: LayoutTree,
  isRegistered: (id: string) => boolean,
  closed: readonly string[] = [],
): boolean {
  if (!ids || ids.length === 0 || !ids.every(isRegistered)) return false;
  const placed = panelIdsOf(tree);
  if (ids.some((id) => !isClosablePanel(id) && !placed.includes(id))) return false;
  return placed.every(
    (id) =>
      ids.includes(id) ||
      MIGRATED_PANELS.includes(id) ||
      PLUGIN_PANELS.includes(id) ||
      (closed.includes(id) && isClosablePanel(id)),
  );
}

/**
 * S4: panels added after layouts were first saved. A saved dock lacking one (and not closing it:
 * `closed`) is still loaded; `panelsToMigrate` names what to add to it (beside the panels of its
 * default group, `reAddPosition`) so a layout saved before the panel keeps the user's arrangement.
 * Settings (S2), MIDI and VFX (G3-4a) sit with the Inspector.
 */
export const MIGRATED_PANELS: readonly string[] = [P.settings, P.midi, P.vfxStack];

/**
 * Decision 0042: the plugin panels (`PANEL_MODULES`). A dock saved while a plugin was off lacks its
 * panel; it is still loaded and the panel added back (like a migrated one) once the plugin is on.
 */
export const PLUGIN_PANELS: readonly string[] = Object.keys(PANEL_MODULES);

/**
 * The migrated and plugin panels `tree` places that a saved dock holding `ids` lacks and the user
 * did not close.
 */
export function panelsToMigrate(
  tree: LayoutTree,
  ids: readonly string[],
  closed: readonly string[] = [],
): string[] {
  const placed = panelIdsOf(tree);
  return [...new Set([...MIGRATED_PANELS, ...PLUGIN_PANELS])].filter(
    (id) => placed.includes(id) && !ids.includes(id) && !closed.includes(id),
  );
}

/**
 * Decision 0042: `tree` without the panels in `hidden` (a plugin that is off); a group left empty
 * is dropped, and a split left with one group becomes that group.
 */
export function withoutPanels(tree: LayoutTree, hidden: readonly string[]): LayoutTree {
  if (hidden.length === 0) return tree;
  const tabs = (t: TabsNode): TabsNode | null => {
    const panels = t.panels.filter((p) => !hidden.includes(p));
    if (panels.length === 0) return null;
    const out: TabsNode = { kind: 'tabs', panels };
    if (t.size !== undefined) out.size = t.size;
    if (t.active !== undefined && panels.includes(t.active)) out.active = t.active;
    return out;
  };
  const children: (TabsNode | SplitNode<TabsNode>)[] = [];
  for (const c of tree.children) {
    if (c.kind === 'tabs') {
      const t = tabs(c);
      if (t) children.push(t);
      continue;
    }
    const kids = c.children.map(tabs).filter((t): t is TabsNode => t !== null);
    if (kids.length === 1) {
      // the group's own size ran along the inner split: the outer one applies now
      const only: TabsNode = { kind: 'tabs', panels: kids[0]!.panels };
      if (kids[0]!.active !== undefined) only.active = kids[0]!.active;
      if (c.size !== undefined) only.size = c.size;
      children.push(only);
    } else if (kids.length > 1) children.push({ ...c, children: kids });
  }
  return { ...tree, children };
}

/** The panels of `tree` a dock holding `ids` lacks (closed by the user; saved with the dock). */
export function closedPanels(tree: LayoutTree, ids: readonly string[]): string[] {
  return panelIdsOf(tree).filter((id) => !ids.includes(id) && isClosablePanel(id));
}

/**
 * U08: panels Window > Panels opens in the layout that is up, even one whose default does not place
 * them: Source in Show (a performer changes the clip without leaving the Show layout). Added there
 * beside the last group (`reAddPosition`: right of the deck), closable, saved with that dock.
 */
export const EVERY_LAYOUT_PANELS: readonly string[] = [P.source];

/**
 * D401: panels no default places that open as a tab of the centre group (the one with the code):
 * the Frame Debugger's "Open large" view, next to Code / Scene view; F3 (Q-F33 (a)): the Render
 * Graph (a wide table). A saved dock without them stays usable (no default places them, so
 * `savedDockUsable` does not ask for them and `MIGRATED_PANELS` has nothing to add).
 */
export const CENTRE_PANELS: readonly string[] = [P.frameDebuggerView, P.renderGraph];

/** Width (px) of an every-layout panel added beside a layout that does not place it. */
export const BESIDE_WIDTH = 320;

/**
 * The layout a panel is shown in when the Window > Panels menu asks for it: the current layout if
 * its default places the panel (or it opens in every layout, U08), else the other layout that does
 * (U07: the deck is Show's, the inspector / developer readouts are Production's; decision 0013).
 */
export function layoutForPanel(current: UiLayoutName, id: string): UiLayoutName {
  if (panelIdsOf(DEFAULT_LAYOUTS[current]).includes(id) || EVERY_LAYOUT_PANELS.includes(id))
    return current;
  const other = (Object.keys(DEFAULT_LAYOUTS) as UiLayoutName[]).find((n) =>
    panelIdsOf(DEFAULT_LAYOUTS[n]).includes(id),
  );
  return other ?? current;
}

/** Where a closed panel is added back (dockview add-panel position + initial size). */
export type ReAddPosition =
  | { referencePanel: string; direction: 'within' }
  | {
      referencePanel?: string;
      direction: 'left' | 'right' | 'above' | 'below';
      initialWidth?: number;
      initialHeight?: number;
    };

/**
 * U07: where to put panel `id` back into a dock that holds `present`: as a tab of its default group
 * when any panel of that group is there; else as a new group on its default side (left / right of
 * the whole dock for a top-level group, above / below its sibling inside a nested split), with the
 * default size. A panel the tree does not place goes to the right: U08, of the tree's last group
 * when that is there (Show: beside the deck), else of the whole dock.
 */
export function reAddPosition(
  tree: LayoutTree,
  id: string,
  present: readonly string[],
): ReAddPosition {
  const groupHas = (t: TabsNode) => t.panels.find((p) => p !== id && present.includes(p));
  const kids = tree.children;
  const centre = kids.findIndex((c) => c.size === undefined);
  const side = (i: number): 'left' | 'right' | 'above' | 'below' =>
    tree.direction === 'row' ? (i < centre ? 'left' : 'right') : i < centre ? 'above' : 'below';
  const size = (d: 'row' | 'column', s: number | undefined) =>
    s === undefined ? {} : d === 'row' ? { initialWidth: s } : { initialHeight: s };
  for (const [i, child] of kids.entries()) {
    const leaves = child.kind === 'tabs' ? [child] : child.children;
    for (const [j, leaf] of leaves.entries()) {
      if (!leaf.panels.includes(id)) continue;
      const ref = groupHas(leaf);
      if (ref) return { referencePanel: ref, direction: 'within' };
      if (child.kind === 'split') {
        // a sibling leaf of the nested split that is present: above / below (left / right) of it
        for (const [k, other] of leaves.entries()) {
          const r = k === j ? undefined : groupHas(other);
          if (!r) continue;
          const d =
            child.direction === 'column' ? (j < k ? 'above' : 'below') : j < k ? 'left' : 'right';
          return { referencePanel: r, direction: d, ...size(child.direction, leaf.size) };
        }
      }
      return { direction: side(i), ...size(tree.direction, child.size) };
    }
  }
  if (CENTRE_PANELS.includes(id)) {
    const centre = tabsOf(tree).find((t) => t.panels.includes(P.code));
    const ref = centre ? groupHas(centre) : undefined;
    if (ref) return { referencePanel: ref, direction: 'within' };
  }
  const last = kids[kids.length - 1];
  const lastLeaves = last ? (last.kind === 'tabs' ? [last] : last.children) : [];
  const ref = lastLeaves.map(groupHas).find((r) => r !== undefined);
  return ref
    ? { referencePanel: ref, direction: 'right', initialWidth: BESIDE_WIDTH }
    : { direction: 'right' };
}

/**
 * The panel ids of a saved docking state (dockview `toJSON()`: `panels` keyed by id, each with
 * `contentComponent`). Null when the shape is not that.
 */
export function savedPanelIds(dock: { panels: Record<string, unknown> }): string[] | null {
  const ids: string[] = [];
  for (const [id, p] of Object.entries(dock.panels)) {
    if (typeof p !== 'object' || p === null) return null;
    const c = (p as { contentComponent?: unknown }).contentComponent;
    if (c !== id) return null; // the shell uses the panel id as the component name
    ids.push(id);
  }
  return ids;
}
