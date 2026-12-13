/**
 * EDITOR window (decision 0031 D9 / D17, task TBR4): what the Record UI shows and does, over the
 * record state (record-state.ts). Plain data + functions; the toolbar button, the command
 * `timeline.toggleRecord`, the red playhead / ruler and the Scene view badge all read these.
 *
 * - `toggleRecord`: the one way to turn Record on / off from the UI or the command.
 * - `recordUiOf`: the toolbar's view of the status (the button's state, the note naming why Record
 *   is suspended or why it went off by itself, the mode of the playhead / ruler).
 * - `useRecordUi`: React; re-renders with the record state and the output's `timeline.state` (the
 *   suspension depends on it).
 */
import { useMemo } from 'react';
import { useEngineEvent } from '../host/engine-client';
import {
  getAppRecordEnv,
  getAppRecordState,
  recordStatus,
  setRecord,
  useRecordState,
  type RecordEnv,
  type RecordState,
  type RecordStatus,
} from './record-state';

/** The toolbar's view of Record. */
export type RecordUi = {
  on: boolean;
  /** Edits write keys now (on and not suspended). */
  active: boolean;
  /** Why Record is suspended (null: not). */
  suspended: string | null;
  /** The note under the button: the suspension, or why Record went off by itself (null: none). */
  note: string | null;
  /** `data-record` of the panel: red playhead / ruler while keys are written. */
  mode: 'off' | 'active' | 'suspended';
  /** The timeline recorded into (null while off). */
  file: string | null;
};

export function recordUiOf(status: RecordStatus): RecordUi {
  const active = status.on && status.suspended === null;
  return {
    on: status.on,
    active,
    suspended: status.suspended,
    note: status.on
      ? status.suspended
        ? `Record suspended: ${status.suspended}`
        : null
      : status.offReason
        ? `Record off: ${status.offReason}`
        : null,
    mode: !status.on ? 'off' : active ? 'active' : 'suspended',
    file: status.file,
  };
}

/** Result of a toggle: the state after it, and why Record could not be turned on (null: done). */
export type RecordToggle = { on: boolean; file: string | null; refusal: string | null };

/** Turn Record on / off (`on` omitted: flip it). The environment is the page's unless given. */
export function toggleRecord(
  on?: boolean,
  state: RecordState = getAppRecordState(),
  env: RecordEnv | null = getAppRecordEnv(),
): RecordToggle {
  const want = on ?? !state.on;
  if (!env) return { on: state.on, file: state.file, refusal: 'Record is not ready yet' };
  const refusal = setRecord(state, env, want);
  return { on: state.on, file: state.file, refusal };
}

/** Whether Record can be turned on now (null: yes) or why not; always null while it is on. */
export function recordUnavailable(
  state: RecordState = getAppRecordState(),
  env: RecordEnv | null = getAppRecordEnv(),
): string | null {
  if (state.on) return null;
  if (!env) return 'Record is not ready yet';
  const shown = env.shown();
  if (!shown) return 'no timeline is shown in the Timeline panel';
  if (!shown.director) return 'no director plays this timeline: assign it to a director first';
  return null;
}

/** React: the page's Record UI (re-renders on the record state and `timeline.state`). */
export function useRecordUi(): RecordUi {
  const rev = useRecordState();
  const ev = useEngineEvent('timeline.state');
  return useMemo(
    () => recordUiOf(recordStatus(getAppRecordState(), getAppRecordEnv())),
    // rev / ev: the inputs of the suspension (the env reads the latest event itself)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rev, ev],
  );
}
