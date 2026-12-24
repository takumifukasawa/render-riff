/**
 * M2d: the material files of the output (material-files.ts) as the `material.*` API sees them: it
 * tells them what it saved (the folder watch leaves out the app's own writes) and asks what became
 * of it. Plain functions.
 */
import {
  DEFAULT_MATERIAL_ID,
  materialFileName,
  MATERIALS_DIR,
  type MaterialDeclaration,
} from '@render-riff/scene';
import { pendingFileSlots } from './file-slots';
import { addedMaterialFile, noteMaterialFile, type Materials } from './material-files';
import type { ShaderDocState } from './shader-doc-state';

/** `materials/<file>` was created or written over by the app: read at once, used or not. */
export function savedMaterialFile(self: Materials, file: string, text: string): void {
  noteMaterialFile(self, file, true);
  addedMaterialFile(self, file, text);
}

export type MaterialState = ShaderDocState & {
  /** What the shader the meshes are drawn with declares (null: it has none, or not known). */
  declaration: MaterialDeclaration | null;
};

/** What the output has of the file of material `id`. */
export function stateMaterial(self: Materials, id: string): MaterialState {
  const at = `${MATERIALS_DIR}/${materialFileName(id)}: `;
  const none = { revision: null, errors: [], warnings: [], declaration: null };
  if (self.overLimit.has(id)) return { ...none, state: 'waiting' };
  if (!self.referenced.has(id)) return { ...none, state: 'unused' };
  const e = self.entries.get(id);
  if (!e || e.state === 'idle' || e.state === 'loading') return { ...none, state: 'pending' };
  const declaration = e.now.declaration ?? null;
  if (e.problem !== null)
    return { ...none, state: 'failed', errors: [at + e.problem], declaration };
  // no `default` file: the built-in look, which nobody has to wait for
  if (!e.file) return { ...none, state: id === DEFAULT_MATERIAL_ID ? 'ready' : 'pending' };
  const { shader } = e.file;
  const slot = shader === undefined ? undefined : self.slots.slots.get(shader);
  const revision = slot?.fragment.revision() ?? null;
  const loading = shader !== undefined && pendingFileSlots(self.slots, [shader]).length > 0;
  if (self.dirty || loading || slot?.state === 'wait')
    return { ...none, state: 'pending', revision, declaration };
  const warnings = e.ignored.map((m) => at + m);
  const errors = shader === undefined ? [] : shaderErrors(self, shader);
  if (errors.length > 0) return { state: 'failed', revision, errors, warnings, declaration };
  // compiled, but its pipeline goes live at the next frame
  const state = e.nowOf === e.file ? 'ready' : 'pending';
  return { state, revision, errors, warnings, declaration };
}

/** What is wrong with GLSL file `file`: it could not be read, or its diagnostics. */
function shaderErrors(self: Materials, file: string): string[] {
  const path = `${MATERIALS_DIR}/${file}`;
  const shown = self.params.get(file)?.shown ?? [];
  const unread = shown.length > 0 ? undefined : self.slots.loadErrors.get(file);
  return [
    ...(unread === undefined ? [] : [`${path}: ${unread}`]),
    ...shown.map(
      (x) => `${path}${x.position ? `:${x.position.line}:${x.position.col}` : ''}: ${x.message}`,
    ),
  ];
}
