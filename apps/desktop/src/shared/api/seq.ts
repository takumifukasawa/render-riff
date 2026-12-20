/**
 * Scene revision numbers (`seq`) and their editor-session epoch (R703, review F7 C2).
 *
 * The editor page counts revisions from a per-page base, `epoch * SEQ_SPAN`; `epoch` is the page's
 * boot time in 100 ms steps (`newSeqBase`). A reload of the editor starts a new, higher epoch, so a
 * `seq` of the old page is never satisfied by (nor satisfies) a revision of the new document:
 * `afterSeqState` tells `stale` instead of leaving the caller to time out. Base 0 (tests, no
 * epoch) keeps small numbers. Pure TS.
 */

/** Revisions per epoch (2^20); epoch * span stays below 2^53 for ~27 years from `SEQ_EPOCH_ORIGIN`. */
export const SEQ_SPAN = 1_048_576;

/** One epoch step: a reload takes far longer, so two page boots never share an epoch. */
export const SEQ_EPOCH_MS = 100;

/** 2026-01-01T00:00:00Z in ms: epochs count `SEQ_EPOCH_MS` steps from here. */
export const SEQ_EPOCH_ORIGIN = 1_767_225_600_000;

/** The first seq of a page booted at `nowMs` (the first revision is base + 1). */
export function newSeqBase(nowMs: number = Date.now()): number {
  return Math.max(1, Math.floor((nowMs - SEQ_EPOCH_ORIGIN) / SEQ_EPOCH_MS)) * SEQ_SPAN;
}

export const seqEpoch = (seq: number): number => Math.floor(seq / SEQ_SPAN);

/**
 * Where `afterSeq` stands against the revision the output applied last (null: none yet):
 * `ready` (applied), `wait` (not yet), `stale` (it belongs to an older editor session than the
 * applied document: it can never be reached). `afterSeq` 0 means "any revision".
 */
export function afterSeqState(after: number, applied: number | null): 'ready' | 'wait' | 'stale' {
  if (applied === null) return 'wait';
  if (after > 0 && seqEpoch(after) < seqEpoch(applied)) return 'stale';
  return applied >= after ? 'ready' : 'wait';
}
