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

export const PANEL_IDS = {
  code: 'code',
  controls: 'controls',
  project: 'project',
  hierarchy: 'hierarchy',
  inspector: 'inspector',
  console: 'console',
  assets: 'assets',
  developer: 'developer',
  sceneView: 'scene-view',
  gameView: 'game-view',
} as const;

const P = PANEL_IDS;

export const DEFAULT_LAYOUTS: Record<UiLayoutName, LayoutTree> = {
  // left Project | Hierarchy; centre Code | Scene view | Game view over Console | Assets |
  // Developer; right Inspector (U03 fills it; until then Controls holds the operator controls).
  production: {
    kind: 'split',
    direction: 'row',
    children: [
      { kind: 'tabs', panels: [P.project, P.hierarchy], size: 220 },
      {
        kind: 'split',
        direction: 'column',
        children: [
          { kind: 'tabs', panels: [P.code, P.sceneView, P.gameView] },
          { kind: 'tabs', panels: [P.console, P.assets, P.developer], size: 180 },
        ],
      },
      { kind: 'tabs', panels: [P.controls, P.inspector], size: 360 },
    ],
  },
  // the stage (code over the image) with the controls in a bottom strip (U06 replaces the strip)
  show: {
    kind: 'split',
    direction: 'column',
    children: [
      { kind: 'tabs', panels: [P.code] },
      { kind: 'tabs', panels: [P.controls], size: 150 },
    ],
  },
};

/** Every `tabs` group of the tree, in order (depth first). */
export function tabsOf(tree: LayoutTree): TabsNode[] {
  return tree.children.flatMap((c) => (c.kind === 'tabs' ? [c] : [...c.children]));
}

/** Every panel id the tree places, in order. */
export function panelIdsOf(tree: LayoutTree): string[] {
  return tabsOf(tree).flatMap((t) => [...t.panels]);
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
