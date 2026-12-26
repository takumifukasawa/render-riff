/**
 * M4T (plan f4-m4-materials.md V1): which variant of the `fragmentMaterial` template a material's GLSL
 * file is compiled with. The textured one (request id `tex:material.<name>`, bind group 3, `vUv`) when
 * its text reads an image or the uv, or when a material in use gives the file a built-in texture.
 */
import { shaderVariantOf, texturedFragmentId } from '../../../shared/shader-variant';
import { materialFunctionId, materialShaderFileOf } from '../functions/function-table';

/** The declaration's `textures`, or a name that only the textured variant has. */
const TEXTURED_RE = /"textures"\s*:|\b(vUv|rrUvD[xy]|rrPosD[xy])\b/;

/** `code` compiles in the textured variant only. (A comment may say so too: that one is a superset.) */
export const readsTextures = (code: string): boolean => TEXTURED_RE.test(code);

/** The request id of file `file` with the text `code`. */
export const materialRequestId = (file: string, code: string, textured = false): string => {
  const id = materialFunctionId(file);
  return textured || readsTextures(code) ? texturedFragmentId(id) : id;
};

/** The material file a compile request is for, and its variant (null: another function's). */
export function materialRequestOf(fragmentId: string): { file: string; textures: boolean } | null {
  const v = shaderVariantOf(fragmentId);
  const file = materialShaderFileOf(v.fragmentId);
  return file === null ? null : { file, textures: v.textures };
}
