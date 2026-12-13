/**
 * EDITOR window (decision 0031 U3 b, task TBR4): after each recorded key a short notice "Keyed
 * <Field> at f<frame>" with an Undo action. The Scene view shows it (SceneViewPanel's overlay),
 * the Console gets the same line; Undo undoes that key in the timeline file's own history (the
 * same step `timeline.undo` takes), because Cmd+Z outside the Timeline panel is the scene's undo.
 *
 * A key is a new echo of the record session (`Recorder.echoes`: one per typed value and one per
 * finished drag), so this module only watches the recorder and never touches the session.
 * One notice at a time (a newer key replaces it), gone after `RECORD_NOTICE_MS`, when Record goes
 * off, or once undone. Plain data + functions.
 */
import { useSyncExternalStore } from 'react';
import { ticksPerFrame, type TimelineAsset } from '@render-riff/timeline';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { getEditorScene } from '../scene/scene-boot';
import { canUndoTimelineDoc, timelineDoc, undoTimelineDoc, type TimelineDocs } from './docs';
import { getTimelineDocs } from './docs-boot';
import { subscribeRecorder, type RecordEcho, type Recorder } from './record-session';
import { getAppRecordState, subscribeRecord, type RecordState } from './record-state';

/** How long the notice stays (ms). */
export const RECORD_NOTICE_MS = 6000;

export type RecordNotice = {
  /** Grows with every notice (a new one restarts the dismiss timer and the animation). */
  id: number;
  text: string;
  /** The timeline file the key went into (Undo acts on it). */
  file: string;
};

export type RecordNoticeStore = {
  notice: RecordNotice | null;
  nextId: number;
  timer: unknown;
  readonly listeners: Set<() => void>;
};

export const createRecordNoticeStore = (): RecordNoticeStore => ({
  notice: null,
  nextId: 1,
  timer: null,
  listeners: new Set(),
});

export type RecordNoticeDeps = {
  state: RecordState;
  docs(): TimelineDocs | null;
  /** The entity's name in the scene (null: unknown, the id is shown). */
  entityName(id: string): string | null;
  /** The Console line (info). */
  log(message: string): void;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
};

function emit(s: RecordNoticeStore): void {
  for (const cb of [...s.listeners]) cb();
}

export function subscribeRecordNotice(s: RecordNoticeStore, cb: () => void): () => void {
  s.listeners.add(cb);
  return () => void s.listeners.delete(cb);
}

/** Show `notice` (replacing the one up), dismissed after RECORD_NOTICE_MS. */
function show(
  s: RecordNoticeStore,
  deps: RecordNoticeDeps,
  text: string,
  file: string,
): RecordNotice {
  const clear = deps.clearTimer ?? ((h) => clearTimeout(h as number));
  const set = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  if (s.timer !== null) clear(s.timer);
  const notice = { id: s.nextId++, text, file };
  s.notice = notice;
  s.timer = set(() => {
    if (s.notice === notice) dismissRecordNotice(s);
  }, RECORD_NOTICE_MS);
  emit(s);
  return notice;
}

export function dismissRecordNotice(
  s: RecordNoticeStore,
  deps?: Pick<RecordNoticeDeps, 'clearTimer'>,
): void {
  if (s.timer !== null) (deps?.clearTimer ?? ((h) => clearTimeout(h as number)))(s.timer);
  s.timer = null;
  if (s.notice === null) return;
  s.notice = null;
  emit(s);
}

/** "transform.t" of ['transform', 't'] (the field the key is on). */
export const fieldText = (path: readonly (string | number)[]): string => path.join('.');

/** The frame of `tick` in `asset` (display frames, rounded). */
export function frameOfTick(asset: TimelineAsset, tick: number): number {
  const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate) ?? 1;
  return Math.round(tick / tpf);
}

/** The text of a notice for the key `echo` wrote into `file`. */
export function keyedText(
  deps: Pick<RecordNoticeDeps, 'docs' | 'entityName'>,
  file: string,
  echo: RecordEcho,
): string {
  const docs = deps.docs();
  const asset = docs ? timelineDoc(docs, file) : null;
  const frame = asset ? frameOfTick(asset, echo.tick) : null;
  const name = deps.entityName(echo.entity) ?? echo.entity;
  return `Keyed ${name} ${fieldText(echo.path)}${frame === null ? '' : ` at f${frame}`}`;
}

/**
 * Undo the key of the notice up: the timeline file's undo step. Returns false when there is no
 * notice or the file has nothing to undo (the notice goes either way).
 */
export function undoRecordNotice(
  s: RecordNoticeStore,
  docs: TimelineDocs | null,
  deps?: Pick<RecordNoticeDeps, 'clearTimer'>,
): boolean {
  const n = s.notice;
  if (!n) return false;
  dismissRecordNotice(s, deps);
  if (!docs || !canUndoTimelineDoc(docs, n.file)) return false;
  return undoTimelineDoc(docs, n.file) !== null;
}

/**
 * Watch `rec`: a new echo is a key. Returns the unsubscribe function. Record off clears the notice.
 */
export function watchRecordKeys(
  s: RecordNoticeStore,
  rec: Recorder,
  deps: RecordNoticeDeps,
): () => void {
  const seen = new WeakSet<RecordEcho>(rec.echoes);
  const offRec = subscribeRecorder(rec, () => {
    for (const e of rec.echoes) {
      if (seen.has(e)) continue;
      seen.add(e);
      const file = deps.state.file;
      if (!file) continue;
      const text = keyedText(deps, file, e);
      show(s, deps, text, file);
      deps.log(text);
    }
  });
  const offState = subscribeRecord(deps.state, () => {
    if (!deps.state.on) dismissRecordNotice(s, deps);
  });
  return () => {
    offRec();
    offState();
  };
}

// ---- the page's notice --------------------------------------------------------------------------

const page = createRecordNoticeStore();
export const getRecordNoticeStore = (): RecordNoticeStore => page;

/** record-boot.ts: the page's recorder feeds the page's notice and the Console. */
export function bootRecordNotice(rec: Recorder): () => void {
  return watchRecordKeys(page, rec, {
    state: getAppRecordState(),
    docs: getTimelineDocs,
    entityName: (id) =>
      getEditorScene()?.store.doc.scene.entities.find((e) => e.id === id)?.name ?? null,
    log: (message) =>
      appendConsoleLog(getConsoleLog(), { level: 'info', source: 'scene', message }),
  });
}

/** The Undo action of the Scene view's notice. */
export const undoPageRecordNotice = (): boolean => undoRecordNotice(page, getTimelineDocs());

/** React: the notice up now (null: none). */
export function useRecordNotice(s: RecordNoticeStore = page): RecordNotice | null {
  return useSyncExternalStore(
    (cb) => subscribeRecordNotice(s, cb),
    () => s.notice,
  );
}
