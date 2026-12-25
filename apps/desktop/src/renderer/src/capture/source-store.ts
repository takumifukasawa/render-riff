/**
 * The window's capture status and recording list, kept once (U08): the Source panel, the header's
 * source chip, the capture bar and the Assets panel read the same snapshot instead of each
 * subscribing and listing on its own. One store per window (each window is its own page); it
 * subscribes to `window.api.capture` on first use. Plain data + functions.
 *
 * The list is fetched at start, on `refreshRecordings`, whenever a recording ends (also when it
 * stopped by itself at maxSeconds) and when the iPhone module is turned on or off (main then sends
 * a status without `recording` and without an error; while it is off there is nothing to list).
 */
import { useSyncExternalStore } from 'react';
import type { CaptureStatus, RecordingInfo } from '../../../shared/capture';
import type { CaptureApi } from '../../../shared/preload-api';

export type SourceSnapshot = {
  status: CaptureStatus | null;
  /** Newest first (`listRecordings`). */
  recordings: readonly RecordingInfo[];
  /** The last list failure, null after a good list. */
  listError: string | null;
};

export type SourceStore = {
  api: Pick<CaptureApi, 'onStatus' | 'listRecordings'> | null;
  snapshot: SourceSnapshot;
  listeners: Set<() => void>;
  started: boolean;
  wasRecording: boolean;
  stop: (() => void) | null;
};

const EMPTY: SourceSnapshot = { status: null, recordings: [], listError: null };

export function createSourceStore(
  api: Pick<CaptureApi, 'onStatus' | 'listRecordings'> | null,
): SourceStore {
  return {
    api,
    snapshot: EMPTY,
    listeners: new Set(),
    started: false,
    wasRecording: false,
    stop: null,
  };
}

function setSnapshot(store: SourceStore, next: Partial<SourceSnapshot>): void {
  store.snapshot = { ...store.snapshot, ...next };
  for (const cb of [...store.listeners]) cb();
}

/** Lists the recordings again (the snapshot changes when the reply arrives). */
export function refreshRecordingsSourceStore(store: SourceStore): Promise<void> {
  const api = store.api;
  if (!api) return Promise.resolve();
  return api.listRecordings().then(
    (recordings) => setSnapshot(store, { recordings, listError: null }),
    (e: unknown) => setSnapshot(store, { listError: e instanceof Error ? e.message : String(e) }),
  );
}

/** Subscribes to the status pushes and lists once (idempotent). */
export function startSourceStore(store: SourceStore): void {
  if (store.started || !store.api) return;
  store.started = true;
  void refreshRecordingsSourceStore(store);
  store.stop = store.api.onStatus((status) => {
    setSnapshot(store, { status });
    const active = status.recording?.active === true;
    const switched = status.recording === undefined && status.lastError === null;
    if (switched || (store.wasRecording && !active)) void refreshRecordingsSourceStore(store);
    store.wasRecording = active;
  });
}

export function subscribeSourceStore(store: SourceStore, cb: () => void): () => void {
  startSourceStore(store);
  store.listeners.add(cb);
  return () => void store.listeners.delete(cb);
}

let windowStore: SourceStore | null = null;

/** This window's store (created on first use from `window.api.capture`). */
export function getSourceStore(): SourceStore {
  windowStore ??= createSourceStore(window.api?.capture ?? null);
  return windowStore;
}

/** The window's capture status + recordings (re-rendered on every push). */
export function useSource(): SourceSnapshot {
  const store = getSourceStore();
  return useSyncExternalStore(
    (cb) => subscribeSourceStore(store, cb),
    () => store.snapshot,
  );
}
