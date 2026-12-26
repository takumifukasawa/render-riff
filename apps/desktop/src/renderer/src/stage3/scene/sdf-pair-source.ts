/**
 * M4S: what the SDF objects ask about the pipelines of (map file, material GLSL file). The output's
 * pairs (host/sdf-material-pairs.ts) answer it; without a source, or before a pair compiled once, an
 * object is drawn with its map file's own pipeline and the values of the material.
 */
import type { MaterialDeclaration } from '@render-riff/scene';

export type SdfPairSource = {
  /** Changes when an answer of `live` may have changed: the records are packed again. */
  readonly revision: () => number;
  /**
   * What the pipeline that draws `map` with `shader` declares: the floats of a record are read by
   * that one, which may be older than the material's declaration. Null = no pipeline yet.
   */
  readonly live: (
    map: string,
    shader: string,
  ) => { readonly declaration: MaterialDeclaration | null } | null;
  /** The pair's last good pipeline on `device` (null = none). */
  readonly pipeline: (map: string, shader: string, device: GPUDevice) => GPURenderPipeline | null;
};
