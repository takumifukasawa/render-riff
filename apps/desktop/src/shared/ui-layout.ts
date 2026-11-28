/**
 * Editor UI layout state (U02, decision 0013 "bones" #1): the two named layouts ("Production",
 * "Show") and, per layout, the docking state the user left it in. Saved app-wide by main
 * (`<userData>/ui-layout.json`, main/ui-layout-file.ts), read back at start:
 *
 *   { "version": 1, "active": "production", "docks": { "production": <dock>, "show": <dock> },
 *     "closed": { "production": ["console"] } }
 *
 * `<dock>` is the docking library's own serialised form (dockview `toJSON()`), kept opaque here:
 * only its outer shape and size are checked. The renderer checks the panel ids against its panel
 * registry before it loads one (`loadDock` in renderer/src/shell/DockShell.tsx, with
 * `savedPanelIds` / `savedDockUsable` in renderer/src/shell/layouts.ts); a layout without a saved
 * dock starts from its default (renderer/src/shell/layouts.ts).
 *
 * Pure (no fs, no DOM): main validates with it before touching the disk (and writes only the
 * normalised state `validUiLayout` returns), the renderer reads with it. An unknown version or a
 * corrupt file falls back to the default (and the caller logs it and keeps a backup of the file).
 */

export const UI_LAYOUT_VERSION = 1;
export const UI_LAYOUT_FILE = 'ui-layout.json';
/** Upper bound of the serialised state in UTF-8 bytes (a hand-edited / runaway file is not loaded). */
export const MAX_UI_LAYOUT_BYTES = 256 * 1024;

export const UI_LAYOUT_NAMES = ['production', 'show'] as const;
export type UiLayoutName = (typeof UI_LAYOUT_NAMES)[number];

export const UI_LAYOUT_TITLES: Record<UiLayoutName, string> = {
  production: 'Production',
  show: 'Show',
};

/** The docking library's serialised layout (opaque: `grid` + `panels` objects). */
export type DockJson = { grid: Record<string, unknown>; panels: Record<string, unknown> } & Record<
  string,
  unknown
>;

export type UiLayoutState = {
  version: typeof UI_LAYOUT_VERSION;
  active: UiLayoutName;
  docks: Partial<Record<UiLayoutName, DockJson>>;
  /**
   * U07: per layout, the panels of its default the user closed when its dock was saved (so a dock
   * without them is still loaded; a panel missing without being listed means the dock predates it).
   * Absent in files written before U07 (same version: it only adds a field).
   */
  closed?: Partial<Record<UiLayoutName, readonly string[]>>;
};

/** At most this many closed panel ids per layout. */
const MAX_CLOSED = 64;
const PANEL_ID_RE = /^[a-z][a-z0-9-]*$/;

export type UiLayoutProblem = 'unknown-version' | 'corrupt' | 'too-large';

export type ParsedUiLayout = {
  state: UiLayoutState;
  /** Why (part of) the input was not used; null = read as is. */
  problem: UiLayoutProblem | null;
};

/** First start: the Production layout (U07: its panels are real since U03-U05). */
export function defaultUiLayoutState(): UiLayoutState {
  return { version: UI_LAYOUT_VERSION, active: 'production', docks: {} };
}

export function isUiLayoutName(v: unknown): v is UiLayoutName {
  return typeof v === 'string' && (UI_LAYOUT_NAMES as readonly string[]).includes(v);
}

export function nextUiLayoutName(n: UiLayoutName): UiLayoutName {
  return n === 'show' ? 'production' : 'show';
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function isDockJson(v: unknown): v is DockJson {
  return isObject(v) && isObject(v['grid']) && isObject(v['panels']);
}

export function parseUiLayout(raw: unknown): ParsedUiLayout {
  const fallback = (problem: UiLayoutProblem): ParsedUiLayout => ({
    state: defaultUiLayoutState(),
    problem,
  });
  if (!isObject(raw)) return fallback('corrupt');
  if (raw['version'] !== UI_LAYOUT_VERSION) return fallback('unknown-version');
  if (!isUiLayoutName(raw['active'])) return fallback('corrupt');
  const state: UiLayoutState = { version: UI_LAYOUT_VERSION, active: raw['active'], docks: {} };
  let problem: UiLayoutProblem | null = null;
  const docks = raw['docks'];
  if (docks !== undefined && !isObject(docks)) problem = 'corrupt';
  if (isObject(docks)) {
    for (const [k, v] of Object.entries(docks)) {
      if (isUiLayoutName(k) && isDockJson(v)) state.docks[k] = v;
      else problem = 'corrupt';
    }
  }
  const closed = raw['closed'];
  if (closed !== undefined) {
    if (!isObject(closed)) problem = 'corrupt';
    else {
      state.closed = {};
      for (const [k, v] of Object.entries(closed)) {
        const ok =
          isUiLayoutName(k) &&
          Array.isArray(v) &&
          v.length <= MAX_CLOSED &&
          v.every((id) => typeof id === 'string' && PANEL_ID_RE.test(id));
        if (ok) state.closed[k] = [...(v as string[])];
        else problem = 'corrupt';
      }
    }
  }
  return { state, problem };
}

/** UTF-8 size of `text` (what the cap counts; a string's length counts UTF-16 units). */
export function uiLayoutBytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function parseUiLayoutText(text: string): ParsedUiLayout {
  if (uiLayoutBytes(text) > MAX_UI_LAYOUT_BYTES)
    return { state: defaultUiLayoutState(), problem: 'too-large' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { state: defaultUiLayoutState(), problem: 'corrupt' };
  }
  return parseUiLayout(raw);
}

export function serializeUiLayout(s: UiLayoutState): string {
  return JSON.stringify(s);
}

/**
 * IPC save guard: the normalised state (only the known keys, as `parseUiLayout` copies them) when
 * `raw` is a whole, valid state of this version and size; throws otherwise. Main writes the
 * returned state, never `raw` (an extra top-level key would bypass the size cap).
 */
export function validUiLayout(raw: unknown): UiLayoutState {
  const r = parseUiLayout(raw);
  if (r.problem) throw new Error(`invalid ui layout (${r.problem})`);
  if (uiLayoutBytes(serializeUiLayout(r.state)) > MAX_UI_LAYOUT_BYTES)
    throw new Error('invalid ui layout (too-large)');
  return r.state;
}
