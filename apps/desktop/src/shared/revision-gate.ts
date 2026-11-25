/**
 * Per-target revision gating. `issue(target)` hands out strictly increasing
 * revisions; `accept(target, revision)` is true only for the latest issued one,
 * so results/diagnostics from superseded compiles are dropped no matter in
 * which order they come back. Pure TS: used by the renderer-side client.
 */
export class RevisionGate {
  private readonly latest = new Map<string, number>();

  /** Issue the next revision for `target` (the first one is 1). */
  issue(target: string): number {
    const next = (this.latest.get(target) ?? 0) + 1;
    this.latest.set(target, next);
    return next;
  }

  /** True iff `revision` is the latest issued for `target`. */
  accept(target: string, revision: number): boolean {
    return this.latest.get(target) === revision;
  }

  /** Latest issued revision, or 0 when none. */
  current(target: string): number {
    return this.latest.get(target) ?? 0;
  }
}
