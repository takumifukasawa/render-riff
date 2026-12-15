/**
 * CL3 (decision 0035 §4): the clip menu (right-click on a clip bar) and the gap menu (right-click
 * in an empty stretch of a clip track). Every item is one of the CL2 commands with fixed args, so
 * the menu, the palette, the keys and `commands.run` do the same edit. An item the operation would
 * refuse is disabled and carries the refusal message as its reason (a dry run of the pure
 * operation on the shown document). Plain data + functions.
 */
import type { TimelineAsset } from '@render-riff/timeline';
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
import type { ClipRef } from './gesture-refs';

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

/** The items for a clip; `tick` = the playhead (snapped), where split / trim act. */
export function clipMenuItems(
  asset: TimelineAsset,
  tpf: number,
  ref: ClipRef,
  tick: number,
  shortcut: (command: string) => string,
): MenuItem[] {
  return [
    item('split', 'Split at playhead', splitClip(asset, tpf, ref, tick), shortcut),
    item('trimStart', 'Trim start to playhead', trimClipStart(asset, tpf, ref, tick), shortcut),
    item('trimEnd', 'Trim end to playhead', trimClipEnd(asset, tpf, ref, tick), shortcut),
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
    'Right-click for clip actions. Drag edges to trim. ' +
    `Split ${s('timeline.splitClip')}, trim ${s('timeline.trimClipStart')} / ` +
    `${s('timeline.trimClipEnd')}, duplicate ${s('timeline.duplicateClip')}, ` +
    `copy ${s('timeline.copyClip')}`
  );
}
