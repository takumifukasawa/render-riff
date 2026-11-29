/**
 * Output window placement (T412, decision 0011 #5): which display the output window covers.
 * Display ids are never stored or shown: a choice is "external if present", "beside the editor"
 * or the N-th display of the current `screen.getAllDisplays()` order, resolved at runtime.
 */
export type PlacementChoice =
  { kind: 'beside' } | { kind: 'external' } | { kind: 'display'; index: number };

/** A window rectangle in screen coordinates (no display ids). */
export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacementSettings {
  choice: PlacementChoice;
  /** `setAlwaysOnTop(true, 'screen-saver')` + visible on all workspaces while covering a display. */
  alwaysOnTop: boolean;
  /**
   * Last windowed bounds (T423: where the user dragged / sized the output window; restored when
   * leaving manual fullscreen and at the next start). Owned by main: a `set` from the editor never
   * changes it. Absent = beside the editor.
   */
  windowed?: WindowRect;
}

export const DEFAULT_PLACEMENT: PlacementSettings = {
  choice: { kind: 'beside' },
  alwaysOnTop: false,
};

/** One display as the editor's picker shows it (human-readable label, size; no ids). */
export interface DisplayChoice {
  index: number;
  label: string;
  width: number;
  height: number;
  primary: boolean;
}

export type PlacementTarget = 'offscreen' | 'display' | 'beside';

/**
 * T423 manual override of the chosen placement (runtime only, never persisted): `auto` = follow
 * the choice; `windowed` = leave the display for a draggable window; `fullscreen` = cover the
 * display the window was on when toggled.
 */
export type ManualMode = 'auto' | 'windowed' | 'fullscreen';

/** Main -> editor: the current picture (list, settings, where the output window really is). */
export interface PlacementState {
  displays: DisplayChoice[];
  settings: PlacementSettings;
  target: PlacementTarget;
  /** Index of the display the output covers (target 'display'), else null. */
  displayIndex: number | null;
  /** The choice could not be honoured (display gone / only the editor's display): beside instead. */
  fellBack: boolean;
  /** Background mode: the window stays off-screen whatever the choice. */
  background: boolean;
  /** T423: the manual override in effect. */
  manual: ManualMode;
  /**
   * T423: the output is (logically) borderless-fullscreen: it covers a display, or, in background
   * mode, the manual fullscreen toggle is on (the window itself stays off-screen). Drives the
   * panel button; the output page shows its drag strip when this is false and target is 'beside'.
   */
  fullscreen: boolean;
  /**
   * P404: the output window is shown (Play Standalone, the Window menu, a placement choice). At
   * start it is hidden (it renders anyway) unless "start in Play Standalone" is set. Background
   * mode: shown = shown off-screen.
   */
  visible: boolean;
}

export function isWindowRect(v: unknown): v is WindowRect {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  const n = (k: string) => typeof r[k] === 'number' && Number.isFinite(r[k] as number);
  return (
    n('x') &&
    n('y') &&
    n('width') &&
    n('height') &&
    (r['width'] as number) > 0 &&
    (r['height'] as number) > 0
  );
}

export function isPlacementSettings(v: unknown): v is PlacementSettings {
  if (typeof v !== 'object' || v === null) return false;
  const { choice, alwaysOnTop, windowed } = v as Record<string, unknown>;
  if (typeof alwaysOnTop !== 'boolean' || typeof choice !== 'object' || choice === null)
    return false;
  if (windowed !== undefined && !isWindowRect(windowed)) return false;
  const c = choice as Record<string, unknown>;
  if (c['kind'] === 'beside' || c['kind'] === 'external') return true;
  return (
    c['kind'] === 'display' &&
    typeof c['index'] === 'number' &&
    Number.isInteger(c['index']) &&
    c['index'] >= 0 &&
    c['index'] < 64
  );
}

export function assertPlacementSettings(v: unknown): asserts v is PlacementSettings {
  if (!isPlacementSettings(v)) throw new Error('invalid output placement settings');
}
