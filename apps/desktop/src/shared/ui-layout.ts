/**
 * Editor UI layout state (U02, decision 0013 "bones" #1): the two named layouts ("Production",
 * "Show") and, per layout, the docking state the user left it in. Saved app-wide by main
 * (`<userData>/ui-layout.json`, main/ui-layout-file.ts), read back at start:
 *
 *   { "version": 1, "active": "show", "docks": { "production": <dock>, "show": <dock> } }
 *
 * `<dock>` is the docking library's own serialised form (dockview `toJSON()`), kept opaque here:
 * only its outer shape and size are checked. The renderer checks the panel ids against its panel
 * registry before it loads one (renderer/src/shell/dock-state.ts); a layout without a saved dock
 * starts from its default (renderer/src/shell/layouts.ts).
 *
 * Pure (no fs, no DOM): main validates with it before touching the disk, the renderer reads with
 * it. An unknown version or a corrupt file falls back to the default (and the caller logs it).
 */

export const UI_LAYOUT_VERSION = 1;
export const UI_LAYOUT_FILE = 'ui-layout.json';
/** Upper bound of the serialised state (a hand-edited / runaway file is not loaded). */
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
};

export type UiLayoutProblem = 'unknown-version' | 'corrupt' | 'too-large';

export type ParsedUiLayout = {
  state: UiLayoutState;
  /** Why (part of) the input was not used; null = read as is. */
  problem: UiLayoutProblem | null;
};

/** First start: the Show layout (closest to the pre-U02 window: stage + controls strip). */
export function defaultUiLayoutState(): UiLayoutState {
  return { version: UI_LAYOUT_VERSION, active: 'show', docks: {} };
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
  return { state, problem };
}

export function parseUiLayoutText(text: string): ParsedUiLayout {
  if (text.length > MAX_UI_LAYOUT_BYTES)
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

/** IPC save guard: throws unless `raw` is a whole, valid state of this version and size. */
export function assertUiLayout(raw: unknown): asserts raw is UiLayoutState {
  const r = parseUiLayout(raw);
  if (r.problem) throw new Error(`invalid ui layout (${r.problem})`);
  if (serializeUiLayout(r.state).length > MAX_UI_LAYOUT_BYTES)
    throw new Error('invalid ui layout (too-large)');
}
