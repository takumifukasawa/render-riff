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

export class RevisionSlot<T> {
  private latestAccepted = -Infinity;
  /** `latestAccepted` came from `supersede` and has not been `accept`ed yet. */
  private latestOpen = false;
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
    if (revision === this.latestAccepted && this.latestOpen) {
      // Superseded earlier; nothing older can be staged any more.
      this.latestOpen = false;
      return { accepted: true, dropped: null };
    }
    if (!(revision > this.latestAccepted)) return { accepted: false, dropped: null };
    this.latestAccepted = revision;
    this.latestOpen = false;
    return { accepted: true, dropped: this.takeStaged() };
  }

  /** Make `revision` the latest without starting a build; drops any staged older value. */
  supersede(revision: number): { superseded: boolean; dropped: SlotEntry<T> | null } {
    if (!(revision > this.latestAccepted)) return { superseded: false, dropped: null };
    this.latestAccepted = revision;
    this.latestOpen = true;
    return { superseded: true, dropped: this.takeStaged() };
  }

  private takeStaged(): SlotEntry<T> | null {
    const s = this.staged;
    this.staged = null;
    return s;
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

  /**
   * Device recovery: the live pipeline was rebuilt from the same source on a new device. Keeps the
   * live revision (stats / diagnostics stay truthful), drops a staged value (it belongs to the old
   * device; its build was cancelled with it). Revision counters are untouched.
   */
  replaceLive(value: T): SlotEntry<T> | null {
    const dropped = this.takeStaged();
    this.live = { revision: this.live?.revision ?? null, value };
    return dropped;
  }

  /** Drop everything (dispose); returns the staged entry, if any. */
  clear(): SlotEntry<T> | null {
    const s = this.staged;
    this.staged = null;
    this.live = null;
    return s;
  }
}
