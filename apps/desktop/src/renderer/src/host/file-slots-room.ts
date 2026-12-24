/**
 * RD1 (M2): room for a new file when every slot of a family is taken and a text may exist only in
 * the output (`reuseSlots: 'saved'`, the SDF maps: a saved source wins over the file). A slot can go
 * when nothing references its file, no compile of it runs or waits, and each text it holds is the one
 * on disk, so the file is simply read again when a scene names it. The files are read only when a
 * new file needs room.
 */
import type { FileSlot, FileSlots } from './file-slots';

/** Whether the slot is out of use (its texts are not looked at). */
function isSpare(self: FileSlots, s: FileSlot): boolean {
  const busy =
    s.state === 'idle' ||
    s.state === 'loading' ||
    s.applying > 0 ||
    s.again !== null ||
    s.restore !== 'no';
  return !busy && !self.referenced.has(s.file);
}

export const hasSpareSlot = (self: FileSlots): boolean =>
  [...self.slots.values()].some((s) => isSpare(self, s));

/** The texts that go with the slot: the running one and the last one applied, also if it failed. */
const textsOf = (self: FileSlots, s: FileSlot): (string | null)[] => [
  self.d.appliedText?.(s.id) ?? null,
  s.tried,
];

async function isSaved(self: FileSlots, s: FileSlot, texts: (string | null)[]): Promise<boolean> {
  if (texts.every((t) => t === null)) return true;
  // (no fallback: a file that is gone is not created, and its text stays)
  const disk = await self.d.sketch?.load(self.family.folder, s.file).catch(() => null);
  return disk != null && texts.every((t) => t === null || t === disk);
}

/** Give up one slot that can go (`release`). False: there is none. Never rejects. */
export async function freeSavedSlot(
  self: FileSlots,
  release: (s: FileSlot) => void,
): Promise<boolean> {
  const seen = new Set<FileSlot>();
  while (!self.disposed) {
    const s = [...self.slots.values()].find((x) => !seen.has(x) && isSpare(self, x));
    if (!s) return false;
    seen.add(s);
    const texts = textsOf(self, s);
    if (!(await isSaved(self, s, texts))) continue;
    // the file may have been used or applied again while the disk was read
    const now = textsOf(self, s);
    const same = self.slots.get(s.file) === s && now.every((t, i) => t === texts[i]);
    if (self.disposed || !same || !isSpare(self, s)) continue;
    release(s);
    return true;
  }
  return false;
}
