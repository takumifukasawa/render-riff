/**
 * CL3 (decision 0035 §4): the clip menu (right-click on a clip bar) and the gap menu (right-click
 * in an empty stretch of a clip track). Every item is one of the CL2 commands with fixed args, so
 * the menu, the palette, the keys and `commands.run` do the same edit. An item the operation would
 * refuse is disabled and carries the refusal message as its reason (a dry run of the pure
 * operation on the shown document). Plain data + functions.
 */
import type { DocOp, TimelineAsset } from '@render-riff/timeline';
import type { MenuItem } from '../kit';
import {
  addClipInGap,
  copyClip,
  duplicateClip,
  pasteClip,
  splitClip,
  trimClipEnd,
  trimClipStart,
  type ClipClipboard,
  type ClipEditRefusal,
} from './clip-edit';
import { easeHandleOps } from './gesture-clips';
import { findClip, type ClipRef } from './gesture-refs';
import { snapTargetFor } from './time-unit';
import { snapEditTick } from './view-model-time';

export type ClipMenuAction = { command: string; args?: Record<string, unknown> };

/** The commands of the menu items (`clip` = the clicked clip; the gap items carry the tick). */
export function clipMenuAction(
  id: string,
  at: { clip?: ClipRef; trackId?: string; tick?: number },
): ClipMenuAction | null {
  const clip = at.clip ? { track: at.clip.trackId, clip: at.clip.clipId } : null;
  switch (id) {
    case 'split':
      return clip ? { command: 'timeline.splitClip', args: clip } : null;
    case 'trimStart':
      return clip ? { command: 'timeline.trimClipStart', args: clip } : null;
    case 'trimEnd':
      return clip ? { command: 'timeline.trimClipEnd', args: clip } : null;
    case 'duplicate':
      return clip ? { command: 'timeline.duplicateClip', args: clip } : null;
    case 'copy':
      return clip ? { command: 'timeline.copyClip', args: clip } : null;
    case 'delete':
      return { command: 'timeline.deleteSelection' };
    case 'add':
      return at.trackId === undefined || at.tick === undefined
        ? null
        : { command: 'timeline.addClip', args: { track: at.trackId, tick: at.tick } };
    case 'paste':
      return at.trackId === undefined || at.tick === undefined
        ? null
        : { command: 'timeline.pasteClip', args: { track: at.trackId, tick: at.tick } };
    default:
      return null;
  }
}

const COMMAND_OF: Record<string, string> = {
  split: 'timeline.splitClip',
  trimStart: 'timeline.trimClipStart',
  trimEnd: 'timeline.trimClipEnd',
  duplicate: 'timeline.duplicateClip',
  copy: 'timeline.copyClip',
  delete: 'timeline.deleteSelection',
  add: 'timeline.addClip',
  paste: 'timeline.pasteClip',
};

function item(
  id: string,
  label: string,
  r: ClipEditRefusal | { ok: true } | null,
  shortcut: (command: string) => string,
): MenuItem {
  const sc = shortcut(COMMAND_OF[id]!);
  return {
    id,
    label,
    testId: `timeline-clip-menu-${id}`,
    ...(sc ? { shortcut: sc } : {}),
    ...(r && !r.ok ? { enabled: false, reason: r.message } : {}),
  };
}

/** UX5: the default ease of the menu: a tenth of the clip, at least one frame. */
export const DEFAULT_EASE_FRACTION = 0.1;

export type ClipEaseResult =
  { ok: true; ops: DocOp[]; label: string; remove: boolean } | { ok: false; message: string };

/**
 * UX5: the menu's "Ease in" / "Ease out": sets the default ease (a tenth of the clip, >= 1 frame,
 * clamped like the ease handle) when the side has none, removes it when it has one. Null for a
 * clip without ease (activation tracks). The ops are those of the ease handle (one undo step).
 */
export function clipEaseToggle(
  asset: TimelineAsset,
  tpf: number,
  ref: ClipRef,
  side: 'in' | 'out',
): ClipEaseResult | null {
  const found = findClip(asset, ref);
  if (!found || found.track.kind === 'activation') return null;
  const cur = (side === 'in' ? found.clip.easeIn : found.clip.easeOut)?.ticks ?? 0;
  const name = side === 'in' ? 'Ease in' : 'Ease out';
  if (cur > 0) {
    const r = easeHandleOps(asset, tpf, ref, side, -cur);
    return r && r.ops.length > 0
      ? { ok: true, ops: r.ops, label: `Remove ${name.toLowerCase()}`, remove: true }
      : null;
  }
  const want = Math.max(
    tpf,
    snapEditTick(found.clip.duration * DEFAULT_EASE_FRACTION, snapTargetFor(asset, tpf)),
  );
  const r = easeHandleOps(asset, tpf, ref, side, want);
  if (!r || r.ops.length === 0) return { ok: false, message: 'no room for an ease on this clip' };
  return { ok: true, ops: r.ops, label: name, remove: false };
}

function easeItem(
  id: 'easeIn' | 'easeOut',
  asset: TimelineAsset,
  tpf: number,
  ref: ClipRef,
): MenuItem[] {
  const r = clipEaseToggle(asset, tpf, ref, id === 'easeIn' ? 'in' : 'out');
  if (!r) return [];
  const base = id === 'easeIn' ? 'Ease in' : 'Ease out';
  return [
    {
      id,
      label: r.ok && r.remove ? `Remove ${base.toLowerCase()}` : base,
      testId: `timeline-clip-menu-${id}`,
      ...(r.ok ? {} : { enabled: false, reason: r.message }),
    },
  ];
}

/**
 * The items for a clip; `tick` = the playhead (snapped), where split / trim act. `addKey` (UX5):
 * the clip is a property bar and the menu offers "Add key here" at the pointer's frame.
 */
export function clipMenuItems(
  asset: TimelineAsset,
  tpf: number,
  ref: ClipRef,
  tick: number,
  shortcut: (command: string) => string,
  addKey = false,
): MenuItem[] {
  const ease = [...easeItem('easeIn', asset, tpf, ref), ...easeItem('easeOut', asset, tpf, ref)];
  return [
    item('split', 'Split at playhead', splitClip(asset, tpf, ref, tick), shortcut),
    item('trimStart', 'Trim start to playhead', trimClipStart(asset, tpf, ref, tick), shortcut),
    item('trimEnd', 'Trim end to playhead', trimClipEnd(asset, tpf, ref, tick), shortcut),
    ...(ease.length > 0 ? [{ id: 'sepEase', label: '', separator: true }, ...ease] : []),
    ...(addKey
      ? [
          { id: 'sepKey', label: '', separator: true },
          { id: 'addKey', label: 'Add key here', testId: 'timeline-clip-menu-addKey' },
        ]
      : []),
    { id: 'sep1', label: '', separator: true },
    item('duplicate', 'Duplicate', duplicateClip(asset, ref), shortcut),
    item('copy', 'Copy', copyClip(asset, ref), shortcut),
    { id: 'sep2', label: '', separator: true },
    item('delete', 'Delete', null, shortcut),
  ];
}

/** The items for a gap at `tick`; Paste only while the clipboard holds a clip. */
export function gapMenuItems(
  asset: TimelineAsset,
  tpf: number,
  trackId: string,
  tick: number,
  clipboard: ClipClipboard | null,
  shortcut: (command: string) => string,
): MenuItem[] {
  const out = [item('add', 'Add clip here', addClipInGap(asset, tpf, trackId, tick), shortcut)];
  if (clipboard)
    out.push(item('paste', 'Paste clip', pasteClip(asset, trackId, clipboard, tick), shortcut));
  return out;
}

/** The clip bar's tooltip: how to reach the clip actions and their shortcuts. */
export function clipBarTip(shortcut: (command: string) => string): string {
  const s = (c: string) => shortcut(c);
  return (
    'Right-click for clip actions. Drag edges to trim. Alt+drag an edge for ease. ' +
    `Split ${s('timeline.splitClip')}, trim ${s('timeline.trimClipStart')} / ` +
    `${s('timeline.trimClipEnd')}, duplicate ${s('timeline.duplicateClip')}, ` +
    `copy ${s('timeline.copyClip')}`
  );
}
