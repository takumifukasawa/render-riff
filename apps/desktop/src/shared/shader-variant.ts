/**
 * M4A (plan f4-m4-materials): the compile requests of the material variants. A request stays one
 * fragment id and one `code`, so everything between the renderer and the compiler (IPC, the
 * revision gate, the compile record, the export's shader table and the web player) carries them
 * as any other, and the table key (`shaderKey`) covers both sources and the variant.
 *
 * - `sdfMaterial:<map>:<material>`: an SDF map file shaded by a material file; `code` =
 *   `pairedCode(map, material)`. Locations carry `map` and `material.<material>`.
 * - `tex:<fragment id>`: the textured variant of `map`, `material.<name>` or an `sdfMaterial:` id
 *   (bind group 3). Locations carry the id without `tex:`.
 */
const TEXTURED_PREFIX = 'tex:';
const SDF_MATERIAL_PREFIX = 'sdfMaterial:';

/** The textured variant of fragment id `fragmentId`. */
export const texturedFragmentId = (fragmentId: string): string => TEXTURED_PREFIX + fragmentId;

/**
 * The fragment id of map file `map` with material GLSL `material`: names without a `:` (the
 * material's as in `material.<name>`).
 */
export function sdfMaterialFragmentId(map: string, material: string): string {
  if (map.includes(':') || material.includes(':'))
    throw new Error(`sdfMaterialFragmentId: a name has a ":" (${map}, ${material})`);
  return `${SDF_MATERIAL_PREFIX}${map}:${material}`;
}

/** A fragment id without `tex:`, whether it had it, and the names of an `sdfMaterial:` id. */
export function shaderVariantOf(fragmentId: string): {
  fragmentId: string;
  textures: boolean;
  pair: { map: string; material: string } | null;
} {
  const textures = fragmentId.startsWith(TEXTURED_PREFIX);
  const base = textures ? fragmentId.slice(TEXTURED_PREFIX.length) : fragmentId;
  if (!base.startsWith(SDF_MATERIAL_PREFIX)) return { fragmentId: base, textures, pair: null };
  const names = base.slice(SDF_MATERIAL_PREFIX.length);
  const colon = names.indexOf(':');
  return {
    fragmentId: base,
    textures,
    pair: { map: names.slice(0, Math.max(colon, 0)), material: names.slice(colon + 1) },
  };
}

/** The `code` of an `sdfMaterial:` request: `<length of map>\n<map><material>`. */
export const pairedCode = (map: string, material: string): string =>
  `${map.length}\n${map}${material}`;

/** The two sources of `pairedCode`; throws for any other text. */
export function splitPairedCode(code: string): { map: string; material: string } {
  const head = /^(\d+)\n/.exec(code);
  const start = head?.[0].length ?? 0;
  const end = start + Number(head?.[1] ?? NaN);
  if (!(end <= code.length)) throw new Error('not the code of an sdfMaterial request');
  return { map: code.slice(start, end), material: code.slice(end) };
}
