/**
 * EDITOR window (decision 0031 D7 / D8 / D21, task TBR3a): the editor-wide Record toggle and its
 * state. Record is off at startup and never persisted. It records into the timeline the Timeline
 * panel shows (pinned when it is turned on: `file` + `director`).
 *
 * - Turned on (`setRecord`): needs a shown timeline played by a director (an unassigned file is
 *   edited without Preview and cannot record); turns Edit Preview on (D8).
 * - Turned off (`syncRecord` / `recordOff`) when: the panel closes, Preview goes off (in Edit),
 *   the shown timeline changes to any other file or director, the file is bad (banner) or gone.
 *   A project switch relaunches the app (off at startup).
 * - Suspended (`recordSuspension`: on, but edits go to the scene as with Record off and driven
 *   fields are read-only again): while the shown director's clock runs (U2 a), without an output
 *   link, while the director is disabled / unresolved / not reported by the output.
 *
 * The UI (TBR4: toolbar button, `timeline.toggleRecord`) binds `getAppRecordState()` /
 * `useRecordStatus()`; the record session (record-session.ts) reads it at every press. Plain data
 * + functions; the environment (`RecordEnv`) is injected (tests pass plain objects).
 */
import { useSyncExternalStore } from 'react';
import type { StampDirector } from '../host/effective-values';
import { PREVIEW_ECHO_MS } from './preview-rule';
import { playheadTick, type TimelineDirectorView } from './state';

/** Review spec L5: how long the inspector's refusal note stays at most (ms). */
export const RECORD_REFUSAL_MS = 6000;

/** What the record state reads of the editor and the output (the boot wires the real one). */
export type RecordEnv = {
  /** The timeline the Timeline panel shows now (null: the panel is closed or shows none). */
  shown(): { file: string; director: StampDirector | null } | null;
  /** The output's last `timeline.state` of `director` (null: not reported / not enabled). */
  directorView(director: StampDirector): TimelineDirectorView | null;
  /** The editor is linked to the output window. */
  linked(): boolean;
  /** The scene is in Play (P404). */
  playing(): boolean;
  /** Wall clock (ms) for the playhead interpolation. */
  now(): number;
  /** D8: turn Edit Preview on. */
  setPreview(on: boolean): void;
};

export type RecordRefusal = {
  /** The entity the refused edit was on (null: none). */
  entity: string | null;
  label: string;
  reason: string;
  /** A marker click's action (absent: a record edit / key). A removal reads "was not removed". */
  action?: 'add' | 'remove';
};

/** The one-line text of a refusal (the Inspector note): a refused removal is not "not keyed". */
export function recordRefusalText(r: RecordRefusal): string {
  return r.action === 'remove'
    ? `${r.label}: the key was not removed: ${r.reason}`
    : `${r.label} was not keyed: ${r.reason}`;
}

export type RecordState = {
  on: boolean;
  /** The timeline recorded into (pinned when turned on; null while off). */
  file: string | null;
  director: StampDirector | null;
  /** Why Record went off the last time (null: turned off by the user, or never on). */
  offReason: string | null;
  /**
   * The last refused record edit (the inspector shows it). Cleared by the next record gesture,
   * a selection change (record-boot.ts), Record off, or after RECORD_REFUSAL_MS (review spec L5).
   */
  refusal: RecordRefusal | null;
  refusalTimer: unknown;
  /**
   * Review state L3 (RB3 for Record): until when (env.now()) a `previewing: false` push is taken
   * as sent before Record's own Preview-on arrived (0: none pending).
   */
  previewSentUntil: number;
  readonly timers: RecordTimers;
  /** Grows with every change (the React snapshot). */
  rev: number;
  readonly listeners: Set<() => void>;
};

export type RecordTimers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
};

const DEFAULT_TIMERS: RecordTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as number),
};

export function createRecordState(timers: RecordTimers = DEFAULT_TIMERS): RecordState {
  return {
    on: false,
    file: null,
    director: null,
    offReason: null,
    refusal: null,
    refusalTimer: null,
    previewSentUntil: 0,
    timers,
    rev: 0,
    listeners: new Set(),
  };
}

export function subscribeRecord(state: RecordState, cb: () => void): () => void {
  state.listeners.add(cb);
  return () => void state.listeners.delete(cb);
}

function changed(state: RecordState): void {
  state.rev++;
  for (const cb of [...state.listeners]) cb();
}

const sameDirector = (a: StampDirector | null, b: StampDirector | null): boolean =>
  a === b || (!!a && !!b && a.entity === b.entity && a.component === b.component);

/**
 * Turn Record on (pinned to what the panel shows) or off. Returns why it cannot be turned on
 * (null: done). D8: on turns Edit Preview on (Play: the timeline evaluates anyway).
 */
export function setRecord(state: RecordState, env: RecordEnv, on: boolean): string | null {
  if (!on) {
    if (state.on) recordOff(state, null);
    return null;
  }
  const shown = env.shown();
  if (!shown) return 'no timeline is shown in the Timeline panel';
  if (!shown.director) return 'no director plays this timeline: assign it to a director first';
  if (state.on && state.file === shown.file && sameDirector(state.director, shown.director))
    return null;
  state.on = true;
  state.file = shown.file;
  state.director = { entity: shown.director.entity, component: shown.director.component };
  state.offReason = null;
  clearRefusal(state);
  if (!env.playing()) {
    env.setPreview(true);
    state.previewSentUntil = env.now() + PREVIEW_ECHO_MS;
  }
  changed(state);
  return null;
}

/** Record off (`reason`: why, when not the user's toggle). */
export function recordOff(state: RecordState, reason: string | null): void {
  if (!state.on) return;
  state.on = false;
  state.file = null;
  state.director = null;
  state.offReason = reason;
  state.previewSentUntil = 0;
  clearRefusal(state);
  changed(state);
}

/** Facts the off rule reads besides the environment. */
export type RecordFacts = {
  /** The Timeline panel is closed (tab closed, drawer closed, a layout without it). */
  panelClosed?: boolean;
  /** The output's Edit Preview flag (undefined: not known). */
  previewing?: boolean;
  /** The recorded file's bad-file banner is up, or the file is gone. */
  fileBad?: boolean;
};

/** D7: turn Record off when one of the off conditions holds now. Returns the reason (null: stays). */
export function syncRecord(
  state: RecordState,
  env: RecordEnv,
  facts: RecordFacts = {},
): string | null {
  if (!state.on) return null;
  let f = facts;
  if (f.previewing === true)
    state.previewSentUntil = 0; // the echo of Record's Preview on
  else if (f.previewing === false && env.now() < state.previewSentUntil) {
    f = { ...f }; // L3: a push from before the command (RB3)
    delete f.previewing;
  }
  const reason = offReasonOf(state, env, f);
  if (reason) recordOff(state, reason);
  return reason;
}

function offReasonOf(state: RecordState, env: RecordEnv, facts: RecordFacts): string | null {
  if (facts.panelClosed) return 'the Timeline panel was closed';
  if (facts.fileBad) return `timeline ${state.file} cannot be edited (bad or removed file)`;
  if (facts.previewing === false && !env.playing()) return 'Preview was turned off';
  const shown = env.shown();
  if (!shown) return 'the Timeline panel shows no timeline';
  if (shown.file !== state.file || !sameDirector(shown.director, state.director))
    return 'another timeline is shown';
  return null;
}

/**
 * Why Record is suspended now (null: active, or off): edits then go to the scene as with Record
 * off and timeline-driven fields are read-only (B2-2).
 */
export function recordSuspension(state: RecordState, env: RecordEnv): string | null {
  if (!state.on || !state.director) return null;
  if (!env.linked()) return 'no link to the output window';
  const view = env.directorView(state.director);
  if (!view) return 'the director is disabled or not running';
  if (view.director.playing) return 'the timeline is playing (pause it to record)';
  return null;
}

/** Record is on and not suspended: a recordable field edit becomes a key. */
export const recordActive = (state: RecordState, env: RecordEnv): boolean =>
  state.on && recordSuspension(state, env) === null;

/** The playhead (ticks) of the recorded director now, or null (no state from the output). */
export function recordPlayhead(state: RecordState, env: RecordEnv): number | null {
  if (!state.director) return null;
  const view = env.directorView(state.director);
  return view ? playheadTick(view, env.now()) : null;
}

function clearRefusal(state: RecordState): void {
  if (state.refusalTimer !== null) state.timers.clear(state.refusalTimer);
  state.refusalTimer = null;
  state.refusal = null;
}

/** Set (or clear) the last refusal; a refusal clears itself after RECORD_REFUSAL_MS (L5). */
export function setRecordRefusal(state: RecordState, refusal: RecordRefusal | null): void {
  if (state.refusal === refusal) return;
  clearRefusal(state);
  state.refusal = refusal;
  if (refusal)
    state.refusalTimer = state.timers.set(() => {
      state.refusalTimer = null;
      if (state.refusal === refusal) setRecordRefusal(state, null);
    }, RECORD_REFUSAL_MS);
  changed(state);
}

// ---- the page's record state --------------------------------------------------------------------

let appState: RecordState | null = null;
let appEnv: RecordEnv | null = null;

/** The editor window's record state (one per page). */
export function getAppRecordState(): RecordState {
  appState ??= createRecordState();
  return appState;
}

/** The page's environment (record-boot.ts sets it; null until then: Record stays suspended). */
export const getAppRecordEnv = (): RecordEnv | null => appEnv;
export function setAppRecordEnv(env: RecordEnv | null): void {
  appEnv = env;
  if (appState) changed(appState);
}

/** What a UI shows: on / the pinned timeline / why suspended. */
export type RecordStatus = {
  on: boolean;
  file: string | null;
  director: StampDirector | null;
  /** Null: active (or off). */
  suspended: string | null;
  offReason: string | null;
  refusal: RecordRefusal | null;
};

export function recordStatus(state: RecordState, env: RecordEnv | null): RecordStatus {
  return {
    on: state.on,
    file: state.file,
    director: state.director,
    suspended: state.on ? (env ? recordSuspension(state, env) : 'not ready') : null,
    offReason: state.offReason,
    refusal: state.refusal,
  };
}

/**
 * React: re-renders on the record state's changes (returns its `rev`). The suspension also depends
 * on the output's `timeline.state`: a component reads `useEngineEvent('timeline.state')` too.
 */
export function useRecordState(state: RecordState = getAppRecordState()): number {
  return useSyncExternalStore(
    (cb) => subscribeRecord(state, cb),
    () => state.rev,
  );
}
