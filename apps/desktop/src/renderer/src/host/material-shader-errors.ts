/**
 * M3R2: what is wrong with a GLSL file of `materials/` now, in words: for the `material.*` API
 * (material-state.ts) and for the report that tells the editor to read it again
 * (material-files.ts). Plain functions.
 */
import { MATERIALS_DIR } from '@render-riff/scene';
import type { Materials } from './material-files';

/** What is wrong with GLSL file `file`: it could not be read, or its diagnostics (M4S: with SDF maps too). */
export function shaderErrors(self: Materials, file: string): string[] {
  const path = `${MATERIALS_DIR}/${file}`;
  const shown = self.params.get(file)?.shown ?? [];
  const unread = shown.length > 0 ? undefined : self.slots.loadErrors.get(file);
  return [
    ...(unread === undefined ? [] : [`${path}: ${unread}`]),
    ...[...shown, ...(self.d.pairs?.errors(file) ?? [])].map(
      (x) => `${path}${x.position ? `:${x.position.line}:${x.position.col}` : ''}: ${x.message}`,
    ),
  ];
}
