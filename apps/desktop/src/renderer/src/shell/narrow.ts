/**
 * The narrow editor window (U07, decision 0013: a single screen with the editor beside the output,
 * design width 760 px). Below `NARROW_BELOW` px the Production layout's side panels leave the dock:
 * the dock holds only the centre group (Code / Scene view / Game view) and the side panels are
 * reached from a labelled rail that opens one of them in a resizable drawer. Show is already a
 * stack (code over the deck) and is the same at every width. Plain data + functions.
 *
 * Why 1000 px: Production's side columns take 220 (Project) + 360 (Inspector) px; below 1000 px the
 * code would get under ~420 px, where the function tabs and the capture bar have to fold and the
 * editor shows only a few words per line. 760 px (half a 1512 / 1440 px laptop screen) is the
 * design width of the narrow window.
 */
import type { UiLayoutName } from '../../../shared/ui-layout';
import { DEFAULT_LAYOUTS, PANEL_IDS, tabsOf, type LayoutTree } from './layouts';

/** Narrow when the window is narrower than this (px). */
export const NARROW_BELOW = 1000;

export const isNarrowWidth = (width: number): boolean => width < NARROW_BELOW;

const P = PANEL_IDS;

/** The rail's panels in order (full words; every side panel of Production). */
export const RAIL_PANELS: readonly string[] = [
  P.project,
  P.hierarchy,
  P.source,
  P.remote,
  P.inspector,
  P.vfxStack,
  P.settings,
  P.midi,
  P.console,
  P.timeline,
  P.developer,
  P.frameDebugger,
  P.stage3,
];

/** Production at a narrow width: only the centre group (the one with the code). */
export const NARROW_PRODUCTION: LayoutTree = {
  kind: 'split',
  direction: 'row',
  children: [
    tabsOf(DEFAULT_LAYOUTS.production).find((t) => t.panels.includes(P.code)) ?? {
      kind: 'tabs',
      panels: [P.code],
    },
  ],
};

/** Whether `layout` at this width uses the rail (Production only). */
export const usesRail = (layout: UiLayoutName, narrow: boolean): boolean =>
  narrow && layout === 'production';

/** The tree the dock is built from: the narrow Production tree, else the layout's default. */
export function dockTree(layout: UiLayoutName, narrow: boolean): LayoutTree {
  return usesRail(layout, narrow) ? NARROW_PRODUCTION : DEFAULT_LAYOUTS[layout];
}

export const DRAWER_DEFAULT = 320;
export const DRAWER_MIN = 220;
/** The dock keeps at least this much width next to an open drawer (px). */
export const DOCK_MIN_BESIDE_DRAWER = 280;

/** The drawer width for a wanted `width` in a window `windowWidth` wide next to a `railWidth` rail. */
export function clampDrawerWidth(width: number, windowWidth: number, railWidth: number): number {
  const max = Math.max(DRAWER_MIN, windowWidth - railWidth - DOCK_MIN_BESIDE_DRAWER);
  return Math.round(Math.min(max, Math.max(DRAWER_MIN, width)));
}
