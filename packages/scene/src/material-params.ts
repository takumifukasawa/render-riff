/**
 * M2b-1 (plan f4-materials.md D2 / D3): the params a material's GLSL file declares: is a value one
 * of a param's, the declared defaults, and the 16 floats the shader reads (`MeshMaterial.user`).
 *
 * The declaration comes from the shader compiler. This package depends on no other, so its type
 * is written here with the fields of `MaterialDeclaration` in shader-compiler-wasm `types.ts`.
 */
import { finiteTuple } from './checks';

/** Floats per instance for user params (`vec4 user[4]`); the compiler refuses more. */
export const MATERIAL_USER_FLOATS = 16;

export type MaterialParamType = 'float' | 'vec2' | 'vec3' | 'vec4' | 'int' | 'bool';

export type MaterialParam = {
  readonly name: string;
  readonly type: MaterialParamType;
  /** One number per component; `bool` is 0 / 1. */
  readonly default: readonly number[];
  readonly min: number | null;
  readonly max: number | null;
  readonly unit: string | null;
  readonly doc: string;
  /** On a `vec3`: an editor shows the value as a colour. The value is linear RGB. */
  readonly ui?: 'color';
  /** Floats `offset .. offset + size` of the user floats, tightly packed. */
  readonly offset: number;
  readonly size: number;
};

/** A texture the shader declares: `tex_<name>(uv)` reads it. */
export type MaterialTextureDecl = {
  readonly name: string;
  readonly doc: string;
  readonly colorSpace: 'srgb' | 'linear';
  /** Its place among the declared ones, 0..3. */
  readonly slot: number;
};

export type MaterialDeclaration = {
  readonly doc: string | null;
  readonly params: readonly MaterialParam[];
  /** M4T: the textures it reads (absent: none). */
  readonly textures?: readonly MaterialTextureDecl[];
};

export type MaterialParamValue = number | boolean | readonly number[];
/** Values of declared params by name (a Map: a param may be called `toString`). */
export type MaterialUserValues = ReadonlyMap<string, MaterialParamValue>;

const inRange = (p: MaterialParam, v: number): boolean =>
  (p.min === null || v >= p.min) && (p.max === null || v <= p.max);

const rangeProblem = (p: MaterialParam): string =>
  `out of range [${p.min ?? '-inf'}, ${p.max ?? 'inf'}]`;

/** Why `value` is no value of the declared param `p`, or null. Never clamps. */
export function materialParamProblem(p: MaterialParam, value: unknown): string | null {
  switch (p.type) {
    case 'bool':
      return typeof value === 'boolean' ? null : 'expected a boolean';
    case 'float':
    case 'int':
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'expected a number';
      if (p.type === 'int' && !Number.isInteger(value)) return 'expected an integer';
      return inRange(p, value) ? null : rangeProblem(p);
    default:
      if (!finiteTuple(value, p.size)) return `expected ${p.size} numbers`;
      return (value as number[]).every((x) => inRange(p, x)) ? null : rangeProblem(p);
  }
}

/**
 * F4R: the number nearest to `v` that the param takes (each number of a vector by itself); an `int`
 * takes whole numbers only. `v` itself when there is none (min > max), or when it is not finite.
 */
export function nearestParamNumber(p: MaterialParam, v: number): number {
  const whole = p.type === 'int';
  const lo = p.min === null ? -Infinity : whole ? Math.ceil(p.min) : p.min;
  const hi = p.max === null ? Infinity : whole ? Math.floor(p.max) : p.max;
  return lo > hi ? v : clampFinite(whole ? Math.round(v) : v, lo, hi);
}

/** NaN and the infinities stay what they are: no param takes them. */
export const clampFinite = (v: number, lo: number, hi: number): number =>
  !Number.isFinite(v) ? v : v < lo ? lo : v > hi ? hi : v;

/**
 * F4R: `d` as it is used, and what is wrong with it: a default outside its range becomes the nearest
 * value, a range with `min` above `max` is no range. `d` itself when nothing is wrong. (Post passes
 * say the same of theirs: features `postParamDecls`.)
 */
export function soundDeclaration(d: MaterialDeclaration): {
  declaration: MaterialDeclaration;
  problems: string[];
} {
  const problems: string[] = [];
  const params = d.params.map((p) => {
    if (p.min !== null && p.max !== null && p.min > p.max) {
      problems.push(`param ${p.name}: min ${p.min} is above max ${p.max} (the range is not used)`);
      return { ...p, min: null, max: null };
    }
    const why = materialParamProblem(p, materialParamDefault(p));
    if (why === null) return p;
    problems.push(`param ${p.name}: declared default: ${why} (the nearest value is used)`);
    return { ...p, default: p.default.map((v) => nearestParamNumber(p, v)) };
  });
  return { declaration: problems.length === 0 ? d : { ...d, params }, problems };
}

/** The declared default of `p`. */
export const materialParamDefault = (p: MaterialParam): MaterialParamValue =>
  p.type === 'bool' ? p.default[0] !== 0 : p.size === 1 ? p.default[0]! : p.default;

/** The declared default of every param. */
export const materialParamDefaults = (d: MaterialDeclaration): Map<string, MaterialParamValue> =>
  new Map(d.params.map((p) => [p.name, materialParamDefault(p)]));

/**
 * Write the 16 user floats of one instance to `out` at `at`: `values` (checked against the same
 * declaration), the declared default for a missing one, 0 where no param is. Allocates nothing.
 */
export function packMaterialParams(
  declaration: MaterialDeclaration | null,
  values: MaterialUserValues | undefined,
  out: Float32Array,
  at: number,
): void {
  out.fill(0, at, at + MATERIAL_USER_FLOATS);
  if (declaration === null) return;
  const { params } = declaration;
  for (let i = 0; i < params.length; i++) {
    const p = params[i]!;
    const v = values?.get(p.name) ?? p.default;
    const o = at + p.offset;
    if (typeof v === 'object') for (let k = 0; k < p.size; k++) out[o + k] = v[k]!;
    else out[o] = Number(v);
  }
}
