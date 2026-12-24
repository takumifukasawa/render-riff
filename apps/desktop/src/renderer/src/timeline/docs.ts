/**
 * EDITOR window: the timeline documents (decision 0029 §2, TB2). `TimelineDocs` holds one entry
 * per `timelines/<name>.timeline.json`: its undo history (`@render-riff/timeline` doc history, one
 * per file, never mixed with the scene's), what was last saved, main's `rev` and the disk state.
 * Plain data + functions.
 *
 * - Saved / unsaved: a document is unsaved while it differs from the last saved / loaded one
 *   (documents are immutable, so this is a reference compare), a transaction is open, or a save is
 *   in flight (`timelineDocStatus`).
 * - Autosave: 400 ms after a change (like the scene), never while a transaction is open (the
 *   commit arms it). Saves leave at once and main writes them in arrival order, so the last one
 *   sent wins. `flushTimelineDocs` saves everything now (pagehide, project switch).
 * - Echoes: main never pushes the editor's own writes back and the scan that follows the
 *   watcher's echo finds nothing changed (main/timeline-ipc.ts). A snapshot entry whose `rev` this
 *   store has seen (its own saves return theirs) is skipped. Fallback: the hashes of the last 8
 *   texts written; a matching entry is an echo.
 * - Outside changes: taken over as one undo step "Changed outside the app" (consecutive ones merge)
 *   when nothing is unsaved; else the editor's version wins and the Console says so: the file
 *   counts as unsaved (`diskDiffersRev`) until main writes a save after that outside version, also
 *   when the transaction is then cancelled or a save in flight was older. A file that became bad / unreadable keeps the last valid version and
 *   its history and shows a banner (`timelineDocBanner`) until a save or Reload from disk. A file
 *   deleted on disk drops its document unless it has unsaved edits.
 *
 * S1c (0021 G): an edit, undo or redo made by a command the external API runs (api/origin.ts) that
 * adds, removes or changes a track on a live-output param throws the API's refusal before it applies.
 *
 * Every change is reported to the listeners (`subscribeTimelineDocs`) with the ops that reproduce
 * it on a mirror (TB3 sends them to the output; until then main's snapshots still feed it).
 */
import {
  applyDoc,
  applyDocOps,
  beginDocTx,
  cancelDocTx,
  canRedoDoc,
  canUndoDoc,
  commitDocTx,
  createTimelineHistory,
  redoDoc,
  replaceDocTx,
  serializeTimelineFile,
  takeoverDoc,
  timelineFileName,
  undoDoc,
  type DocEditResult,
  type DocHistory,
  type DocOp,
  type DocProblem,
  type DocStep,
  type DocTxMode,
  type TimelineAsset,
} from '@render-riff/timeline';
import { isFromApi } from '../api/origin';
import { outputRefusal, outputTracksChanged } from '../api/output-params';
import type {
  TimelineFileEntry,
  TimelineSnapshot,
  TimelineWriteResult,
} from '../../../shared/timeline-files';

export const TIMELINE_AUTOSAVE_MS = 400;
/** The waits before retrying a failed save (the n-th failure in a row waits the n-th; then the last). */
export const TIMELINE_SAVE_RETRY_MS: readonly number[] = [1000, 2000, 5000, 10_000, 30_000];

export const timelineSaveRetryMs = (failures: number): number =>
  TIMELINE_SAVE_RETRY_MS[Math.min(Math.max(failures, 1), TIMELINE_SAVE_RETRY_MS.length) - 1]!;
/** How many written texts are remembered for the echo fallback. */
export const TIMELINE_WRITTEN_HASHES = 8;

export const TIMELINE_BAD_FILE_BANNER =
  "The file on disk can't be read; the next edit overwrites it.";

export type TimelineDocsDeps = {
  save(name: string, text: string): Promise<TimelineWriteResult>;
  /** The current snapshot from main (Reload from disk). */
  get?(): Promise<TimelineSnapshot>;
  /** The id a param is declared under (a track may name a second id, FU3). Absent: the id itself. */
  canonicalParam?: (id: string) => string;
  log(level: 'info' | 'warn' | 'error', message: string): void;
  debounceMs?: number;
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
};

/** Why the file on disk is not the document (shown as a banner while set). */
export type TimelineDiskProblem = { status: 'bad' | 'unreadable'; problems: string[] };

export type TimelineDocFile = {
  readonly name: string;
  /** Null: the file was never valid in this session (nothing to edit). */
  history: DocHistory | null;
  /** The document last saved or loaded (unsaved = the history's doc is another one). */
  savedDoc: unknown;
  /** The newest main rev of this file the store has seen (read or written). */
  rev: number;
  /** The document of the newest save sent. */
  sentDoc: unknown;
  /** Saves sent and not answered yet. */
  inFlight: number;
  /** The newest save failed (no later one succeeded). */
  saveFailed: boolean;
  /** Failed saves in a row (the retry backoff). */
  failures: number;
  /**
   * The editor kept its version over an outside change (0029 §2): the file on disk holds that
   * outside version (its rev) until a save main answers with a newer rev. Counts as unsaved.
   */
  diskDiffersRev: number | null;
  /** A save was sent after `diskDiffersRev` was set (its answer clears it). */
  sentSinceDiffers: boolean;
  writtenHashes: string[];
  disk: TimelineDiskProblem | null;
  timer: unknown;
};

export type TimelineDocsChange =
  | {
      kind: 'ops';
      name: string;
      ops: DocOp[];
      source: 'edit' | 'tx' | 'undo' | 'redo' | 'takeover';
    }
  /** A file appeared (or became valid for the first time), or was dropped. */
  | { kind: 'added' | 'removed'; name: string }
  /** The first snapshot from main was applied (with 0 files none of the others is emitted). */
  | { kind: 'loaded' }
  /** Saved / unsaved / banner / transaction state changed. */
  | { kind: 'status'; name: string };

export type TimelineDocs = {
  files: Map<string, TimelineDocFile>;
  /** The newest snapshot seq applied (an older one arriving late is dropped). */
  seq: number;
  /**
   * The editor's revision of the timelines (0029 §3, `timeline.list.snapshot`): grows with every
   * change reported to the listeners (documents, files, status); 0 until the first snapshot.
   */
  rev: number;
  deps: TimelineDocsDeps;
  listeners: Set<(c: TimelineDocsChange) => void>;
  /** Settles when every save sent so far has. */
  chain: Promise<void>;
};

export function createTimelineDocs(deps: TimelineDocsDeps): TimelineDocs {
  return {
    files: new Map(),
    seq: 0,
    rev: 0,
    deps,
    listeners: new Set(),
    chain: Promise.resolve(),
  };
}

export function subscribeTimelineDocs(
  docs: TimelineDocs,
  cb: (c: TimelineDocsChange) => void,
): () => void {
  docs.listeners.add(cb);
  return () => docs.listeners.delete(cb);
}

function emit(docs: TimelineDocs, c: TimelineDocsChange): void {
  docs.rev++;
  for (const cb of [...docs.listeners]) cb(c);
}

/** FNV-1a (32 bit) of a text, with its length: the echo fallback's identity of a written text. */
export function timelineTextHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${text.length}:${h.toString(16)}`;
}

// ---- reads --------------------------------------------------------------------------------------

export const timelineDocFile = (docs: TimelineDocs, name: string): TimelineDocFile | null =>
  docs.files.get(name) ?? null;

/** The current document of `name` (null: unknown or never valid). */
export function timelineDoc(docs: TimelineDocs, name: string): TimelineAsset | null {
  return (docs.files.get(name)?.history?.doc as TimelineAsset | undefined) ?? null;
}

/** The document is not what the file on disk holds (an edit, or the editor won a takeover). */
const pending = (f: TimelineDocFile): boolean =>
  f.history !== null && (f.history.doc !== f.savedDoc || f.diskDiffersRev !== null);

/** Unsaved edits, an open transaction or a save in flight. */
export function timelineDocBusy(f: TimelineDocFile): boolean {
  const h = f.history;
  return h !== null && (h.tx !== null || f.inFlight > 0 || pending(f));
}

/**
 * What the panel shows per file: `failed` = the newest save failed and the document is still not
 * on disk (it is retried with backoff, `TIMELINE_SAVE_RETRY_MS`); a `status` change is emitted on
 * every transition.
 */
export type TimelineDocStatus = 'saved' | 'unsaved' | 'saving' | 'failed';

export function timelineDocStatus(docs: TimelineDocs, name: string): TimelineDocStatus | null {
  const f = docs.files.get(name);
  if (!f) return null;
  const h = f.history;
  if (!h) return 'saved';
  if (h.tx !== null) return 'unsaved';
  if (f.inFlight > 0 && h.doc === f.sentDoc && (f.diskDiffersRev === null || f.sentSinceDiffers))
    return 'saving';
  if (!pending(f)) return 'saved';
  return f.saveFailed ? 'failed' : 'unsaved';
}

export type TimelineDocBanner = { message: string; problems: string[]; action: 'reload' };

/** The bad-file banner of `name` (null: the file on disk is the document's). */
export function timelineDocBanner(docs: TimelineDocs, name: string): TimelineDocBanner | null {
  const d = docs.files.get(name)?.disk;
  return d ? { message: TIMELINE_BAD_FILE_BANNER, problems: d.problems, action: 'reload' } : null;
}

export const canUndoTimelineDoc = (docs: TimelineDocs, name: string): boolean => {
  const h = docs.files.get(name)?.history;
  return !!h && canUndoDoc(h);
};
export const canRedoTimelineDoc = (docs: TimelineDocs, name: string): boolean => {
  const h = docs.files.get(name)?.history;
  return !!h && canRedoDoc(h);
};

// ---- edits --------------------------------------------------------------------------------------

const noFile = (name: string): DocEditResult => ({
  ok: false,
  error: { reason: 'op', opIndex: 0, path: [], message: `no timeline ${name}` },
});

/** The API's own edits leave the tracks on live-output params as they are (0021 G); throws. */
function assertApiMay(
  docs: TimelineDocs,
  name: string,
  before: unknown,
  ops: readonly DocOp[],
  trusted = false,
): void {
  if (!isFromApi()) return;
  const r = applyDocOps(before, ops, { trusted });
  if (r.ok && outputTracksChanged(before, r.doc, docs.deps.canonicalParam))
    throw outputRefusal(`timeline "${name}", a track on a live-output param`);
}

/** Apply an edit (one undo step, or part of the open append transaction). */
export function editTimelineDoc(
  docs: TimelineDocs,
  name: string,
  ops: readonly DocOp[],
  label?: string,
): DocEditResult {
  const f = docs.files.get(name);
  if (!f?.history) return noFile(name);
  assertApiMay(docs, name, f.history.doc, ops);
  const r = applyDoc(f.history, ops, label);
  if (r.ok && r.ops.length > 0) changed(docs, f, r.ops, 'edit');
  return r;
}

export function beginTimelineDocTx(
  docs: TimelineDocs,
  name: string,
  mode: DocTxMode,
  label?: string,
): boolean {
  const f = docs.files.get(name);
  if (!f?.history || !beginDocTx(f.history, mode, label)) return false;
  cancelTimer(docs, f); // saved once committed
  emit(docs, { kind: 'status', name });
  return true;
}

/** One drag move (see `replaceDocTx`); the mirror ops undo the previous move and apply this one. */
export function replaceTimelineDocTx(
  docs: TimelineDocs,
  name: string,
  ops: readonly DocOp[],
): DocEditResult {
  const f = docs.files.get(name);
  if (!f?.history) return noFile(name);
  if (f.history.tx) assertApiMay(docs, name, f.history.tx.start, ops);
  const r = replaceDocTx(f.history, ops);
  if (r.ok && r.ops.length > 0) changed(docs, f, r.ops, 'tx');
  return r;
}

export type TimelineDocCommit =
  { ok: true; step: DocStep | null } | { ok: false; problems: readonly DocProblem[] };

/**
 * End the open transaction as one undo step. Drag moves were checked incrementally; a replace
 * transaction runs the full check here first. A refused result does not throw: the transaction is
 * cancelled (start document back, the mirror gets the inverse ops) and the problems come back.
 */
export function commitTimelineDocTx(docs: TimelineDocs, name: string): TimelineDocCommit {
  const f = docs.files.get(name);
  const h = f?.history;
  if (!f || !h?.tx) return { ok: true, step: null };
  if (h.tx.mode === 'replace' && h.tx.ops.length > 0 && h.check) {
    const problems = h.check(h.doc);
    if (problems && problems.length > 0) {
      cancelTimelineDocTx(docs, name);
      return { ok: false, problems };
    }
  }
  const inverse = h.tx.inverse;
  let step: DocStep | null;
  try {
    step = commitDocTx(h);
  } catch (e) {
    // the same check ran above, so this is not expected; the history is at the start document
    // already, the mirror still has to be sent back
    if (inverse.length > 0) emit(docs, { kind: 'ops', name, ops: inverse, source: 'tx' });
    emit(docs, { kind: 'status', name });
    schedule(docs, f);
    return {
      ok: false,
      problems: [{ path: '', message: e instanceof Error ? e.message : String(e) }],
    };
  }
  emit(docs, { kind: 'status', name });
  schedule(docs, f);
  return { ok: true, step };
}

/** Drop the open transaction; returns the mirror ops back to the start document. */
export function cancelTimelineDocTx(docs: TimelineDocs, name: string): DocOp[] {
  const f = docs.files.get(name);
  if (!f?.history?.tx) return [];
  const ops = cancelDocTx(f.history);
  if (ops.length > 0) emit(docs, { kind: 'ops', name, ops, source: 'tx' });
  emit(docs, { kind: 'status', name });
  schedule(docs, f);
  return ops;
}

export function undoTimelineDoc(docs: TimelineDocs, name: string): DocOp[] | null {
  const f = docs.files.get(name);
  const h = f?.history;
  if (h && canUndoDoc(h)) assertApiMay(docs, name, h.doc, h.undo.at(-1)!.inverse, true);
  const ops = h ? undoDoc(h) : null;
  if (f && ops) changed(docs, f, ops, 'undo');
  return ops;
}

export function redoTimelineDoc(docs: TimelineDocs, name: string): DocOp[] | null {
  const f = docs.files.get(name);
  const h = f?.history;
  if (h && canRedoDoc(h)) assertApiMay(docs, name, h.doc, h.redo.at(-1)!.ops, true);
  const ops = h ? redoDoc(h) : null;
  if (f && ops) changed(docs, f, ops, 'redo');
  return ops;
}

function changed(
  docs: TimelineDocs,
  f: TimelineDocFile,
  ops: DocOp[],
  source: 'edit' | 'tx' | 'undo' | 'redo',
): void {
  emit(docs, { kind: 'ops', name: f.name, ops, source });
  emit(docs, { kind: 'status', name: f.name });
  schedule(docs, f);
}

// ---- saving -------------------------------------------------------------------------------------

function cancelTimer(docs: TimelineDocs, f: TimelineDocFile): void {
  if (f.timer === null) return;
  (docs.deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(f.timer);
  f.timer = null;
}

/** Arm the autosave of `f` (not while a transaction is open: the commit arms it). */
function schedule(
  docs: TimelineDocs,
  f: TimelineDocFile,
  ms = docs.deps.debounceMs ?? TIMELINE_AUTOSAVE_MS,
): void {
  cancelTimer(docs, f);
  const h = f.history;
  if (!h || h.tx || !pending(f)) return;
  const set = docs.deps.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  f.timer = set(() => {
    f.timer = null;
    saveTimelineDocNow(docs, f.name);
  }, ms);
}

/**
 * Send the current document of `name` to main now when it differs from the saved one (also
 * mid-transaction: the page may be going away). Resolves when that save settled.
 */
export function saveTimelineDocNow(docs: TimelineDocs, name: string): Promise<void> {
  const f = docs.files.get(name);
  if (!f) return docs.chain;
  cancelTimer(docs, f);
  const h = f.history;
  if (!h || !pending(f)) return docs.chain;
  const doc = h.doc;
  const text = serializeTimelineFile(doc as TimelineAsset);
  f.writtenHashes = [...f.writtenHashes, timelineTextHash(text)].slice(-TIMELINE_WRITTEN_HASHES);
  f.inFlight++;
  f.sentDoc = doc;
  if (f.diskDiffersRev !== null) f.sentSinceDiffers = true;
  let sent: Promise<TimelineWriteResult>;
  try {
    sent = docs.deps.save(name, text); // now, not after the previous save answered
  } catch (e) {
    sent = Promise.reject(e);
  }
  const settled = sent.then(
    (r) => {
      f.inFlight--;
      f.rev = Math.max(f.rev, r.rev);
      f.savedDoc = doc; // main answers in the order the saves were sent
      f.saveFailed = false;
      f.failures = 0;
      f.disk = null; // the file holds a valid version again
      // written after the outside version the editor won over: the file is ours again
      if (f.diskDiffersRev !== null && r.rev > f.diskDiffersRev) {
        f.diskDiffersRev = null;
        f.sentSinceDiffers = false;
      }
      // still differs (the outside write came after this save): save again
      if (f.inFlight === 0 && f.timer === null) schedule(docs, f);
      emit(docs, { kind: 'status', name });
    },
    (e: unknown) => {
      f.inFlight--;
      f.saveFailed = true;
      f.failures++;
      // retried with backoff (a transient error: disk full, a locked file); an edit meanwhile
      // saves sooner, a transaction's commit arms it
      const wait = timelineSaveRetryMs(f.failures);
      const retry = f.inFlight === 0 && f.timer === null && pending(f) && !f.history?.tx;
      docs.deps.log(
        'error',
        `Could not save ${timelineFileName(name)}: ${e instanceof Error ? e.message : String(e)}; ${retry ? `retrying in ${wait / 1000} s` : 'the next save retries'}`,
      );
      if (retry) schedule(docs, f, wait);
      emit(docs, { kind: 'status', name });
    },
  );
  docs.chain = Promise.all([docs.chain, settled]).then(() => {});
  emit(docs, { kind: 'status', name });
  return docs.chain;
}

/**
 * Save every unsaved document now (pagehide, project switch, quit). True when no save sent so far
 * failed (an edit made meanwhile is no failure: the next save takes it).
 */
export async function flushTimelineDocs(docs: TimelineDocs): Promise<boolean> {
  for (const name of [...docs.files.keys()]) void saveTimelineDocNow(docs, name);
  await docs.chain;
  return ![...docs.files.values()].some((f) => f.saveFailed);
}

export function disposeTimelineDocs(docs: TimelineDocs): void {
  for (const f of docs.files.values()) cancelTimer(docs, f);
  docs.listeners.clear();
}

// ---- main's snapshots ---------------------------------------------------------------------------

const diskProblem = (e: TimelineFileEntry): TimelineDiskProblem | null =>
  e.status === 'bad'
    ? { status: 'bad', problems: e.problems }
    : e.status === 'unreadable'
      ? { status: 'unreadable', problems: [e.problem] }
      : null;

function newFile(e: TimelineFileEntry): TimelineDocFile {
  const history = e.status === 'ok' ? createTimelineHistory(e.timeline) : null;
  return {
    name: e.name,
    history,
    savedDoc: history?.doc,
    sentDoc: undefined,
    rev: e.rev ?? 0,
    inFlight: 0,
    saveFailed: false,
    failures: 0,
    diskDiffersRev: null,
    sentSinceDiffers: false,
    writtenHashes: [],
    disk: diskProblem(e),
    timer: null,
  };
}

/** Our own write coming back (rev seen, or, as a fallback, the hash of a text we wrote). */
function isEcho(f: TimelineDocFile, e: TimelineFileEntry): boolean {
  if (e.rev !== undefined && e.rev <= f.rev) return true;
  if (e.status !== 'ok' || f.writtenHashes.length === 0) return false;
  // only while a save's rev may still be unknown (or main sent no rev)
  if (e.rev !== undefined && f.inFlight === 0) return false;
  return f.writtenHashes.includes(timelineTextHash(serializeTimelineFile(e.timeline)));
}

/**
 * Apply a snapshot from main (`timeline:snapshot` / `timeline:get`). A snapshot older than the
 * last one applied is dropped.
 */
export function applyTimelineSnapshot(docs: TimelineDocs, snap: TimelineSnapshot): void {
  if (snap.seq <= docs.seq) return;
  const first = docs.seq === 0;
  docs.seq = snap.seq;
  const seen = new Set<string>();
  for (const e of snap.timelines) {
    seen.add(e.name);
    const f = docs.files.get(e.name);
    if (!f) {
      docs.files.set(e.name, newFile(e));
      emit(docs, { kind: 'added', name: e.name });
      continue;
    }
    if (isEcho(f, e)) {
      if (e.rev !== undefined) f.rev = Math.max(f.rev, e.rev);
      continue;
    }
    if (e.rev !== undefined) f.rev = e.rev;
    outsideChange(docs, f, e);
  }
  for (const f of [...docs.files.values()]) {
    if (seen.has(f.name)) continue;
    const file = timelineFileName(f.name);
    if (timelineDocBusy(f)) {
      docs.deps.log(
        'warn',
        `${file} was deleted on disk; it has unsaved edits in the app, which are kept (the next save writes it again)`,
      );
      continue;
    }
    cancelTimer(docs, f);
    docs.files.delete(f.name);
    emit(docs, { kind: 'removed', name: f.name });
  }
  if (first) emit(docs, { kind: 'loaded' }); // the output leaves `files: null` (0 files: no 'added')
}

function outsideChange(docs: TimelineDocs, f: TimelineDocFile, e: TimelineFileEntry): void {
  const file = timelineFileName(f.name);
  if (e.status !== 'ok') {
    f.disk = diskProblem(e);
    if (f.history)
      docs.deps.log(
        'warn',
        `${file} on disk can't be read; the app keeps the last valid version (the next edit overwrites the file)`,
      );
    emit(docs, { kind: 'status', name: f.name });
    return;
  }
  if (!f.history) {
    // valid for the first time in this session
    f.history = createTimelineHistory(e.timeline);
    f.savedDoc = f.history.doc;
    f.disk = null;
    emit(docs, { kind: 'added', name: f.name });
    return;
  }
  if (timelineDocBusy(f)) {
    docs.deps.log(
      'warn',
      `${file} changed on disk, but it has unsaved edits in the app: the app's version is kept and overwrites the file at the next save`,
    );
    f.disk = null;
    // unsaved until a save main writes after this version (the commit / cancel of an open
    // transaction or the answer of a save in flight arms it; an armed timer stays)
    f.diskDiffersRev = e.rev ?? f.rev;
    f.sentSinceDiffers = false;
    emit(docs, { kind: 'status', name: f.name });
    if (!f.history.tx && f.inFlight === 0 && f.timer === null) schedule(docs, f);
    return;
  }
  takeover(docs, f, e.timeline);
}

function takeover(docs: TimelineDocs, f: TimelineDocFile, timeline: TimelineAsset): boolean {
  const h = f.history!;
  const r = takeoverDoc(h, timeline);
  if (!r.ok) {
    // the file on disk is not the document and the app can't use it: the banner says so (else
    // the status would read "saved" while they differ); the next save or a Reload clears it
    const e = r.error;
    const problems =
      e.reason === 'invalid'
        ? e.problems.slice(0, 5).map((p) => (p.path ? `${p.path}: ${p.message}` : p.message))
        : [e.message];
    f.disk = { status: 'bad', problems };
    docs.deps.log(
      'warn',
      `${timelineFileName(f.name)} changed on disk but was not taken over: ${problems.join('; ')}`,
    );
    emit(docs, { kind: 'status', name: f.name });
    return false;
  }
  f.savedDoc = h.doc;
  f.disk = null;
  f.diskDiffersRev = null;
  f.sentSinceDiffers = false;
  if (r.ops.length > 0) emit(docs, { kind: 'ops', name: f.name, ops: r.ops, source: 'takeover' });
  emit(docs, { kind: 'status', name: f.name });
  return true;
}

/**
 * The banner's Reload from disk: read main's current snapshot and take the file over even with
 * unsaved edits (one undo step; an open transaction is cancelled first). False when the file is
 * still unusable or gone (the banner stays), or main could not be asked (logged; never rejects).
 */
export async function reloadTimelineDocFromDisk(
  docs: TimelineDocs,
  name: string,
): Promise<boolean> {
  const f = docs.files.get(name);
  if (!f || !docs.deps.get) return false;
  let snap: TimelineSnapshot;
  try {
    snap = await docs.deps.get();
  } catch (err) {
    docs.deps.log(
      'warn',
      `Could not reload ${timelineFileName(name)} from disk: ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
  // a snapshot applied meanwhile may have dropped (or replaced) the file: leave it alone
  if (docs.files.get(name) !== f) return false;
  const e = snap.timelines.find((t) => t.name === name);
  if (e?.rev !== undefined) f.rev = Math.max(f.rev, e.rev);
  if (!e || e.status !== 'ok') {
    if (e) f.disk = diskProblem(e);
    docs.deps.log('warn', `${timelineFileName(name)} on disk still can't be read`);
    emit(docs, { kind: 'status', name });
    return false;
  }
  cancelTimer(docs, f);
  if (!f.history) {
    outsideChange(docs, f, e);
    return true;
  }
  if (f.history.tx) cancelTimelineDocTx(docs, name);
  cancelTimer(docs, f);
  return takeover(docs, f, e.timeline);
}
