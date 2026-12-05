/**
 * C402 / SV02f: where the Scene view shows the Live-lock note ("Live: <name> drives the camera")
 * now that the engine draws the gizmo: editor UI text (a DOM label over the picture, not part of
 * the rendered frame), centred under the gizmo origin as the old 2D overlay drew it. Pure.
 */
import type { V2 } from './gizmo-math';

/** CSS px from the gizmo origin down to the note's top edge. */
export const LIVE_LOCK_NOTE_OFFSET_PX = 14;

type WithOrigin = { origin: V2 } | null;

export type LiveLockNoteInput = {
  /** The lock note (null: not locked). */
  locked: string | null;
  layout: WithOrigin;
  rotate: WithOrigin;
  scale: WithOrigin;
};

/** The note's text and the CSS px point its top centre sits at; null: no note. */
export type LiveLockNotePlacement = { text: string; x: number; y: number };

export function liveLockNotePlacement(i: LiveLockNoteInput): LiveLockNotePlacement | null {
  const origin = i.rotate?.origin ?? i.scale?.origin ?? i.layout?.origin;
  if (!i.locked || !origin) return null;
  return { text: i.locked, x: origin.x, y: origin.y + LIVE_LOCK_NOTE_OFFSET_PX };
}
