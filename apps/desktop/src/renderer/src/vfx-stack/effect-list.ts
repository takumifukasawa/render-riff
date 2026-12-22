/**
 * The VFX panel header's effect list (G3-4a): `vfx.list` through `vfx.call`, fetched while the
 * panel is shown and the output linked, again on every `vfx.changed` (any effect: a copy of a
 * built-in or a new file changes the list) and when the panel asks (`refreshVfxEffectList`).
 * Hidden, closed or unlinked: no request and no subscription. Kept beside the stack store (not in
 * it) so the store's request sequence stays the one G3-3 tests. G3-6: the list empties when the
 * link drops (the Inspector's Particles Effect row falls back to its read-only lane), and the
 * Inspector has its own list (`getInspectorVfxEffectList`, shown = the Inspector is shown).
 */
import { useSyncExternalStore } from 'react';
import type { VfxListEntry } from '../../../shared/api/methods-vfx';
import type { VfxStackDeps, VfxStackIo } from './store';

export type VfxEffectList = {
  effects: readonly VfxListEntry[];
  readonly listeners: Set<() => void>;
  readonly io: Pick<VfxStackIo, 'call'>;
  shown: boolean;
  linked: boolean;
  /** Answers of an older request are dropped. */
  seq: number;
  requests: number;
};

export function createVfxEffectList(io: Pick<VfxStackIo, 'call'>): VfxEffectList {
  return {
    effects: [],
    listeners: new Set(),
    io,
    shown: false,
    linked: false,
    seq: 0,
    requests: 0,
  };
}

function setEffects(l: VfxEffectList, effects: readonly VfxListEntry[]): void {
  l.effects = effects;
  for (const cb of [...l.listeners]) cb();
}

/** Fetch `vfx.list` now (nothing while hidden or unlinked). */
export async function refreshVfxEffectList(l: VfxEffectList): Promise<void> {
  if (!l.shown || !l.linked) return;
  const seq = ++l.seq;
  l.requests++;
  try {
    const r = await l.io.call({ method: 'list', params: {} });
    if (seq !== l.seq || !r.ok) return;
    setEffects(l, (r.result as { effects: VfxListEntry[] }).effects);
  } catch {
    // the link dropped: the next link refetches
  }
}

/** Follow presence, link and `vfx.changed` (the stack store's deps). Returns the disconnect. */
export function connectVfxEffectList(l: VfxEffectList, deps: VfxStackDeps): () => void {
  let offChanged: (() => void) | null = null;
  const follow = () => {
    l.shown = deps.isShown();
    if (l.shown && !offChanged) {
      offChanged = deps.subscribeChanged(() => void refreshVfxEffectList(l));
      void refreshVfxEffectList(l);
    } else if (!l.shown && offChanged) {
      offChanged();
      offChanged = null;
    }
  };
  const offShown = deps.subscribeShown(follow);
  follow();
  const offLink = deps.subscribeLink((up) => {
    l.linked = up;
    l.seq++;
    if (up) void refreshVfxEffectList(l);
    else if (l.effects.length > 0) setEffects(l, []);
  });
  return () => {
    offShown();
    offLink();
    offChanged?.();
    offChanged = null;
    l.shown = false;
  };
}

export function useVfxEffectList(l: VfxEffectList): readonly VfxListEntry[] {
  return useSyncExternalStore(
    (cb) => {
      l.listeners.add(cb);
      return () => void l.listeners.delete(cb);
    },
    () => l.effects,
  );
}

let pageList: VfxEffectList | null = null;

export function getVfxEffectList(io: Pick<VfxStackIo, 'call'>): VfxEffectList {
  pageList ??= createVfxEffectList(io);
  return pageList;
}

let inspectorList: { list: VfxEffectList; users: number; off: (() => void) | null } | null = null;

/** G3-6: the Inspector's own list (its Particles Effect row), apart from the VFX panel's. */
export function getInspectorVfxEffectList(io: Pick<VfxStackIo, 'call'>): VfxEffectList {
  inspectorList ??= { list: createVfxEffectList(io), users: 0, off: null };
  return inspectorList.list;
}

/**
 * Connect the Inspector's list while at least one row uses it (rows mount and unmount with the
 * selection). Returns the release.
 */
export function connectInspectorVfxEffectList(
  l: VfxEffectList,
  deps: () => VfxStackDeps,
): () => void {
  const held = inspectorList?.list === l ? inspectorList : null;
  if (!held) return connectVfxEffectList(l, deps());
  if (held.users++ === 0) held.off = connectVfxEffectList(l, deps());
  return () => {
    if (--held.users === 0) {
      held.off?.();
      held.off = null;
    }
  };
}

export function resetVfxEffectListForTest(): void {
  pageList = null;
  inspectorList = null;
}
