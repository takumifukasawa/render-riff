/**
 * M2b: what the mesh pass asks about materials. The output's material files
 * (host/material-files.ts) answer it; without a source every mesh has the built-in material.
 */
import type { MaterialDeclaration, MeshMaterialValues } from '@render-riff/scene';
import type { MaterialTextureSet } from './material-textures';

/** One material as the meshes are drawn with it now. */
export type MeshMaterial = {
  /** Its GLSL file (a name in `materials/`): meshes with the same one share a pipeline. Null = none. */
  readonly shader: string | null;
  /** Its values (`resolveMaterialValues`); null = the built-in ones. */
  readonly values: Partial<MeshMaterialValues> | null;
  /** The params `shader` declares: undefined = no shader, null = not known yet. */
  readonly declaration: MaterialDeclaration | null | undefined;
  /** M4T: its images that are loaded (absent: none). */
  readonly textures?: MaterialTextureSet | null;
};

export type MeshMaterialSource = {
  /**
   * M4X: the file of `id` names an image for a built-in slot that is drawn, loaded or not: what its SDF
   * objects are compiled for (the same answer in the web player, whatever arrives first).
   */
  readonly imaged: (id: string) => boolean;
  /** Changes when any answer of `of` may have changed: the instances are packed again. */
  readonly revision: () => number;
  /** The material `id` (a mesh that names none asks for `default`). */
  readonly of: (id: string) => MeshMaterial;
  /**
   * `id` is still being read or compiled (not missing, not failed): a mesh that gets it keeps the
   * look it had. `revision` moves when this ends.
   */
  readonly waiting: (id: string) => boolean;
  /** The last good pipeline of `shader` on `device`; null = none (the built-in look). */
  readonly pipeline: (shader: string, device: GPUDevice) => GPURenderPipeline | null;
};

/** The built-in material: no file, no shader. */
export const BUILTIN_MATERIAL: MeshMaterial = {
  shader: null,
  values: null,
  declaration: undefined,
};
/** A material that is not read, or whose file cannot be used: its params are not judged. */
export const UNKNOWN_MATERIAL: MeshMaterial = { shader: null, values: null, declaration: null };
