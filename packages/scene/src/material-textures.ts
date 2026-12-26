/**
 * M4T (plan f4-m4-materials.md T1 - T3): the `textures` of a material file: which names it takes, and
 * which image files. `color`, `normal`, `roughness` and `metallic` are built in; the others are
 * declared by the material's shader (`MaterialDeclaration.textures`). Pure: this package reads no file.
 */
import type { MaterialDeclaration } from './material-params';

/** The project folder of images. */
export const TEXTURES_DIR = 'textures';
/** The textures every material takes, in the order of the shader's bindings and mask bits. */
export const MATERIAL_TEXTURE_SLOTS = ['color', 'normal', 'roughness', 'metallic'] as const;
/** The declared textures follow the built-in ones; the compiler refuses more. */
export const MAX_DECLARED_TEXTURES = 4;

export type TextureColorSpace = 'srgb' | 'linear';
/** Slot or declared name -> file name in `textures/`. */
export type MaterialTextureFiles = { [name: string]: string };

const TEXTURE_FILE_RE = /^[A-Za-z0-9_-]{1,64}\.(png|jpg|jpeg|webp)$/;
export const TEXTURE_FILE_RULE = `a <name>.png, .jpg, .jpeg or .webp file name in ${TEXTURES_DIR}/ (no folder; <name> = 1 to 64 letters, digits, "_" or "-")`;
export const isTextureFile = (v: unknown): v is string =>
  typeof v === 'string' && TEXTURE_FILE_RE.test(v);

/** One image a material reads: `slot` = its place in the shader (built-in 0..3, declared 4..7). */
export type MaterialTextureUse = {
  readonly name: string;
  readonly file: string;
  readonly slot: number;
  readonly colorSpace: TextureColorSpace;
};

/**
 * The images `textures` names, by slot. `declaration` as in `meshParamProblem`: absent = no shader, null
 * = not known yet. A name nothing declares is pushed to `problems` (not judged while not known).
 */
export function materialTextureUses(
  textures: Readonly<Record<string, string>> | undefined,
  declaration?: MaterialDeclaration | null,
  problems?: string[],
): MaterialTextureUse[] {
  const out: MaterialTextureUse[] = [];
  for (const [name, file] of Object.entries(textures ?? {})) {
    const builtin = (MATERIAL_TEXTURE_SLOTS as readonly string[]).indexOf(name);
    if (builtin >= 0) {
      out.push({ name, file, slot: builtin, colorSpace: name === 'color' ? 'srgb' : 'linear' });
      continue;
    }
    const t = declaration?.textures?.find((x) => x.name === name);
    if (t)
      out.push({
        ...{ name, file, slot: MATERIAL_TEXTURE_SLOTS.length + t.slot },
        colorSpace: t.colorSpace,
      });
    else if (declaration !== null)
      problems?.push(`textures.${name}: the material has no such texture`);
  }
  return out.sort((a, b) => a.slot - b.slot);
}

/** Every name nothing declares, as `checkMaterialValues` says it of a value. */
export function checkMaterialTextures(
  textures: Readonly<Record<string, string>> | undefined,
  declaration?: MaterialDeclaration | null,
): string[] {
  const problems: string[] = [];
  materialTextureUses(textures, declaration, problems);
  return problems;
}
