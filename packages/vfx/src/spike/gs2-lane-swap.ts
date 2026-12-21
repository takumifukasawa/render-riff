/**
 * **G-S2 spike** (decision 0043 "G-S2 result"; not used by the app): rebuilding a whole VFX lane
 * off the frame path and swapping it in at a frame boundary by revision.
 *
 * Pure parts (no GPU): which particles survive a rebuild (`keepParticlesGs2`), carrying the live
 * param values by `<module id>.<param>` (`carryParamsGs2`), and the revision bookkeeping of the
 * swap (`createLaneSwapGs2` on top of @render-riff/gpu-pass's RevisionSlot: latest wins, a failed
 * build never reaches the slot so the previous lane keeps running). The GPU side (async pipelines,
 * pool adoption) is `createLaneGpuAsync` in ../gpu/lane-gpu.ts; the probe is
 * apps/desktop/src/renderer/src/host/vfx-lane-swap-probe.ts.
 */
import {
  acceptRevision,
  createRevisionSlot,
  isLatestRevision,
  revisionSlotCurrent,
  setRevisionSlotInitial,
  stageRevision,
  swapRevisionSlot,
  type RevisionSlot,
} from '@render-riff/gpu-pass';
import type { ResolvedEffect, ResolvedNode } from '../schema';

const nodesOf = (e: ResolvedEffect): ResolvedNode[] => [
  e.spawn,
  ...e.initialize,
  ...e.update,
  e.output,
];

/** Output params whose change resets the particles (decision 0043 P6 / f4-node-graph.md P6). */
const RESET_PARAMS: Record<string, readonly string[]> = {
  OutputStrip: ['stripCount', 'points', 'eventCapacity'],
  OutputMesh: ['mesh'],
  OutputQuad: ['blend'],
};

/**
 * Can the new lane adopt the old lane's particle pool (particles, dead / alive lists, counters,
 * draw args)? The P6 rule: same capacity, same render kind (output block), and the same Trails
 * `stripCount / points / eventCapacity`, `OutputMesh.mesh`, `OutputQuad.blend`.
 */
export function keepParticlesGs2(
  from: ResolvedEffect,
  to: ResolvedEffect,
): { keep: true } | { keep: false; reason: string } {
  if (from.def.capacity !== to.def.capacity)
    return { keep: false, reason: `capacity ${from.def.capacity} -> ${to.def.capacity}` };
  const a = from.output;
  const b = to.output;
  if (a.block.id !== b.block.id)
    return { keep: false, reason: `render ${a.block.id} -> ${b.block.id}` };
  for (const p of RESET_PARAMS[a.block.id] ?? [])
    if (a.raw[p] !== b.raw[p])
      return {
        keep: false,
        reason: `${a.block.id}.${p} ${String(a.raw[p])} -> ${String(b.raw[p])}`,
      };
  return { keep: true };
}

/**
 * Copy the live values of `from` (its `paramValues`, which the param registry edits) into `to`
 * for every `<module id>.<param>` both have; slots may differ. Returns the carried ids.
 */
export function carryParamsGs2(from: ResolvedEffect, to: ResolvedEffect): string[] {
  const old = new Map<string, number>();
  for (const n of nodesOf(from))
    for (const [p, s] of Object.entries(n.slots)) old.set(`${n.id}.${p}`, s);
  const carried: string[] = [];
  for (const n of nodesOf(to))
    for (const [p, s] of Object.entries(n.slots)) {
      const id = `${n.id}.${p}`;
      const src = old.get(id);
      if (src === undefined) continue;
      to.paramValues[s] = from.paramValues[src]!;
      carried.push(id);
    }
  return carried;
}

/** Outcome of one requested rebuild. */
export type LaneSwapOutcomeGs2 =
  | { revision: number; status: 'staged' }
  | { revision: number; status: 'stale' }
  | { revision: number; status: 'failed'; error: string };

export type LaneSwapGs2<L> = {
  slot: RevisionSlot<L>;
  /** The last failed revision's error (the previous lane keeps running); cleared by a swap. */
  error: { revision: number; message: string } | null;
};

export function createLaneSwapGs2<L>(initial: L): LaneSwapGs2<L> {
  const slot = createRevisionSlot<L>();
  setRevisionSlotInitial(slot, initial);
  return { slot, error: null };
}

export function currentLaneSwapGs2<L>(self: LaneSwapGs2<L>): L {
  return revisionSlotCurrent(self.slot)!.value;
}

/**
 * Start building revision `revision` (off the frame path). A lane that finishes after a newer
 * request is stale and goes to `discard`; so does a staged lane a newer one replaces. A build
 * that throws is `failed`: nothing is staged and the current lane stays.
 */
export async function requestLaneSwapGs2<L>(
  self: LaneSwapGs2<L>,
  revision: number,
  build: () => Promise<L>,
  discard: (lane: L) => void,
): Promise<LaneSwapOutcomeGs2> {
  const { accepted, dropped } = acceptRevision(self.slot, revision);
  if (!accepted) return { revision, status: 'stale' };
  if (dropped) discard(dropped.value);
  let lane: L;
  try {
    lane = await build();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (isLatestRevision(self.slot, revision)) self.error = { revision, message };
    return { revision, status: 'failed', error: message };
  }
  if (!stageRevision(self.slot, revision, lane)) {
    discard(lane);
    return { revision, status: 'stale' };
  }
  return { revision, status: 'staged' };
}

/**
 * Frame boundary (before the frame's compute): promote the staged lane. Returns the lane that
 * stopped being current (the caller retires it once the GPU is done with it) or null.
 */
export function frameLaneSwapGs2<L>(self: LaneSwapGs2<L>): { current: L; retired: L | null } {
  const before = revisionSlotCurrent(self.slot)!.value;
  const swapped = swapRevisionSlot(self.slot);
  if (swapped) self.error = null;
  return { current: swapped ? swapped.value : before, retired: swapped ? before : null };
}
