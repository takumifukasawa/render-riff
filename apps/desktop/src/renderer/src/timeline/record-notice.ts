/**
 * EDITOR window (decision 0031 U3 b, task TBR4): after each recorded key a short notice "Keyed
 * <Field> at f<frame>" with an Undo action. The Scene view shows it (SceneViewPanel's overlay),
 * the Console gets the same line; Undo removes exactly that key (review state M1 / spec L4): the
 * inverse of that record step, in the timeline file's own history, because Cmd+Z outside the
 * Timeline panel is the scene's undo.
 * - The step is still the newest one: `timeline.undo` (redo works as usual).
 * - Later edits, a panel undo / redo, `timeline.apply` or a takeover came after it: the inverse is
 *   applied as a new step, but only while every part the record wrote is still as it wrote it;
 *   otherwise (the key is gone or changed) the action is disabled with the reason
 *   (`recordNoticeUndoProblem`).
 * A U7 extension that removed a clip ease says so ("ease in removed", 0031 amendment).
 *
 * A key is a new echo of the record session (`Recorder.echoes`: one per typed value and one per
 * finished drag), so this module only watches the recorder and never touches the session.
 * One notice at a time (a newer key replaces it), gone after `RECORD_NOTICE_MS`, when Record goes
 * off, or once undone. Plain data + functions.
 */
import { useSyncExternalStore } from 'react';
import {
  applyDocOps,
  ticksPerFrame,
  type DocOp,
  type DocPath,
  type TimelineAsset,
} from '@render-riff/timeline';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { getEditorScene } from '../scene/scene-boot';
import {
  editTimelineDoc,
  subscribeTimelineDocs,
  timelineDoc,
  timelineDocBanner,
  timelineDocFile,
  undoTimelineDoc,
  type TimelineDocs,
} from './docs';
import { getTimelineDocs } from './docs-boot';
import { editProblem } from './edit-target';
import {
  subscribeRecorder,
  type RecordEcho,
  type Recorder,
  type RecordStep,
} from './record-session';
import { getAppRecordState, subscribeRecord, type RecordState } from './record-state';

/** How long the notice stays (ms). */
export const RECORD_NOTICE_MS = 6000;

export type RecordNotice = {
  /** Grows with every notice (a new one restarts the dismiss timer and the animation). */
  id: number;
  text: string;
  /** The timeline file the key went into (Undo acts on it). */
  file: string;
  /** The record step (Undo inverts exactly it; absent: nothing to undo). */
  step?: RecordStep;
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
  step?: RecordStep,
): RecordNotice {
  const clear = deps.clearTimer ?? ((h) => clearTimeout(h as number));
  const set = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  if (s.timer !== null) clear(s.timer);
  const notice: RecordNotice = { id: s.nextId++, text, file, ...(step ? { step } : {}) };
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
  const ease = echo.target.easeRemoved;
  return `Keyed ${name} ${fieldText(echo.path)}${frame === null ? '' : ` at f${frame}`}${
    ease ? `, ease ${ease} removed` : ''
  }`;
}

// ---- Undo of exactly that key (review state M1) -------------------------------------------------

/** What an array item is, for the "same part" test: its id, a curve's field, a key's tick. */
function itemIdentity(v: unknown): string | null {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o['id'] === 'string') return `id:${o['id']}`;
  if (typeof o['property'] === 'string')
    return `curve:${String(o['component'] ?? '')}/${o['property']}:${String(o['channel'] ?? '')}`;
  if (typeof o['tick'] === 'number') return `key:${o['tick']}`;
  return null;
}

/** The value at `path` (id segments into arrays as doc-ops reads them); `gone` when a step misses. */
function walk(doc: unknown, path: DocPath): { value: unknown; items: unknown[] } | 'gone' {
  let cur = doc;
  const items: unknown[] = [];
  for (const seg of path) {
    if (cur === null || typeof cur !== 'object') return 'gone';
    if (Array.isArray(cur)) {
      const next =
        typeof seg === 'number'
          ? cur[seg]
          : cur.find((x) => (x as { id?: unknown } | null)?.id === seg);
      if (next === undefined) return 'gone';
      items.push(next);
      cur = next;
    } else cur = (cur as Record<string, unknown>)[seg as string];
  }
  return { value: cur, items };
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => sameJson(x, bb[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao).filter((k) => ao[k] !== undefined);
  const bk = Object.keys(bo).filter((k) => bo[k] !== undefined);
  return ak.length === bk.length && ak.every((k) => sameJson(ao[k], bo[k]));
}

/** Is the part `op` (an inverse op) acts on in `now` still the one it acts on in `after`? */
function samePart(after: unknown, now: unknown, op: DocOp): boolean {
  const a = walk(after, op.path);
  const n = walk(now, op.path);
  if (a === 'gone' || n === 'gone') return a === n;
  // every array item on the way is the same part (a curve inserted before ours shifts indices)
  if (!a.items.every((x, i) => itemIdentity(x) === itemIdentity(n.items[i]))) return false;
  return sameJson(a.value, n.value);
}

const UNDO_CHANGED = 'the key was changed or removed since (undo it in the Timeline panel)';

/**
 * The inverse ops that remove exactly the key of `step` from the document now, or why not (the
 * key is gone or changed, the file is busy / bad).
 */
export function recordStepInverse(
  docs: TimelineDocs,
  step: RecordStep,
): { ops: DocOp[] } | { problem: string } {
  const f = timelineDocFile(docs, step.file);
  const now = timelineDoc(docs, step.file);
  if (!f?.history || !now) return { problem: `timeline ${step.file} is not loaded` };
  if (timelineDocBanner(docs, step.file))
    return { problem: `the file of timeline ${step.file} cannot be read` };
  if (f.history.tx) return { problem: `a drag is open on timeline ${step.file}` };
  const r = applyDocOps(step.start, step.ops);
  if (!r.ok) return { problem: UNDO_CHANGED };
  // walk the inverse on the document right after the step and on the one now, side by side
  let after: unknown = r.doc;
  let cur: unknown = now;
  for (const op of r.inverse) {
    if (!samePart(after, cur, op)) return { problem: UNDO_CHANGED };
    const a = applyDocOps(after, [op], { trusted: true });
    const c = applyDocOps(cur, [op], { trusted: true });
    if (!a.ok || !c.ok) return { problem: UNDO_CHANGED };
    after = a.doc;
    cur = c.doc;
  }
  return { ops: r.inverse };
}

/** Why the notice's Undo is disabled now (null: it can undo). */
export function recordNoticeUndoProblem(
  n: RecordNotice | null,
  docs: TimelineDocs | null,
): string | null {
  if (!n?.step) return 'nothing to undo';
  if (!docs) return 'no timeline documents';
  const r = recordStepInverse(docs, n.step);
  return 'problem' in r ? r.problem : null;
}

/**
 * Undo the key of the notice up: exactly that record step (see the file comment). Returns false
 * when there is no notice or it cannot (`recordNoticeUndoProblem`: the notice then stays up, the
 * action disabled with its reason); the notice goes once undone.
 */
export function undoRecordNotice(
  s: RecordNoticeStore,
  docs: TimelineDocs | null,
  deps?: Pick<RecordNoticeDeps, 'clearTimer'>,
): boolean {
  const n = s.notice;
  if (!n?.step || !docs) return false;
  const step = n.step;
  const inv = recordStepInverse(docs, step);
  if ('problem' in inv) return false;
  const h = timelineDocFile(docs, step.file)?.history;
  let ok: boolean;
  if (step.docStep && h?.undo.at(-1) === step.docStep)
    ok = undoTimelineDoc(docs, step.file) !== null;
  else ok = editProblem(editTimelineDoc(docs, step.file, inv.ops, `Undo ${step.label}`)) === null;
  if (ok) dismissRecordNotice(s, deps);
  return ok;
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
      show(s, deps, text, file, e.step);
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

/**
 * React: why the page notice's Undo is disabled now (null: enabled). Re-evaluated on every change
 * of the timeline documents (RecordOverlay binds it to the button, with the reason as its tip).
 */
export function useRecordNoticeUndoProblem(s: RecordNoticeStore = page): string | null {
  const notice = useRecordNotice(s);
  const docs = getTimelineDocs();
  useSyncExternalStore(
    (cb) => (docs ? subscribeTimelineDocs(docs, cb) : () => {}),
    () => (docs && notice?.step ? timelineDoc(docs, notice.step.file) : null),
  );
  return recordNoticeUndoProblem(notice, docs);
}

/** React: the notice up now (null: none). */
export function useRecordNotice(s: RecordNoticeStore = page): RecordNotice | null {
  return useSyncExternalStore(
    (cb) => subscribeRecordNotice(s, cb),
    () => s.notice,
  );
}
