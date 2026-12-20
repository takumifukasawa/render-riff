/**
 * Per-target revision gating. `issue(target)` hands out strictly increasing
 * revisions; `accept(target, revision)` is true only for the latest issued one,
 * so results/diagnostics from superseded compiles are dropped no matter in
 * which order they come back. Pure TS: used by the renderer-side client.
 */
export type RevisionGate = {
  readonly latest: Map<string, number>;
};

export function createRevisionGate(): RevisionGate {
  const self: RevisionGate = {
    latest: new Map<string, number>(),
  };
  return self;
}

/** Issue the next revision for `target` (the first one is 1). */
export function issueRevisionGate(self: RevisionGate, target: string): number {
  const next = (self.latest.get(target) ?? 0) + 1;
  self.latest.set(target, next);
  return next;
}

/** True iff `revision` is the latest issued for `target`. */
export function acceptRevisionGate(self: RevisionGate, target: string, revision: number): boolean {
  return self.latest.get(target) === revision;
}

/** Latest issued revision, or 0 when none. */
export function currentRevisionGate(self: RevisionGate, target: string): number {
  return self.latest.get(target) ?? 0;
}
