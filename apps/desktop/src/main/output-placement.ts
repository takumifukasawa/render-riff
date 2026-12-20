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
 * - T423: windowed placement is draggable (the output window has a hidden title bar). `windowed`
 *   settings remember where the user left it; a manual toggle (`decideToggle`, pure) switches
 *   between borderless fullscreen on the display the window is on and the windowed bounds. The
 *   manual override is runtime-only and is cleared by choosing a placement in the picker.
 * - `parsePlacementFile` / `serializePlacement`: the persisted choice (never display ids).
 */
import {
  DEFAULT_PLACEMENT,
  isPlacementSettings,
  type DisplayChoice,
  type PlacementSettings,
  type PlacementState,
  type ManualMode,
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

/** T423 manual override: the mode and, for `fullscreen`, the display (index in the current list). */
export interface ManualState {
  mode: ManualMode;
  displayIndex: number | null;
}
export const AUTO: ManualState = { mode: 'auto', displayIndex: null };

export interface PlacementInput {
  displays: readonly PlaceDisplay[];
  settings: PlacementSettings;
  background: boolean;
  /** Editor window bounds, or null (not created yet). */
  editor: Rect | null;
  /** Output window size to use when it is not covering a display. */
  size: { width: number; height: number };
  /** T423 manual override (absent = auto). */
  manual?: ManualState;
}

export interface PlacementPlan {
  target: PlacementTarget;
  displayIndex: number | null;
  fellBack: boolean;
  bounds: Rect;
  /** Covers a display: always-on-top 'screen-saver' level + visible on all workspaces. */
  alwaysOnTop: boolean;
  /** T423: a manual fullscreen could not be honoured (its display is gone): the caller drops it. */
  manualDropped?: boolean;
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

/** Index of the display whose area holds the centre of `r`, or -1. */
export function displayIndexAt(r: Rect, displays: readonly PlaceDisplay[]): number {
  return displays.findIndex((d) => centerIn(r, d.bounds));
}

/** A persisted windowed rect may be at most this many times the largest display (corrupt file guard). */
export const MAX_WINDOWED_SCALE = 2;

/** The rect is not absurdly larger than the displays (a hand-edited / corrupt placement file). */
export function windowedSizeOk(r: Rect, displays: readonly PlaceDisplay[]): boolean {
  const maxW = Math.max(0, ...displays.map((d) => d.bounds.width));
  const maxH = Math.max(0, ...displays.map((d) => d.bounds.height));
  return r.width <= maxW * MAX_WINDOWED_SCALE && r.height <= maxH * MAX_WINDOWED_SCALE;
}

export function decidePlacement(i: PlacementInput): PlacementPlan {
  const { displays, settings, editor, size } = i;
  const manual = i.manual ?? AUTO;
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
  const besideEditor = (): Rect =>
    editor
      ? besideBounds(
          editor,
          size,
          displays.map((d) => d.workArea),
        )
      : { x: 0, y: 0, ...size };
  const beside = (fellBack: boolean, useSaved = false): PlacementPlan => {
    // where the user left the window (T423), if still on a display; a fallback never reuses it
    // (the editor must stay reachable), the plain "beside" choice and the manual windowed mode do
    const saved = settings.windowed;
    const keep =
      useSaved &&
      saved !== undefined &&
      displayIndexAt(saved, displays) >= 0 &&
      windowedSizeOk(saved, displays);
    return {
      target: 'beside',
      displayIndex: null,
      fellBack,
      bounds: keep ? { ...saved } : besideEditor(),
      alwaysOnTop: false,
    };
  };
  const cover = (k: number): PlacementPlan => ({
    target: 'display',
    displayIndex: k,
    fellBack: false,
    bounds: { ...bounds[k]! },
    alwaysOnTop: settings.alwaysOnTop,
  });
  if (manual.mode === 'windowed') return beside(false, true);
  if (manual.mode === 'fullscreen') {
    const k = manual.displayIndex ?? -1;
    // the user asked for this display explicitly (the output key brings the window back); if it
    // is gone, fall back like a chosen display does
    if (k >= 0 && displays[k] !== undefined) return cover(k);
    return { ...beside(true), manualDropped: true };
  }
  const c = settings.choice;
  if (c.kind === 'beside') return beside(false, true);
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
  return cover(k);
}

/**
 * T423: what the manual fullscreen toggle does (pure).
 * - fullscreen now -> windowed (last windowed bounds, else beside the editor).
 * - windowed now -> fullscreen on the display the window is on (its centre); `windowBounds` null or
 *   on no display -> no change (null). Background mode: there is no real window position, so the
 *   toggle flips a logical state over the primary display and the window itself stays off-screen.
 */
export function decideToggle(t: {
  fullscreenNow: boolean;
  windowBounds: Rect | null;
  displays: readonly PlaceDisplay[];
  background: boolean;
}): ManualState | null {
  if (t.fullscreenNow) return { mode: 'windowed', displayIndex: null };
  if (t.background) {
    const p = t.displays.findIndex((d) => d.primary);
    return { mode: 'fullscreen', displayIndex: p >= 0 ? p : t.displays.length > 0 ? 0 : null };
  }
  if (!t.windowBounds) return null;
  const k = displayIndexAt(t.windowBounds, t.displays);
  return k < 0 ? null : { mode: 'fullscreen', displayIndex: k };
}

/** Where the persisted windowed bounds should change to, or null (no change). */
export function nextWindowedBounds(
  plan: PlacementPlan,
  applied: Rect | null,
  now: Rect,
  saved: Rect | undefined,
): Rect | null {
  if (plan.target !== 'beside') return null;
  // the placer's own setBounds also raises 'moved': only a real user move counts
  if (applied && sameRect(applied, now)) return null;
  if (saved && sameRect(saved, now)) return null;
  return { ...now };
}

const sameRect = (a: Rect, b: Rect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export function placementState(
  i: PlacementInput,
  plan: PlacementPlan,
  visible = false,
): PlacementState {
  return {
    displays: displayChoices(i.displays),
    settings: i.settings,
    target: plan.target,
    displayIndex: plan.displayIndex,
    fellBack: plan.fellBack,
    background: i.background,
    manual: i.manual?.mode ?? 'auto',
    fullscreen: i.background ? i.manual?.mode === 'fullscreen' : plan.target === 'display',
    visible,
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
  getBounds(): Rect;
  setBounds(b: Rect): void;
  /** macOS, hidden title bar only (T423): the traffic lights, shown while windowed. */
  setWindowButtonVisibility?(visible: boolean): void;
  showInactive(): void;
  /** P404: hidden = not on any display (it keeps rendering: `backgroundThrottling: false`). */
  hide(): void;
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
  on(event: PlacerScreenEvent, cb: () => void): void;
  off(event: PlacerScreenEvent, cb: () => void): void;
}
export type PlacerScreenEvent = 'display-added' | 'display-removed' | 'display-metrics-changed';
const SCREEN_EVENTS: readonly PlacerScreenEvent[] = [
  'display-added',
  'display-removed',
  'display-metrics-changed',
];

export interface OutputPlacer {
  /** Apply the current settings now; `show` = showInactive() when the window is hidden. */
  place(show?: boolean): PlacementState;
  /** P404: Play Standalone / Window menu: place and show the window (inactive). */
  show(): PlacementState;
  /** P404: hide the window (the world keeps running and rendering). */
  hide(): PlacementState;
  state(): PlacementState;
  set(next: PlacementSettings): PlacementState;
  /** T423: manual borderless fullscreen toggle (see `decideToggle`). */
  toggleFullscreen(): PlacementState;
  /** T423: the user moved / resized the window; remember it when it is windowed. */
  noteBounds(b: Rect): void;
  /**
   * Stop listening to display events and act no more. The owner calls it when the output window is
   * recreated (macOS activate), so only the new placer places the new window.
   */
  dispose(): void;
}

export function createOutputPlacer(o: {
  getWindow: () => PlacerWindow | null;
  getEditorBounds: () => Rect | null;
  screen: PlacerScreen;
  background: boolean;
  size: { width: number; height: number };
  initial?: PlacementSettings;
  /** The window has a hidden title bar (foreground macOS): show the traffic lights while windowed. */
  trafficLights?: boolean;
  /** Called after every `set` (persistence; omitted in background mode). */
  onSettings?: (s: PlacementSettings) => void;
  onChange?: (s: PlacementState) => void;
  log?: (line: string) => void;
}): OutputPlacer {
  let settings = o.initial ?? DEFAULT_PLACEMENT;
  let manual: ManualState = AUTO;
  let last: PlacementState | null = null;
  let lastPlan: PlacementPlan | null = null;
  let applied: Rect | null = null;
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
      manual,
    };
  };
  let disposed = false;
  const visibleNow = (): boolean => {
    const w = o.getWindow();
    return !!w && !w.isDestroyed() && w.isVisible();
  };
  const place = (show = false): PlacementState => {
    if (disposed) return last ?? placementState(input(), decidePlacement(input()));
    const inp = input();
    const w = o.getWindow();
    const plan = decidePlacement(inp);
    if (plan.manualDropped) manual = { mode: 'windowed', displayIndex: null };
    lastPlan = plan;
    applied = plan.bounds;
    if (w && !w.isDestroyed()) {
      const on = plan.alwaysOnTop;
      w.setAlwaysOnTop(on, on ? 'screen-saver' : undefined);
      w.setVisibleOnAllWorkspaces(on, { visibleOnFullScreen: on });
      w.setBounds(plan.bounds);
      // a hidden-title-bar window may be clamped by the OS (e.g. below the menu bar): say so, retry once
      if (plan.target === 'display' && !sameRect(w.getBounds(), plan.bounds)) {
        w.setBounds(plan.bounds);
        if (!sameRect(w.getBounds(), plan.bounds))
          o.log?.(
            `[placement] bounds were adjusted by the OS: wanted ${JSON.stringify(plan.bounds)} got ${JSON.stringify(w.getBounds())}`,
          );
      }
      // traffic lights only while windowed (a covered display must show nothing but the image)
      if (o.trafficLights) w.setWindowButtonVisibility?.(plan.target === 'beside');
      // showInactive() orders the window front: only when it is hidden (first show)
      if (show && !w.isVisible()) w.showInactive();
    }
    const st = placementState({ ...inp, manual }, plan, visibleNow());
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
  for (const ev of SCREEN_EVENTS) o.screen.on(ev, replace);
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const ev of SCREEN_EVENTS) o.screen.off(ev, replace);
    },
    place,
    show: () => place(true),
    hide() {
      if (disposed) return last ?? place(false);
      const w = o.getWindow();
      if (w && !w.isDestroyed() && w.isVisible()) w.hide();
      o.log?.('[placement] output window hidden');
      const st = { ...(last ?? placementState(input(), decidePlacement(input()))), visible: false };
      last = st;
      o.onChange?.(st);
      return st;
    },
    state: () => (last ? { ...last, visible: visibleNow() } : place(false)),
    set(next) {
      if (disposed) return last ?? place(false);
      // the editor's copy never carries newer windowed bounds than main's own
      const choiceChanged = JSON.stringify(next.choice) !== JSON.stringify(settings.choice);
      settings = {
        choice: next.choice,
        alwaysOnTop: next.alwaysOnTop,
        ...(settings.windowed ? { windowed: settings.windowed } : {}),
      };
      // picking a placement ends the manual override (the on-top checkbox does not)
      if (choiceChanged) manual = AUTO;
      o.onSettings?.(settings);
      // P404: choosing where the output goes shows it there (the window starts hidden)
      return place(choiceChanged);
    },
    toggleFullscreen() {
      if (disposed) return last ?? place(false);
      const w = o.getWindow();
      const winBounds = w && !w.isDestroyed() ? w.getBounds() : null;
      const inp = input();
      const fullscreenNow = inp.background
        ? manual.mode === 'fullscreen'
        : (lastPlan ?? decidePlacement(inp)).target === 'display';
      const next = decideToggle({
        fullscreenNow,
        windowBounds: winBounds,
        displays: inp.displays,
        background: inp.background,
      });
      if (!next) return last ?? place(false);
      // leaving windowed: remember where it was so the toggle back restores it exactly
      if (!fullscreenNow && !inp.background && winBounds) {
        settings = { ...settings, windowed: { ...winBounds } };
        o.onSettings?.(settings);
      }
      manual = next;
      // P404: the fullscreen toggle shows a hidden output window
      return place(true);
    },
    noteBounds(b) {
      if (disposed || o.background || !lastPlan) return;
      const next = nextWindowedBounds(lastPlan, applied, b, settings.windowed);
      if (!next) return;
      settings = { ...settings, windowed: next };
      o.onSettings?.(settings);
    },
  };
}
