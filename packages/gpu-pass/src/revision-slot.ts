/**
 * Revision bookkeeping for one pipeline slot (compute or render). Pure, no GPU.
 *
 * - `acceptRevision(slot, rev)` when an apply starts: only revisions newer than the latest
 *   accepted one are accepted. A newer accept drops any staged (not yet swapped)
 *   value, because only the latest revision may be swapped in.
 * - `stage(rev, value)` when the pipeline is ready: kept only if `rev` is still
 *   the latest; otherwise the late result is stale and dropped.
 * - `swap()` at the frame boundary: promotes the staged value to `current`.
 * - A failing latest revision is simply never staged: `current` (the last good
 *   pipeline) keeps rendering.
 * - `supersede(rev)` when a newer revision is issued upstream (before it is
 *   compiled): it becomes the latest even if it never reaches the engine (e.g. it
 *   fails in Naga), so an older in-flight build can no longer be swapped in. The
 *   superseding revision itself may still be `accept`ed once.
 */
export interface SlotEntry<T> {
  /** `null` for the engine's built-in initial pipeline. */
  revision: number | null;
  value: T;
}

export type RevisionSlot<T> = {
  latestAccepted: number;
  /** `latestAccepted` came from `supersede` and has not been `accept`ed yet. */
  latestOpen: boolean;
  staged: SlotEntry<T> | null;
  live: SlotEntry<T> | null;
};

export function createRevisionSlot<T>(): RevisionSlot<T> {
  return { latestAccepted: -Infinity, latestOpen: false, staged: null, live: null };
}

export function revisionSlotCurrent<T>(s: RevisionSlot<T>): SlotEntry<T> | null {
  return s.live;
}

export function revisionSlotLatest<T>(s: RevisionSlot<T>): number {
  return s.latestAccepted;
}

/** Install the initial pipeline directly (no revision, no frame boundary). */
export function setRevisionSlotInitial<T>(s: RevisionSlot<T>, value: T): void {
  s.live = { revision: null, value };
}

function takeStaged<T>(s: RevisionSlot<T>): SlotEntry<T> | null {
  const staged = s.staged;
  s.staged = null;
  return staged;
}

export function acceptRevision<T>(
  s: RevisionSlot<T>,
  revision: number,
): { accepted: boolean; dropped: SlotEntry<T> | null } {
  if (revision === s.latestAccepted && s.latestOpen) {
    // Superseded earlier; nothing older can be staged any more.
    s.latestOpen = false;
    return { accepted: true, dropped: null };
  }
  if (!(revision > s.latestAccepted)) return { accepted: false, dropped: null };
  s.latestAccepted = revision;
  s.latestOpen = false;
  return { accepted: true, dropped: takeStaged(s) };
}

/** Make `revision` the latest without starting a build; drops any staged older value. */
export function supersedeRevision<T>(
  s: RevisionSlot<T>,
  revision: number,
): { superseded: boolean; dropped: SlotEntry<T> | null } {
  if (!(revision > s.latestAccepted)) return { superseded: false, dropped: null };
  s.latestAccepted = revision;
  s.latestOpen = true;
  return { superseded: true, dropped: takeStaged(s) };
}

export function isLatestRevision<T>(s: RevisionSlot<T>, revision: number): boolean {
  return revision === s.latestAccepted;
}

/** Returns false (and keeps nothing) when `revision` is no longer the latest. */
export function stageRevision<T>(s: RevisionSlot<T>, revision: number, value: T): boolean {
  if (!isLatestRevision(s, revision)) return false;
  s.staged = { revision, value };
  return true;
}

/** Frame boundary: swap in the staged latest revision, if any. */
export function swapRevisionSlot<T>(s: RevisionSlot<T>): SlotEntry<T> | null {
  const staged = s.staged;
  if (!staged) return null;
  s.staged = null;
  s.live = staged;
  return staged;
}

/**
 * Device recovery: the live pipeline was rebuilt from the same source on a new device. Keeps the
 * live revision (stats / diagnostics stay truthful), drops a staged value (it belongs to the old
 * device; its build was cancelled with it). Revision counters are untouched.
 */
export function replaceRevisionSlotLive<T>(s: RevisionSlot<T>, value: T): SlotEntry<T> | null {
  const dropped = takeStaged(s);
  s.live = { revision: s.live?.revision ?? null, value };
  return dropped;
}

/** Drop everything (dispose); returns the staged entry, if any. */
export function clearRevisionSlot<T>(s: RevisionSlot<T>): SlotEntry<T> | null {
  const staged = s.staged;
  s.staged = null;
  s.live = null;
  return staged;
}
