/**
 * Undo history of one JSON document (decision 0029 §1), generic like `doc-ops.ts` (it imports
 * only that file, fixed by a test). Plain data + functions.
 *
 * - Every edit is ops, applied and then the whole document checked once through the injected
 *   `check` (e.g. `validateTimeline`). A failure changes nothing.
 * - Transactions: `append` folds several applies into one step; `replace` is for drags. It keeps
 *   the document at the drag start, and each move (`replaceDocTx`) applies ops computed from that
 *   start document, so the step at commit holds only the final difference however many moves
 *   there were. A move that does not apply or check keeps the last valid state; cancel returns
 *   the start document itself (`===`). Moves may use a cheaper `checkEdit` (prev = the start
 *   document, next = the moved one) that must agree with `check`; the commit then runs `check`
 *   once on the result.
 * - Caps: at most `maxSteps` steps and `maxBytes` (estimated) per document; the oldest drop first.
 *   The newest step always stays.
 * - An outside change (the file changed on disk) is taken over as one step that replaces the
 *   whole document; consecutive takeovers with no edit, undo or redo in between merge.
 *
 * Every function that changes the document returns the ops that reproduce the change on a mirror
 * (another window holding the same document): apply them to the mirror's previous state.
 */
import { applyDocOps, estimateDocOpsBytes, jsonEqual, type DocOp, type DocPath } from './doc-ops';

export type DocProblem = { path: string; message: string };
/** Checks a whole document: null when valid, else its problems. */
export type DocCheck = (doc: unknown) => readonly DocProblem[] | null;
/**
 * Checks `next`, an edit of the valid document `prev`, giving the same result as `DocCheck` on
 * `next` (e.g. by re-checking only the parts `next` does not share with `prev`).
 */
export type DocEditCheck = (prev: unknown, next: unknown) => readonly DocProblem[] | null;

export type DocStep = {
  label: string;
  kind: 'edit' | 'takeover';
  ops: DocOp[];
  inverse: DocOp[];
  /** Estimated bytes the step holds (`estimateDocOpsBytes` of ops + inverse). */
  bytes: number;
};

export type DocTxMode = 'append' | 'replace';

export type DocTx = {
  mode: DocTxMode;
  label: string;
  /** The document when the transaction began. */
  start: unknown;
  /** From `start` to the current document. */
  ops: DocOp[];
  /** From the current document back to `start`. */
  inverse: DocOp[];
};

export type DocHistory = {
  doc: unknown;
  undo: DocStep[];
  redo: DocStep[];
  /** Estimated bytes of `undo` + `redo`. */
  bytes: number;
  tx: DocTx | null;
  /** The last change was a takeover (the next one merges into it). */
  mergeTakeover: boolean;
  check: DocCheck | null;
  /** Used for replace-transaction moves only (all other edits run `check`). */
  checkEdit: DocEditCheck | null;
  maxSteps: number;
  maxBytes: number;
};

export const DOC_HISTORY_MAX_STEPS = 200;
export const DOC_HISTORY_MAX_BYTES = 64 * 1024 * 1024;
export const TAKEOVER_LABEL = 'Changed outside the app';
const DEFAULT_LABEL = 'Edit';

export type DocEditError =
  /** A replace transaction is open (or none is, for `replaceDocTx`). */
  | { reason: 'busy'; message: string }
  /** Op `opIndex` does not apply; `path` is the part of its path that failed. */
  | { reason: 'op'; opIndex: number; path: DocPath; message: string }
  /** The result does not pass the check. */
  | { reason: 'invalid'; problems: readonly DocProblem[] };

export type DocEditResult = { ok: true; ops: DocOp[] } | { ok: false; error: DocEditError };

export type CheckedDocOpsResult =
  { ok: true; doc: unknown; ops: DocOp[]; inverse: DocOp[] } | { ok: false; error: DocEditError };

export function createDocHistory(init: {
  doc: unknown;
  check?: DocCheck;
  checkEdit?: DocEditCheck;
  maxSteps?: number;
  maxBytes?: number;
}): DocHistory {
  return {
    doc: init.doc,
    undo: [],
    redo: [],
    bytes: 0,
    tx: null,
    mergeTakeover: false,
    check: init.check ?? null,
    checkEdit: init.checkEdit ?? null,
    maxSteps: init.maxSteps ?? DOC_HISTORY_MAX_STEPS,
    maxBytes: init.maxBytes ?? DOC_HISTORY_MAX_BYTES,
  };
}

/** Apply ops to a document, then check it (no history). */
export function applyCheckedDocOps(
  doc: unknown,
  ops: readonly DocOp[],
  check: DocCheck | null,
  trusted = false,
): CheckedDocOpsResult {
  const r = applyDocOps(doc, ops, { trusted });
  if (!r.ok) return { ok: false, error: { reason: 'op', ...r.error } };
  const problems = check?.(r.doc) ?? null;
  if (problems) return { ok: false, error: { reason: 'invalid', problems } };
  return { ok: true, doc: r.doc, ops: r.ops, inverse: r.inverse };
}

const busy = (message: string): DocEditResult => ({
  ok: false,
  error: { reason: 'busy', message },
});

const makeStep = (
  label: string,
  kind: DocStep['kind'],
  ops: DocOp[],
  inverse: DocOp[],
): DocStep => ({
  label,
  kind,
  ops,
  inverse,
  bytes: estimateDocOpsBytes(ops) + estimateDocOpsBytes(inverse),
});

function pushStep(h: DocHistory, step: DocStep): void {
  for (const s of h.redo) h.bytes -= s.bytes;
  h.redo = [];
  h.undo.push(step);
  h.bytes += step.bytes;
  while (h.undo.length > 1 && (h.undo.length > h.maxSteps || h.bytes > h.maxBytes))
    h.bytes -= h.undo.shift()!.bytes;
}

/**
 * Apply an edit: one undo step, or part of the open append transaction. Refused (`busy`) while a
 * replace transaction is open.
 */
export function applyDoc(
  h: DocHistory,
  ops: readonly DocOp[],
  label = DEFAULT_LABEL,
): DocEditResult {
  if (h.tx?.mode === 'replace') return busy('a drag is in progress');
  const r = applyCheckedDocOps(h.doc, ops, h.check);
  if (!r.ok) return r;
  if (r.ops.length === 0) return { ok: true, ops: [] };
  h.doc = r.doc;
  h.mergeTakeover = false;
  if (h.tx) {
    h.tx.ops.push(...r.ops);
    h.tx.inverse = [...r.inverse, ...h.tx.inverse];
  } else pushStep(h, makeStep(label, 'edit', r.ops, r.inverse));
  return { ok: true, ops: r.ops };
}

/** Open a transaction; false when one is open already. */
export function beginDocTx(h: DocHistory, mode: DocTxMode, label = DEFAULT_LABEL): boolean {
  if (h.tx) return false;
  h.tx = { mode, label, start: h.doc, ops: [], inverse: [] };
  return true;
}

/**
 * One drag move: replace the open replace transaction's change by `ops`, applied to the start
 * document. On failure the last valid state stays. The mirror ops undo the previous move and
 * apply this one.
 */
export function replaceDocTx(h: DocHistory, ops: readonly DocOp[]): DocEditResult {
  const tx = h.tx;
  if (tx?.mode !== 'replace') return busy('no drag is in progress');
  const { checkEdit } = h;
  const check: DocCheck | null = checkEdit ? (doc) => checkEdit(tx.start, doc) : h.check;
  const r = applyCheckedDocOps(tx.start, ops, check);
  if (!r.ok) return r;
  const mirror = [...tx.inverse, ...r.ops];
  tx.ops = r.ops;
  tx.inverse = r.inverse;
  h.doc = r.doc;
  h.mergeTakeover = false;
  return { ok: true, ops: mirror };
}

/**
 * Close the open transaction as one undo step (none when it changed nothing). A replace
 * transaction whose moves used `checkEdit` is checked once in full here; should that fail (the
 * two checks disagree: a bug), the start document is restored and this throws.
 */
export function commitDocTx(h: DocHistory): DocStep | null {
  const tx = h.tx;
  if (!tx) return null;
  h.tx = null;
  if (tx.ops.length === 0) {
    h.doc = tx.start;
    return null;
  }
  if (tx.mode === 'replace' && h.checkEdit && h.check) {
    const problems = h.check(h.doc);
    if (problems) {
      h.doc = tx.start;
      throw new Error(
        `doc history: the full check refuses a drag result the edit check accepted: ${problems[0]?.path} ${problems[0]?.message}`,
      );
    }
  }
  const step = makeStep(tx.label, 'edit', tx.ops, tx.inverse);
  pushStep(h, step);
  return step;
}

/** Drop the open transaction: the document is the start document again. Returns the mirror ops. */
export function cancelDocTx(h: DocHistory): DocOp[] {
  const tx = h.tx;
  if (!tx) return [];
  h.tx = null;
  h.doc = tx.start;
  return tx.inverse;
}

export const canUndoDoc = (h: DocHistory): boolean => h.undo.length > 0 && !h.tx;
export const canRedoDoc = (h: DocHistory): boolean => h.redo.length > 0 && !h.tx;

function replay(h: DocHistory, ops: DocOp[]): void {
  // Steps were checked when made and replay on the exact state they came from.
  const r = applyDocOps(h.doc, ops, { trusted: true });
  if (!r.ok) throw new Error(`doc history out of step: ${r.error.message}`);
  h.doc = r.doc;
  h.mergeTakeover = false;
}

/** Undo the newest step; returns the mirror ops, or null (nothing to undo / transaction open). */
export function undoDoc(h: DocHistory): DocOp[] | null {
  if (!canUndoDoc(h)) return null;
  const step = h.undo.pop()!;
  replay(h, step.inverse);
  h.redo.push(step);
  return step.inverse;
}

/** Redo the newest undone step; returns the mirror ops, or null. */
export function redoDoc(h: DocHistory): DocOp[] | null {
  if (!canRedoDoc(h)) return null;
  const step = h.redo.pop()!;
  replay(h, step.ops);
  h.undo.push(step);
  return step.ops;
}

/**
 * M4R: the document got another name, which it also says in its top-level `key`: `from` is `to` in
 * the document and in every step, so no undo or redo brings the old name back. No step is added.
 */
export function renameInDocHistory(h: DocHistory, key: string, from: string, to: string): void {
  const inDoc = <T>(doc: T): T =>
    typeof doc === 'object' &&
    doc !== null &&
    !Array.isArray(doc) &&
    (doc as Record<string, unknown>)[key] === from
      ? { ...doc, [key]: to }
      : doc;
  mapDocHistory(h, {
    doc: inDoc,
    op: (op) => {
      if (!('value' in op)) return op;
      if (op.path.length === 0) return { ...op, value: inDoc(op.value) };
      const own = op.path.length === 1 && op.path[0] === key && op.value === from;
      return own ? { ...op, value: to } : op;
    },
  });
}

/** One change made to the document and, the same way, to every op of its steps. */
export type DocHistoryMap = { doc: <T>(doc: T) => T; op: (op: DocOp) => DocOp };

/** M4U: `map` on the document, its undo and redo steps and an open transaction. No step is added. */
export function mapDocHistory(h: DocHistory, map: DocHistoryMap): void {
  const inOps = (ops: readonly DocOp[]): DocOp[] => ops.map(map.op);
  const inStep = (s: DocStep): DocStep => makeStep(s.label, s.kind, inOps(s.ops), inOps(s.inverse));
  h.doc = map.doc(h.doc);
  h.undo = h.undo.map(inStep);
  h.redo = h.redo.map(inStep);
  h.bytes = [...h.undo, ...h.redo].reduce((n, s) => n + s.bytes, 0);
  if (h.tx)
    h.tx = {
      ...h.tx,
      start: map.doc(h.tx.start),
      ops: inOps(h.tx.ops),
      inverse: inOps(h.tx.inverse),
    };
}

/**
 * Take over an outside change: `next` (owned, immutable: e.g. a freshly parsed file) replaces the
 * whole document as one step, merged with the previous step when that was a takeover too.
 * Refused while a transaction is open (the editor's version wins then, decision 0029 §2). A
 * `next` equal to the document is no step (`ops` = []).
 */
export function takeoverDoc(h: DocHistory, next: unknown, label = TAKEOVER_LABEL): DocEditResult {
  if (h.tx) return busy('a transaction is open');
  // G-R1 F8: an echo of the document (a watcher read racing a save) is no step
  if (jsonEqual(h.doc, next)) return { ok: true, ops: [] };
  const ops: DocOp[] = [{ op: 'set', path: [], value: next }];
  const r = applyCheckedDocOps(h.doc, ops, h.check, true);
  if (!r.ok) return r;
  const top = h.undo[h.undo.length - 1];
  if (h.mergeTakeover && top?.kind === 'takeover') {
    h.undo.pop();
    h.bytes -= top.bytes;
    pushStep(h, makeStep(top.label, 'takeover', r.ops, top.inverse));
  } else pushStep(h, makeStep(label, 'takeover', r.ops, r.inverse));
  h.doc = next;
  h.mergeTakeover = true;
  return { ok: true, ops: r.ops };
}
