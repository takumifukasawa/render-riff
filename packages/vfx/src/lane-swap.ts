/**
 * Rebuilding a VFX lane off the frame path and swapping it in at a frame boundary by revision
 * (G1a; decision 0043 "G-S2 result"). Pure, no GPU: which particles survive a rebuild
 * (`keepParticlesLane`) and the revision bookkeeping of the swap (`LaneSwap` on top of
 * @render-riff/gpu-pass's RevisionSlot: latest wins, a failed build never reaches the slot so the
 * previous lane keeps running). The GPU side is `createLaneGpuAsync` (gpu/lane-gpu.ts); the layer
 * wiring is `rebuildLaneVfxLayer` (vfx-layer.ts).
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
import type { ResolvedEffect } from './schema';

/**
 * Render params whose change resets the particles: the Trails strip pool is sized by them.
 * `OutputQuad.blend` / `OutputMesh.mesh` only change the draw pipelines and keep the particles
 * (decision 0043, user decision 2026-12-21).
 */
const RESET_PARAMS: Record<string, readonly string[]> = {
  OutputStrip: ['stripCount', 'points', 'eventCapacity'],
};

export type KeepParticles = { keep: true } | { keep: false; reason: string };

/**
 * Can the new lane adopt the old lane's particle pool (particles, dead / alive lists, counters,
 * draw args)? Same capacity, same render kind (render module block) and, for Trails, the same
 * `stripCount / points / eventCapacity`.
 */
export function keepParticlesLane(from: ResolvedEffect, to: ResolvedEffect): KeepParticles {
  if (from.def.capacity !== to.def.capacity)
    return { keep: false, reason: `capacity ${from.def.capacity} -> ${to.def.capacity}` };
  const a = from.render;
  const b = to.render;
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

/** Outcome of one requested rebuild (before the frame boundary swaps it in). */
export type LaneSwapOutcome =
  | { revision: number; status: 'staged' }
  | { revision: number; status: 'stale' }
  | { revision: number; status: 'failed'; error: unknown };

export type LaneSwap<L> = {
  slot: RevisionSlot<L>;
  /** The last failed revision's error (the previous lane keeps running); cleared by a swap. */
  error: { revision: number; error: unknown } | null;
};

export function createLaneSwap<L>(initial: L): LaneSwap<L> {
  const slot = createRevisionSlot<L>();
  setRevisionSlotInitial(slot, initial);
  return { slot, error: null };
}

export function currentLaneSwap<L>(self: LaneSwap<L>): L {
  return revisionSlotCurrent(self.slot)!.value;
}

/** The staged lane, if any (built, waiting for the frame boundary). */
export function stagedLaneSwap<L>(self: LaneSwap<L>): L | null {
  return self.slot.staged?.value ?? null;
}

/**
 * Start building revision `revision` (off the frame path). A lane that finishes after a newer
 * request is stale and goes to `discard`; so does a staged lane a newer one replaces. A build
 * that throws is `failed`: nothing is staged and the current lane stays.
 */
export async function requestLaneSwap<L>(
  self: LaneSwap<L>,
  revision: number,
  build: () => Promise<L>,
  discard: (lane: L) => void,
): Promise<LaneSwapOutcome> {
  const { accepted, dropped } = acceptRevision(self.slot, revision);
  if (!accepted) return { revision, status: 'stale' };
  if (dropped) discard(dropped.value);
  let lane: L;
  try {
    lane = await build();
  } catch (error) {
    if (isLatestRevision(self.slot, revision)) self.error = { revision, error };
    return { revision, status: 'failed', error };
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
export function frameLaneSwap<L>(self: LaneSwap<L>): { current: L; retired: L | null } {
  const before = revisionSlotCurrent(self.slot)!.value;
  const swapped = swapRevisionSlot(self.slot);
  if (swapped) self.error = null;
  return { current: swapped ? swapped.value : before, retired: swapped ? before : null };
}
