/**
 * Timeline panel editing, selection (TB7b, decision 0029 §7). What a press on the lanes selects
 * and which drag it starts; the marquee; the keys drawn as selected. Plain data + functions, no
 * React / DOM.
 *
 * Rules (UE Sequencer-like):
 * - A plain press on a key / clip that is not selected selects it alone; on one already selected
 *   it keeps the selection, so the drag moves every selected key.
 * - Shift adds to the selection; Cmd (Ctrl on Windows / Linux) toggles. A toggle that removes the
 *   pressed item starts no drag.
 * - A press on an empty lane starts a marquee: plain replaces the selection with the keys inside,
 *   Shift adds them, Cmd toggles them.
 * - A key on a collapsed row stands for every key of the row at that tick: pressing it
 *   selects them all.
 * Keys and clips are selected apart: a plain key press drops the selected clips and vice versa.
 */
import { timelineTicksOf, type TimelineAsset } from '@render-riff/timeline';
import type { GestureSpec } from './gesture';
import {
  findClip,
  keyRefFromRowKey,
  keyRefId,
  resolveKeyRefs,
  type ClipRef,
  type KeyRef,
} from './gesture-refs';
import type { FlatRow, HitResult, RowKey, Viewport } from './view-model';
import { xToTick } from './view-model';
import { currentMarkerRef, isMarkerRef, MARKER_CURVE, markerRef } from './marker-edit';

export type PanelSelection = {
  readonly keys: readonly KeyRef[];
  readonly clips: readonly ClipRef[];
};

export const EMPTY_SELECTION: PanelSelection = Object.freeze({ keys: [], clips: [] });

/** `toggle`: Cmd on macOS, Ctrl elsewhere. */
export type SelectMods = {
  readonly shift: boolean;
  readonly toggle: boolean;
  /** UX5: Alt on a clip edge pulls that side's ease instead of resizing. */
  readonly alt?: boolean;
};

export const NO_MODS: SelectMods = { shift: false, toggle: false };

export function selectMods(
  e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey?: boolean },
  mac: boolean,
): SelectMods {
  return {
    shift: e.shiftKey,
    toggle: mac ? e.metaKey : e.ctrlKey,
    ...(e.altKey ? { alt: true } : {}),
  };
}

const clipId = (c: ClipRef): string => `${c.trackId}/${c.clipId}`;
const hasKey = (list: readonly KeyRef[], r: KeyRef): boolean => {
  const id = keyRefId(r);
  return list.some((x) => keyRefId(x) === id);
};
const hasClip = (list: readonly ClipRef[], c: ClipRef): boolean =>
  list.some((x) => clipId(x) === clipId(c));

function unionKeys(a: readonly KeyRef[], b: readonly KeyRef[]): KeyRef[] {
  const seen = new Set(a.map(keyRefId));
  const out = [...a];
  for (const r of b) {
    if (seen.has(keyRefId(r))) continue;
    seen.add(keyRefId(r));
    out.push(r);
  }
  return out;
}

/** The keys a press on `key` of `row` means (a summary row: every key of the row at that tick). */
export function keyRefsAt(asset: TimelineAsset, fr: FlatRow, key: RowKey): KeyRef[] {
  const keys = fr.hasChildren ? fr.row.keys.filter((k) => k.tick === key.tick) : [key];
  const out: KeyRef[] = [];
  for (const k of keys) {
    const r = rowKeyRef(asset, k);
    if (r) out.push(r);
  }
  return out;
}

/** CA7: the selection ref of a drawn key or event marker (`marker-edit.ts` `markerRef`). */
export function rowKeyRef(asset: TimelineAsset, k: RowKey): KeyRef | null {
  if (k.kind === 'marker')
    return k.markerId === undefined ? null : markerRef(k.trackId, { id: k.markerId, tick: k.tick });
  return keyRefFromRowKey(asset, k);
}

/** Press on keys: the next selection, and whether the pressed keys are selected afterwards. */
export function pressKeys(
  sel: PanelSelection,
  refs: readonly KeyRef[],
  mods: SelectMods,
): { selection: PanelSelection; selected: boolean } {
  const all = refs.length > 0 && refs.every((r) => hasKey(sel.keys, r));
  if (mods.toggle) {
    if (all) {
      const drop = new Set(refs.map(keyRefId));
      return {
        selection: { keys: sel.keys.filter((r) => !drop.has(keyRefId(r))), clips: sel.clips },
        selected: false,
      };
    }
    return { selection: { keys: unionKeys(sel.keys, refs), clips: sel.clips }, selected: true };
  }
  if (mods.shift)
    return { selection: { keys: unionKeys(sel.keys, refs), clips: sel.clips }, selected: true };
  if (all && sel.clips.length === 0) return { selection: sel, selected: true };
  return { selection: { keys: [...refs], clips: [] }, selected: true };
}

/** Press on a clip (body, edge or ease handle). */
export function pressClip(
  sel: PanelSelection,
  clip: ClipRef,
  mods: SelectMods,
): { selection: PanelSelection; selected: boolean } {
  const on = hasClip(sel.clips, clip);
  if (mods.toggle && on)
    return {
      selection: { keys: sel.keys, clips: sel.clips.filter((c) => clipId(c) !== clipId(clip)) },
      selected: false,
    };
  if (mods.toggle || mods.shift)
    return {
      selection: { keys: sel.keys, clips: on ? sel.clips : [...sel.clips, clip] },
      selected: true,
    };
  if (on && sel.keys.length === 0) return { selection: sel, selected: true };
  return { selection: { keys: [], clips: [clip] }, selected: true };
}

/** What a press on the lanes does. */
export type PressPlan =
  /** Select, then drag with `spec` (the selection the gesture moves is `selection.keys`). */
  | { kind: 'drag'; spec: GestureSpec; selection: PanelSelection; label: string }
  /** Select only (a toggle that removed the pressed item, an event marker). */
  | { kind: 'select'; selection: PanelSelection }
  /** A marquee from the press point; `base` is the selection it adds to / toggles in. */
  | { kind: 'marquee'; base: PanelSelection };

export function planPress(
  asset: TimelineAsset,
  hit: HitResult,
  sel: PanelSelection,
  mods: SelectMods,
): PressPlan {
  switch (hit.kind) {
    case 'key': {
      const refs = keyRefsAt(asset, hit.row, hit.key);
      if (refs.length === 0) return { kind: 'select', selection: sel };
      const r = pressKeys(sel, refs, mods);
      if (!r.selected) return { kind: 'select', selection: r.selection };
      return {
        kind: 'drag',
        spec: { kind: 'key-move', anchor: refs[0]! },
        selection: r.selection,
        label: refs.every(isMarkerRef) ? 'Move markers' : 'Move keys',
      };
    }
    case 'ease-handle':
    case 'clip-edge':
    case 'clip-body': {
      const ref: ClipRef = { trackId: hit.clip.trackId, clipId: hit.clip.id };
      const r = pressClip(sel, ref, mods);
      if (!r.selected) return { kind: 'select', selection: r.selection };
      // UX5: Alt+drag on an edge pulls that side's ease (from 0 too); activation clips have none
      const easeEdge =
        hit.kind === 'clip-edge' &&
        mods.alt === true &&
        findClip(asset, ref)?.track.kind !== 'activation';
      const spec: GestureSpec =
        hit.kind === 'ease-handle'
          ? { kind: 'ease', clip: ref, side: hit.side }
          : hit.kind === 'clip-edge'
            ? easeEdge
              ? { kind: 'ease', clip: ref, side: hit.side === 'start' ? 'in' : 'out' }
              : { kind: 'clip-resize', clip: ref, side: hit.side }
            : { kind: 'clip-move', clip: ref };
      const label =
        hit.kind === 'ease-handle' || easeEdge
          ? 'Clip ease'
          : hit.kind === 'clip-edge'
            ? 'Resize clip'
            : 'Move clip';
      return { kind: 'drag', spec, selection: r.selection, label };
    }
    case 'empty':
      return { kind: 'marquee', base: mods.shift || mods.toggle ? sel : EMPTY_SELECTION };
  }
}

/** A rectangle in lane coordinates (x from the lane's left edge, y from the first row's top). */
export type LaneRect = { x0: number; y0: number; x1: number; y1: number };

/** The keys drawn inside `rect` (rows that draw keys: leaves and collapsed rows). */
export function keysInRect(
  asset: TimelineAsset,
  rows: readonly FlatRow[],
  viewport: Viewport,
  rowHeight: number,
  rect: LaneRect,
): KeyRef[] {
  const x0 = Math.min(rect.x0, rect.x1);
  const x1 = Math.max(rect.x0, rect.x1);
  const y0 = Math.min(rect.y0, rect.y1);
  const y1 = Math.max(rect.y0, rect.y1);
  const t0 = xToTick(viewport, x0);
  const t1 = xToTick(viewport, x1);
  const first = Math.max(0, Math.floor(y0 / rowHeight));
  const last = Math.min(rows.length - 1, Math.floor(y1 / rowHeight));
  const out: KeyRef[] = [];
  const seen = new Set<string>();
  for (let i = first; i <= last; i++) {
    const fr = rows[i]!;
    if (!fr.hitKeys) continue;
    for (const k of fr.row.keys) {
      if (k.tick < t0 || k.tick > t1) continue;
      const r = rowKeyRef(asset, k);
      if (!r || seen.has(keyRefId(r))) continue;
      seen.add(keyRefId(r));
      out.push(r);
    }
  }
  return out;
}

/** The selection after a marquee over `refs`. */
export function marqueeSelection(
  base: PanelSelection,
  refs: readonly KeyRef[],
  mods: SelectMods,
): PanelSelection {
  if (mods.toggle) {
    const inBase = new Set(base.keys.map(keyRefId));
    const hit = new Set(refs.map(keyRefId));
    return {
      keys: [
        ...base.keys.filter((r) => !hit.has(keyRefId(r))),
        ...refs.filter((r) => !inBase.has(keyRefId(r))),
      ],
      clips: base.clips,
    };
  }
  if (mods.shift) return { keys: unionKeys(base.keys, refs), clips: base.clips };
  return { keys: [...refs], clips: [] };
}

/**
 * The selection kept after the document changed (undo, apply, takeover): keys whose tick still
 * exists and clips that still exist (0029 §7). Returns `sel` itself when nothing dropped.
 */
export function pruneSelection(asset: TimelineAsset, sel: PanelSelection): PanelSelection {
  const keys = resolveKeyRefs(asset, sel.keys);
  const clips = sel.clips.filter((c) => findClip(asset, c));
  if (
    keys.length === sel.keys.length &&
    keys.every((k, i) => k === sel.keys[i]) &&
    clips.length === sel.clips.length
  )
    return sel;
  return { keys, clips };
}

/** Id of a drawn key: track / clip / curve / ABSOLUTE tick (`RowKey` carries absolute ticks). */
export const rowKeyDrawId = (k: RowKey): string =>
  k.kind === 'marker'
    ? `${k.trackId}/${k.markerId ?? ''}/${MARKER_CURVE}/${k.tick}`
    : `${k.trackId}/${k.clipId ?? ''}/${k.curve}/${k.tick}`;

/** The drawn ids (`rowKeyDrawId`) of the selected keys (and markers, CA7). */
export function selectedKeyDrawIds(asset: TimelineAsset, sel: PanelSelection): Set<string> {
  const out = new Set<string>();
  for (const r of sel.keys) {
    if (isMarkerRef(r)) {
      const m = currentMarkerRef(asset, r);
      if (m) out.add(`${m.trackId}/${m.clipId}/${MARKER_CURVE}/${m.tick}`);
      continue;
    }
    const found = findClip(asset, r);
    if (found)
      out.add(
        `${r.trackId}/${r.clipId}/${r.curve}/${found.clip.start + timelineTicksOf(found.clip, r.tick)}`,
      );
  }
  return out;
}

/** The ids (`<track>/<clip>`) of the selected clips (for drawing). */
export const selectedClipIds = (sel: PanelSelection): Set<string> => new Set(sel.clips.map(clipId));
