/**
 * Output window placement (T412, decision 0011 #5/#6): the one per-platform module that decides
 * where the output window goes and applies it.
 *
 * - `decidePlacement` (pure): displays + settings + editor bounds + mode -> bounds and flags.
 *   Background mode (agent runs) ALWAYS resolves to the off-screen position, whatever the choice,
 *   so a "send output to display N" command can never order a window above the user's windows.
 *   Foreground: a chosen display is covered with `display.bounds` (frameless +
 *   `enableLargerThanScreen`, never `setFullScreen` / kiosk: S401). A choice that cannot be honoured
 *   (display unplugged, or it is the editor's own display) falls back to beside the editor.
 * - `createOutputPlacer`: applies a plan to the BrowserWindow (`setBounds`, `showInactive`, optional
 *   always-on-top + all workspaces) and re-places on display added / removed / metrics changed.
 * - `parsePlacementFile` / `serializePlacement`: the persisted choice (never display ids).
 */
import {
  DEFAULT_PLACEMENT,
  isPlacementSettings,
  type DisplayChoice,
  type PlacementSettings,
  type PlacementState,
  type PlacementTarget,
} from '../shared/output-placement';
import { besideBounds } from './app-windows';
import { offscreenPosition, type Rect } from './window-options';

export interface PlaceDisplay {
  bounds: Rect;
  workArea: Rect;
  primary: boolean;
  /** Built-in panel (Electron `Display.internal`). */
  internal: boolean;
  /** OS display name; shown to the human only, never logged or stored. */
  label: string;
}

export interface PlacementInput {
  displays: readonly PlaceDisplay[];
  settings: PlacementSettings;
  background: boolean;
  /** Editor window bounds, or null (not created yet). */
  editor: Rect | null;
  /** Output window size to use when it is not covering a display. */
  size: { width: number; height: number };
}

export interface PlacementPlan {
  target: PlacementTarget;
  displayIndex: number | null;
  fellBack: boolean;
  bounds: Rect;
  /** Covers a display: always-on-top 'screen-saver' level + visible on all workspaces. */
  alwaysOnTop: boolean;
}

const centerIn = (r: Rect, d: Rect) => {
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  return cx >= d.x && cx < d.x + d.width && cy >= d.y && cy < d.y + d.height;
};

/** Human-readable name for the picker: `2: Studio Display 2560x1440 (primary)`. */
export function displayChoices(displays: readonly PlaceDisplay[]): DisplayChoice[] {
  return displays.map((d, i) => ({
    index: i,
    label: d.label.trim() || (d.internal ? 'Built-in display' : 'Display'),
    width: Math.round(d.bounds.width),
    height: Math.round(d.bounds.height),
    primary: d.primary,
  }));
}

export function decidePlacement(i: PlacementInput): PlacementPlan {
  const { displays, settings, editor, size } = i;
  const bounds = displays.map((d) => d.bounds);
  if (i.background) {
    return {
      target: 'offscreen',
      displayIndex: null,
      fellBack: false,
      bounds: { ...offscreenPosition(bounds), ...size },
      alwaysOnTop: false,
    };
  }
  const beside = (fellBack: boolean): PlacementPlan => ({
    target: 'beside',
    displayIndex: null,
    fellBack,
    bounds: editor
      ? besideBounds(
          editor,
          size,
          displays.map((d) => d.workArea),
        )
      : { x: 0, y: 0, ...size },
    alwaysOnTop: false,
  });
  const c = settings.choice;
  if (c.kind === 'beside') return beside(false);
  // the editor's display is never covered (the operator would lose the UI)
  const free = (k: number) =>
    displays[k] !== undefined && !(editor && centerIn(editor, bounds[k]!));
  const k =
    c.kind === 'display'
      ? free(c.index)
        ? c.index
        : -1
      : // external: the first non-built-in display that is free, else any free display
        displays.findIndex((d, n) => !d.internal && free(n)) >= 0
        ? displays.findIndex((d, n) => !d.internal && free(n))
        : displays.findIndex((_, n) => free(n));
  if (k < 0) return beside(true);
  return {
    target: 'display',
    displayIndex: k,
    fellBack: false,
    bounds: { ...bounds[k]! },
    alwaysOnTop: settings.alwaysOnTop,
  };
}

export function placementState(i: PlacementInput, plan: PlacementPlan): PlacementState {
  return {
    displays: displayChoices(i.displays),
    settings: i.settings,
    target: plan.target,
    displayIndex: plan.displayIndex,
    fellBack: plan.fellBack,
    background: i.background,
  };
}

/** The persisted file: the settings only (no display ids). Anything unreadable = the default. */
export function parsePlacementFile(text: string): PlacementSettings {
  try {
    const v: unknown = JSON.parse(text);
    return isPlacementSettings(v) ? v : DEFAULT_PLACEMENT;
  } catch {
    return DEFAULT_PLACEMENT;
  }
}
export const serializePlacement = (s: PlacementSettings): string => JSON.stringify(s, null, 2);

/** The slice of Electron the placer drives (injectable for tests). */
export interface PlacerWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  setBounds(b: Rect): void;
  showInactive(): void;
  setAlwaysOnTop(flag: boolean, level?: 'screen-saver'): void;
  setVisibleOnAllWorkspaces(visible: boolean, o?: { visibleOnFullScreen?: boolean }): void;
}
export interface PlacerScreen {
  getAllDisplays(): Array<{
    bounds: Rect;
    workArea: Rect;
    internal?: boolean;
    label?: string;
    id: number;
  }>;
  getPrimaryDisplay(): { id: number };
  on(event: 'display-added' | 'display-removed' | 'display-metrics-changed', cb: () => void): void;
}

export interface OutputPlacer {
  /** Apply the current settings now; `show` = showInactive() when the window is hidden. */
  place(show?: boolean): PlacementState;
  state(): PlacementState;
  set(next: PlacementSettings): PlacementState;
}

export function createOutputPlacer(o: {
  getWindow: () => PlacerWindow | null;
  getEditorBounds: () => Rect | null;
  screen: PlacerScreen;
  background: boolean;
  size: { width: number; height: number };
  initial?: PlacementSettings;
  /** Called after every `set` (persistence; omitted in background mode). */
  onSettings?: (s: PlacementSettings) => void;
  onChange?: (s: PlacementState) => void;
  log?: (line: string) => void;
}): OutputPlacer {
  let settings = o.initial ?? DEFAULT_PLACEMENT;
  let last: PlacementState | null = null;
  const input = (): PlacementInput => {
    const primary = o.screen.getPrimaryDisplay().id;
    return {
      displays: o.screen.getAllDisplays().map((d) => ({
        bounds: d.bounds,
        workArea: d.workArea,
        primary: d.id === primary,
        internal: d.internal === true,
        label: d.label ?? '',
      })),
      settings,
      background: o.background,
      editor: o.getEditorBounds(),
      size: o.size,
    };
  };
  const place = (show = false): PlacementState => {
    const inp = input();
    const w = o.getWindow();
    const plan = decidePlacement(inp);
    if (w && !w.isDestroyed()) {
      const on = plan.alwaysOnTop;
      w.setAlwaysOnTop(on, on ? 'screen-saver' : undefined);
      w.setVisibleOnAllWorkspaces(on, { visibleOnFullScreen: on });
      w.setBounds(plan.bounds);
      // showInactive() orders the window front: only when it is hidden (first show)
      if (show && !w.isVisible()) w.showInactive();
    }
    const st = placementState(inp, plan);
    last = st;
    o.log?.(
      `[placement] target=${plan.target} display=${plan.displayIndex ?? '-'} fellBack=${plan.fellBack} onTop=${plan.alwaysOnTop} background=${o.background}`,
    );
    o.onChange?.(st);
    return st;
  };
  const replace = () => {
    place(false);
  };
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed'] as const)
    o.screen.on(ev, replace);
  return {
    place,
    state: () => last ?? place(false),
    set(next) {
      settings = next;
      o.onSettings?.(next);
      return place(false);
    },
  };
}
