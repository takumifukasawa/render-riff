/**
 * Revision bookkeeping for one pipeline slot (compute or render). Pure, no GPU.
 *
 * - `accept(rev)` when an apply starts: only revisions newer than the latest
 *   accepted one are accepted. A newer accept drops any staged (not yet swapped)
 *   value, because only the latest revision may be swapped in.
 * - `stage(rev, value)` when the pipeline is ready: kept only if `rev` is still
 *   the latest; otherwise the late result is stale and dropped.
 * - `swap()` at the frame boundary: promotes the staged value to `current`.
 * - A failing latest revision is simply never staged: `current` (the last good
 *   pipeline) keeps rendering.
 */
export interface SlotEntry<T> {
  /** `null` for the engine's built-in initial pipeline. */
  revision: number | null;
  value: T;
}

export class RevisionSlot<T> {
  private latestAccepted = -Infinity;
  private staged: SlotEntry<T> | null = null;
  private live: SlotEntry<T> | null = null;

  get current(): SlotEntry<T> | null {
    return this.live;
  }

  get latest(): number {
    return this.latestAccepted;
  }

  /** Install the initial pipeline directly (no revision, no frame boundary). */
  setInitial(value: T): void {
    this.live = { revision: null, value };
  }

  accept(revision: number): { accepted: boolean; dropped: SlotEntry<T> | null } {
    if (!(revision > this.latestAccepted)) return { accepted: false, dropped: null };
    this.latestAccepted = revision;
    const dropped = this.staged;
    this.staged = null;
    return { accepted: true, dropped };
  }

  isLatest(revision: number): boolean {
    return revision === this.latestAccepted;
  }

  /** Returns false (and keeps nothing) when `revision` is no longer the latest. */
  stage(revision: number, value: T): boolean {
    if (!this.isLatest(revision)) return false;
    this.staged = { revision, value };
    return true;
  }

  /** Frame boundary: swap in the staged latest revision, if any. */
  swap(): SlotEntry<T> | null {
    const s = this.staged;
    if (!s) return null;
    this.staged = null;
    this.live = s;
    return s;
  }

  /** Drop everything (dispose); returns the staged entry, if any. */
  clear(): SlotEntry<T> | null {
    const s = this.staged;
    this.staged = null;
    this.live = null;
    return s;
  }
}
