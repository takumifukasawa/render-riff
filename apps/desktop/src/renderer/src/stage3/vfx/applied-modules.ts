/**
 * VS1: the custom module texts (`vfx/<name>.glsl`) the editor applied without saving. "Apply" means
 * the text runs: every check and every lane build reads the applied text in place of the file, until
 * the file holds another text than when it was applied (it was saved, or changed outside). The file
 * itself is compared at each read, because the output window does not hear of the editor's saves.
 */

/** `base` = the file's text when `text` was applied (null: it could not be read). */
export type AppliedModule = { readonly text: string; readonly base: string | null };

/** By file name in `vfx/`. */
export type AppliedModules = Map<string, AppliedModule>;

/** The output window's applied texts: its documents and its lane loads read the same ones. */
export const outputAppliedModules: AppliedModules = new Map();

/** The text of module `file` that counts now (`read` = the file's); forgets an outdated applied one. */
export async function currentModuleText(
  self: AppliedModules,
  file: string,
  read: () => Promise<string>,
): Promise<string> {
  const a = self.get(file);
  if (!a) return read();
  const now = await read().catch((e: unknown) => {
    if (a.base === null) return null;
    if (self.get(file) === a) self.delete(file);
    throw e;
  });
  if (now === null || now === a.base) return a.text;
  if (self.get(file) === a) self.delete(file);
  return now;
}

/** `text` runs now (the file's own text: nothing to remember). */
export function keepAppliedModule(self: AppliedModules, file: string, a: AppliedModule): void {
  if (a.text === a.base) self.delete(file);
  else self.set(file, a);
}
