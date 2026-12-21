/**
 * EDITOR window (TB5, decision 0029 §7): what the timeline commands (`timeline.undo|redo|addKey|
 * deleteSelection|stepFrame|goToStart|goToEnd|frameAll|playPause|addTrack|addTrackToRow`,
 * commands.ts) need from the Timeline panel.
 *
 * - Focus: the panel's focusable root carries `timelinePanelProps()`. The timeline keys are
 *   enabled only while the focus is inside it (and not in a text field / the code editor, which
 *   keep their own keys), and `scene.undo|redo|delete|...` are disabled there (`timelineFocused`).
 * - The panel hook: the commands that depend on the panel's state (its selection, the track under
 *   edit, the zoom) call back into it. The panel (TB7b / c) registers a `TimelinePanelHandle` while
 *   mounted (`registerTimelinePanel`); until then they answer "no Timeline panel". RB2: it
 *   registers in every state; a read-only or empty panel answers with its own reason
 *   (`panelUnavailable`).
 */
import type { TimelineDirectorParam } from '../../../shared/api/methods-timeline';
import { createApiError } from '../../../shared/api/protocol';
import { focusScope } from '../hierarchy/hierarchy-state';
import type { ClipRef, KeyRef } from './gesture-refs';
import type { MarkerNameChoice } from './marker-edit';

/** The attribute that marks the Timeline panel's root (`timelinePanelProps`). */
export const TIMELINE_PANEL_ATTR = 'data-timeline-panel';

/** Props for the panel's focusable root: `<div tabIndex={0} {...timelinePanelProps()}>`. */
export function timelinePanelProps(): Record<typeof TIMELINE_PANEL_ATTR, string> {
  return { [TIMELINE_PANEL_ATTR]: '' };
}

/** Is `el` inside the Timeline panel? */
export const inTimelinePanel = (el: Element | null): boolean =>
  el?.closest(`[${TIMELINE_PANEL_ATTR}]`) != null;

/**
 * The timeline keys act: the focus is in the Timeline panel and not in a text field (the detail
 * row's number fields keep Backspace / Space / Cmd+Z) or the code editor.
 */
export function timelineFocused(el: Element | null = activeElement()): boolean {
  if (!el || !inTimelinePanel(el)) return false;
  const s = focusScope(el);
  return s !== 'text' && s !== 'code';
}

/** The panel has the focus (a text field in it included): the scene keys stay off there. */
export const timelinePanelHasFocus = (el: Element | null = activeElement()): boolean =>
  inTimelinePanel(el);

function activeElement(): Element | null {
  return typeof document === 'undefined' ? null : document.activeElement;
}

/**
 * TB7d: the panel's transport, what its toolbar buttons do for the shown timeline (the director it
 * follows, else its local playhead). The keys use it while a panel is registered.
 */
export type TimelinePanelTransport = {
  step(delta: number): unknown;
  goToStart(): unknown;
  goToEnd(): unknown;
  playPause(): unknown;
};

/**
 * CL2 (decision 0035): what the clip commands need from the panel (commands in clip-commands.ts).
 * Optional on the handle: a panel without it answers them as "not available".
 *
 * - `selectedClips`: the panel's clip selection. `trackId`: the picked track row's track (null: a
 *   binding row or none), the target of add / paste when no clip is selected.
 * - `playhead`: the playhead tick now (absolute, not snapped).
 * - `editable`: false while the timeline is read-only here.
 * - `hint`: shows a short message in the panel's problem slot (a refusal).
 * - `select`: select the clip an operation made (the new right half, the copy, the pasted clip).
 */
export type ClipPanelContext = {
  selectedClips(): readonly ClipRef[];
  trackId(): string | null;
  playhead(): number;
  editable(): boolean;
  hint(message: string): void;
  select(ref: ClipRef): void;
};

/**
 * CA7 (decision 0037 §5, §8): what the marker commands need from the panel (commands-markers.ts).
 * Optional on the handle: a panel without it answers them as "not available".
 *
 * - `trackId`: the event track K / paste act on: the picked event row's, else the selected
 *   markers' first (null: none, so K falls through to `timeline.addKey`).
 * - `selected`: the selected markers (marker refs, `marker-edit.ts`). `binding`: the picked entity
 *   row's binding name (Add event track).
 * - `playing`: the panel's director plays (K adds without the popover, §5.4).
 * - `choices` / `recent` / `remember`: the names offered for a track and the last one used there.
 * - `edit`: open the marker popover on a marker (paused K, Enter).
 */
export type MarkerPanelContext = {
  trackId(): string | null;
  selected(): readonly KeyRef[];
  binding(): string | null;
  playhead(): number;
  playing(): boolean;
  editable(): boolean;
  hint(message: string): void;
  select(refs: readonly KeyRef[]): void;
  choices(trackId: string): readonly MarkerNameChoice[];
  recent(trackId: string): string | null;
  remember(trackId: string, name: string): void;
  edit(ref: KeyRef): void;
};

/**
 * KC2 (plan f2-timeline.md, Slice KC): what the key copy / paste / duplicate commands need from
 * the panel (commands-keyclip.ts). Optional on the handle.
 *
 * - `selected`: the panel's key selection (may hold marker refs; the commands ignore those).
 * - `trackId`: the paste target: the picked track row, else the selected clip's track (null: none).
 * - `playhead`: the playhead tick now (absolute, not snapped). `editable`: false while read-only.
 * - `hint`: a refusal in the panel's problem slot. `select`: select the keys a paste made.
 */
export type KeyPanelContext = {
  selected(): readonly KeyRef[];
  trackId(): string | null;
  playhead(): number;
  editable(): boolean;
  hint(message: string): void;
  select(refs: readonly KeyRef[]): void;
};

/** What the panel gives the commands. Every call acts on what the panel shows now. */
export type TimelinePanelHandle = {
  /** The timeline file the panel shows (null: none open). */
  timeline(): string | null;
  /** The director the panel follows (omit: the main director). */
  director?(): TimelineDirectorParam | undefined;
  /** `timeline.stepFrame|goToStart|goToEnd|playPause` (no `director` arg): as the toolbar. */
  transport?: TimelinePanelTransport;
  /** `timeline.addKey`: a key at the playhead on the panel's current track / curve (0029 D2). */
  addKey(): unknown;
  /** `timeline.deleteSelection`: the selected keys / clips. */
  deleteSelection(): unknown;
  /** `timeline.frameAll`: zoom to the whole timeline. */
  frameAll(): unknown;
  /**
   * AT4 (decision 0036 §9): `timeline.addTrack` opens the toolbar `+ Track` picker;
   * `timeline.addTrackToRow` opens the selected entity / Scene params row's picker. Optional: a
   * panel without them answers "not available".
   */
  addTrack?(): unknown;
  addTrackToRow?(): unknown;
  /**
   * CE6 (0033 D13): the Curves view. Optional until the view exists (CE5a): a panel without them
   * answers the commands with "not available".
   *
   * - `curvesShown`: the right area shows Curves (not Dope). Gates `frameSelection` /
   *   `frameAllCurves` (and so their keys F / A, which fall through to `frameAll` in Dope).
   * - `toggleCurves`: switch Dope <-> Curves (keeps key selection, playhead, zoom; 0033 §5-1).
   * - `frameSelection`: zoom time + value to the selected keys (nothing selected: as
   *   `frameAllCurves`). `frameAllCurves`: to every shown curve.
   * - `selectedKeys`: the panel's key selection (clips excluded): what a key-menu / palette
   *   `setTangentMode` / `setInterpolation` acts on.
   * - `goToKey(delta)`: move the playhead to the previous (-1) / next (+1) key of the picked
   *   row's curves (Mod+[ / Mod+]). The API answer is what it returns, so answer
   *   `{moved: true, tick}` on a move and `{moved: false}` when there is no previous / next key
   *   (RC3: `undefined` tells an API client nothing).
   * - `tangentMenu`: CE5c, open the key menu (tangent mode / interpolation) for the selected
   *   keys (`T`); its items run `timeline.setTangentMode` / `timeline.setInterpolation`.
   */
  curvesShown?(): boolean;
  toggleCurves?(): unknown;
  frameSelection?(): unknown;
  frameAllCurves?(): unknown;
  selectedKeys?(): readonly KeyRef[];
  goToKey?(delta: number): unknown;
  tangentMenu?(): unknown;
  /** CL2: the clip commands' view of the panel (selection, playhead, hint). */
  clips?: ClipPanelContext;
  /** CA7: the marker commands' view of the panel. */
  markers?: MarkerPanelContext;
  /** KC2: the key copy / paste / duplicate commands' view of the panel. */
  keys?: KeyPanelContext;
};

let panel: TimelinePanelHandle | null = null;
const listeners = new Set<() => void>();

/**
 * RK1 (review state M): the panel's shown file / director changed (or the panel came / went). The
 * handle's getters read refs that change during render and tell nobody, so the Inspector's key
 * markers (which show and key the panel's timeline while Record is off) subscribe here.
 */
export function subscribeTimelinePanel(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

export function notifyTimelinePanel(): void {
  for (const cb of [...listeners]) cb();
}

/** The Timeline panel registers itself while mounted. Returns the unregister function. */
export function registerTimelinePanel(handle: TimelinePanelHandle): () => void {
  panel = handle;
  notifyTimelinePanel();
  return () => {
    if (panel === handle) {
      panel = null;
      notifyTimelinePanel();
    }
  };
}

export const getTimelinePanel = (): TimelinePanelHandle | null => panel;

/**
 * RB2: what a registered panel's `addKey` / `deleteSelection` / `frameAll` throw when it cannot act
 * (read-only, or no timeline shown): a `disabled` ApiError with the panel's own reason.
 */
/**
 * RC4: the hint for a tangent-mode / interpolation change that left keys alone (not numbers).
 * `skipped` is the count or the command answer `{skipped}`; none skipped gives no hint.
 */
export function skippedHint(skipped: unknown): string | null {
  const n =
    typeof skipped === 'object' && skipped !== null
      ? (skipped as { skipped?: unknown }).skipped
      : skipped;
  if (typeof n !== 'number' || !(n > 0)) return null;
  return `${n} ${n === 1 ? 'key' : 'keys'} left alone (not numbers)`;
}

export function panelUnavailable(reason: string): never {
  throw createApiError('disabled', reason, { reason: 'panelUnavailable' });
}
