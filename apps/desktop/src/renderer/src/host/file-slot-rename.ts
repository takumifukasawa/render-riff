/**
 * F4R (PB07 for SDF maps): a GLSL file was renamed in the Project panel. Its function id is the file
 * name, so the text the engine runs for the old id, applied and maybe never saved, moves to the new
 * one: SDF maps, material shaders, post pass shaders. A function that keeps its id (`post.grade`,
 * `post.fullpass`) is no slot of these families: nothing moves.
 *
 * - SDF maps: whatever runs moves (the file is not read while a source is there), once the scene
 *   stopped naming the old file.
 * - `fileFirst` families: only a text the user applied moves; otherwise the new file is read. The
 *   documents that name the file may follow a moment later, so the old slot stays until nothing
 *   uses it (`releaseGoneFileSlots`), and the folder's word that the new file exists comes after
 *   the move: it must not put the file's text over the moved one (`movedFileSlot`).
 * Plain functions.
 */
import type { ApplyOutcome } from '../live/apply-controller';
import type { FileSlots } from './file-slots';
import { releaseFileSlot } from './file-slots';

export type FileSlotRenameDeps = {
  readonly families: readonly FileSlots[];
  /** The running text by function id, and the ids whose text the user applied. */
  readonly applied: Map<string, string>;
  readonly userApplied: Set<string>;
  /** Whether the scene or a document names `file` now. */
  readonly named: (slots: FileSlots, file: string) => boolean;
  readonly apply: (
    id: string,
    text: string,
  ) => Promise<Pick<ApplyOutcome, 'status'> | null | undefined> | undefined;
};

/** True = the text of function `from` runs as `to` now. */
export async function renameFileSlot(
  d: FileSlotRenameDeps,
  from: string,
  to: string,
): Promise<boolean> {
  if (from === to) return false;
  for (const slots of d.families) {
    const { fileOf, isFile, fileFirst } = slots.family;
    const [file, next] = [fileOf(from), fileOf(to)];
    if (file === null || next === null || !isFile(file) || !isFile(next)) continue;
    const named = d.named(slots, file);
    if (named && !fileFirst) return false;
    const text = d.applied.get(from);
    const moves = text !== undefined && (!fileFirst || d.userApplied.has(from));
    d.userApplied.delete(from);
    if (!named) {
      releaseFileSlot(slots, file);
      slots.d.onReleased?.(from);
    }
    if (!moves) return false;
    d.userApplied.add(to);
    try {
      const run = d.apply(to, text);
      const slot = slots.slots.get(next);
      if (slot) slot.moved = true;
      const status = (await run)?.status;
      if (status === 'applied' || status === 'host-error') d.applied.set(to, text);
      // the compiler was down: built from `applied` once it is back, as after a device loss
      if (status === 'host-error' && slot) {
        slot.restore = 'wanted';
        slot.ofLastGood = true;
      }
      return true;
    } catch (e) {
      // no slot is free: the file is read when there is one
      d.userApplied.delete(to);
      throw e;
    }
  }
  return false;
}

/**
 * The folder watch tells of `c`. True = nothing to do: it is the file a rename made, whose slot has the
 * moved text. Any other change of that file counts again.
 */
export function movedFileSlot(
  self: FileSlots,
  c: { readonly kind: 'added' | 'changed' | 'removed'; readonly file: string },
): boolean {
  const s = self.slots.get(c.file);
  if (!s?.moved) return false;
  s.moved = false;
  return c.kind === 'added';
}
