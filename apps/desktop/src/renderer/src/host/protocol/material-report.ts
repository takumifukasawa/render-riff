/** What the output tells the editor about the project's materials (event `material.files`). */
import type { MaterialDeclaration, MaterialParamValue } from '@render-riff/scene';

/** M2b-3: one material of the scene as the meshes are drawn with it now. */
export type MaterialInfo = {
  id: string;
  /** `missing` / `failed`: `values` are those of its last good version, or none. */
  state: 'loading' | 'ok' | 'missing' | 'failed';
  /** What is wrong with the file (null: nothing). */
  problem: string | null;
  /** The GLSL file (in `materials/`) it is drawn with; null = none. */
  shader: string | null;
  /** The values it sets and, once its shader is compiled, every declared param. */
  values: Record<string, MaterialParamValue>;
  /** The params its shader declares: absent = it has no shader, null = not known (yet). */
  declaration?: MaterialDeclaration | null;
  /** What is wrong with the GLSL file its file names, as it is now (absent: nothing). */
  shaderProblems?: readonly string[];
  /** M4U: what is wrong with the images its file names (absent: nothing). */
  imageProblems?: readonly string[];
};

export type MaterialsReport = {
  /**
   * M2c: the GLSL files the materials in use name (sorted; a missing file too): the editor lists a
   * function for each.
   */
  files: string[];
  /** M2b-3: the materials the scene's meshes use. */
  materials: MaterialInfo[];
  /** M2b-3: the ids of the project's material files (sorted), in use or not. */
  project: string[];
};
