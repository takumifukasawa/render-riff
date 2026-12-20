/**
 * Atomic multi-pipeline swap (decision 0011 #15): one edit that needs several pipelines (e.g. a
 * compute step and the render shader that draws its output) must go live on the SAME frame, never
 * half applied. A group stages every member in one synchronous call and swaps every member in one
 * synchronous call, so no frame boundary can fall between two members. Pure, no GPU.
 *
 * Members stay ordinary `RevisionSlot`s (single-pipeline applies keep working on them); the group
 * only adds the all-or-nothing `accept` / `stageAll` / `swapAll`:
 * - `accept(rev)`: every member accepts or none does (a member that already saw a newer revision
 *   rejects the whole group edit, and nothing is changed).
 * - `stageAll(rev, values)`: kept only if `rev` is still the latest of EVERY member; otherwise
 *   nothing is staged (a late result is stale as a whole).
 * - `swapAll()`: promotes every staged member together; members without a staged value are left.
 *   A group stage always stages all members, so a group edit is never partially visible.
 */
import {
  type RevisionSlot,
  type SlotEntry,
  revisionSlotLatest,
  isLatestRevision,
  acceptRevision,
  supersedeRevision,
  stageRevision,
  swapRevisionSlot,
} from './revision-slot';

export type GroupSlots<K extends string> = { readonly [P in K]: RevisionSlot<unknown> };

export interface RevisionGroup<K extends string> {
  readonly slots: GroupSlots<K>;
  accept(revision: number): { accepted: boolean; dropped: Partial<Record<K, SlotEntry<unknown>>> };
  supersede(revision: number): {
    superseded: boolean;
    dropped: Partial<Record<K, SlotEntry<unknown>>>;
  };
  isLatest(revision: number): boolean;
  stageAll(revision: number, values: { readonly [P in K]: unknown }): boolean;
  swapAll(): Partial<Record<K, SlotEntry<unknown>>>;
}

export function createRevisionGroup<K extends string>(slots: GroupSlots<K>): RevisionGroup<K> {
  const keys = Object.keys(slots) as K[];
  return {
    slots,
    accept(revision) {
      const dropped: Partial<Record<K, SlotEntry<unknown>>> = {};
      // Check first: accepting only some members would leave the group half moved.
      if (
        !keys.every(
          (k) => revision > revisionSlotLatest(slots[k]) || isLatestRevision(slots[k], revision),
        )
      )
        return { accepted: false, dropped };
      for (const k of keys) {
        const r = acceptRevision(slots[k], revision);
        if (!r.accepted) return { accepted: false, dropped }; // unreachable after the check
        if (r.dropped) dropped[k] = r.dropped;
      }
      return { accepted: true, dropped };
    },
    supersede(revision) {
      const dropped: Partial<Record<K, SlotEntry<unknown>>> = {};
      if (!keys.every((k) => revision > revisionSlotLatest(slots[k])))
        return { superseded: false, dropped };
      for (const k of keys) {
        const r = supersedeRevision(slots[k], revision);
        if (r.dropped) dropped[k] = r.dropped;
      }
      return { superseded: true, dropped };
    },
    isLatest: (revision) => keys.every((k) => isLatestRevision(slots[k], revision)),
    stageAll(revision, values) {
      if (!keys.every((k) => isLatestRevision(slots[k], revision))) return false;
      for (const k of keys) stageRevision(slots[k], revision, values[k]);
      return true;
    },
    swapAll() {
      const out: Partial<Record<K, SlotEntry<unknown>>> = {};
      for (const k of keys) {
        const e = swapRevisionSlot(slots[k]);
        if (e) out[k] = e;
      }
      return out;
    },
  };
}
