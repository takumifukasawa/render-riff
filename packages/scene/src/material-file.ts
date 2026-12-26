/**
 * M2b-1 (plan f4-materials.md D1): a material is a project file `materials/<id>.material.json`:
 * `{version: 1, id, shader?, textures?, values?}`. `shader` names a GLSL file in the same folder (absent
 * = the built-in look), `textures` (M4T) the images of `textures/` by slot or declared name
 * (material-textures.ts), `values` its params' values. Parsing checks the shape only, since the shader may
 * not be compiled yet: `checkMaterialValues` / `resolveMaterialValues` compare the values with
 * the shader's declaration. Every error starts with `materials/<file>: ` and names the key.
 */
import { isId, isPlainObject } from './checks';
import { layoutJson } from './file';
import { isMaterialId } from './material-ref';
import { isTextureFile, TEXTURE_FILE_RULE, type MaterialTextureFiles } from './material-textures';
import { meshParamsProblem } from './mesh-material';
import { MATERIAL_ID_RE, type MeshParamOverrides } from './types';

/** The project folder of material files and their shaders. */
export const MATERIALS_DIR = 'materials';
export const MATERIAL_FILE_SUFFIX = '.material.json';
export const MATERIAL_FILE_VERSION = 1;

export type MaterialFile = {
  version: typeof MATERIAL_FILE_VERSION;
  /** = the file name's stem. */
  id: string;
  /** `<name>.glsl` in `materials/`. */
  shader?: string;
  /** M4T: built-in slot (`MATERIAL_TEXTURE_SLOTS`) or declared texture -> file name in `textures/`. */
  textures?: MaterialTextureFiles;
  values?: MeshParamOverrides;
};

export type MaterialFileResult = { ok: true; file: MaterialFile } | { ok: false; error: string };

const KEYS = ['version', 'id', 'shader', 'textures', 'values'];

/** `<id>.material.json` (throws on an invalid id). */
export function materialFileName(id: string): string {
  if (!isMaterialId(id)) throw new Error(`invalid material id ${JSON.stringify(id)}`);
  return `${id}${MATERIAL_FILE_SUFFIX}`;
}

/** The material id of a file name `<id>.material.json`, or null. */
export function materialIdOfFile(file: string): string | null {
  if (!file.endsWith(MATERIAL_FILE_SUFFIX)) return null;
  const id = file.slice(0, -MATERIAL_FILE_SUFFIX.length);
  return isMaterialId(id) ? id : null;
}

/** A material's shader file name: `<name>.glsl`, named like a material id (no folder). */
export const isMaterialShaderFile = (v: unknown): v is string =>
  typeof v === 'string' && v.endsWith('.glsl') && isMaterialId(v.slice(0, -'.glsl'.length));

/** Parse the text of material file `file` (a name inside `materials/`). */
export function parseMaterialFile(file: string, text: string): MaterialFileResult {
  const fail = (m: string): MaterialFileResult => ({
    ok: false,
    error: `${MATERIALS_DIR}/${file}: ${m}`,
  });
  const id = materialIdOfFile(file);
  if (id === null)
    return fail(
      `a material file is named <id>${MATERIAL_FILE_SUFFIX} (id: ${MATERIAL_ID_RE.source.slice(1, -1)})`,
    );
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return fail(`not JSON: ${(e as Error).message}`);
  }
  if (!isPlainObject(raw)) return fail(`expected an object {${KEYS.join(', ')}}`);
  // first: a newer file may hold keys this build does not know
  const version = raw['version'];
  if (typeof version === 'number' && version > MATERIAL_FILE_VERSION)
    return fail(
      `version: ${version} is newer than this build of RenderRiff (it reads ${MATERIAL_FILE_VERSION})`,
    );
  if (version !== MATERIAL_FILE_VERSION) return fail(`version: expected ${MATERIAL_FILE_VERSION}`);
  const unknown = Object.keys(raw).find((k) => !KEYS.includes(k));
  if (unknown !== undefined)
    return fail(`${unknown}: unknown key (a material file has ${KEYS.join(', ')})`);
  if (raw['id'] !== id)
    return fail(
      `id: ${JSON.stringify(raw['id'])} differs from the file name (expected ${JSON.stringify(id)})`,
    );
  if (raw['shader'] !== undefined && !isMaterialShaderFile(raw['shader']))
    return fail(`shader: expected a <name>.glsl file name in ${MATERIALS_DIR}/ (no folder)`);
  const textures = materialTexturesProblem(raw['textures']);
  if (textures !== null) return fail(textures);
  const values = meshParamsProblem(raw, 'values');
  if (values !== null) return fail(values);
  return { ok: true, file: raw as MaterialFile };
}

/** Why `textures` is malformed (shape only: its names are the shader's to declare), or null. */
function materialTexturesProblem(textures: unknown): string | null {
  if (textures === undefined) return null;
  if (!isPlainObject(textures)) return 'textures must be an object {"<slot>": "<file>"}';
  for (const [name, file] of Object.entries(textures)) {
    if (!isId(name) || name.includes('.'))
      return `textures: key ${JSON.stringify(name)} is not a texture name`;
    if (!isTextureFile(file)) return `textures.${name}: expected ${TEXTURE_FILE_RULE}`;
  }
  return null;
}

/** The file text: fixed key order (the built-in values first, the others by name), one newline. */
export const serializeMaterialFile = (file: MaterialFile): string =>
  `${layoutJson(file, 'material', '')}\n`;
