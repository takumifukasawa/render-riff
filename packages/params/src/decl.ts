/**
 * Param declarations: the data an inspector (stage 5), a MIDI binding or a preset needs to know
 * about one adjustable value. Pure data (JSON-compatible), no runtime dependencies.
 */

export const PARAM_TYPES = ['float', 'int', 'bool', 'enum', 'color', 'vec2', 'vec3'] as const;
export type ParamType = (typeof PARAM_TYPES)[number];

/**
 * This float is one channel of a linear RGB colour of its `group`: an editor shows the three
 * channels that share `name` as one colour. Display only: each channel stays its own param.
 */
export type ColorChannel = { name: string; channel: 'r' | 'g' | 'b' };

/** `[A-Za-z][A-Za-z0-9_]*` segments joined by `.` (e.g. `frontFill`, `spawn.minConfidence`). */
export const PARAM_ID_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/;

interface DeclBase {
  /** Unique within its set; see PARAM_ID_RE. */
  id: string;
  /** Short human label (inspector row). */
  label: string;
  /** Inspector folder / section (optional). */
  group?: string;
  /** Display unit (`m`, `s`, `%`, ...), informational. */
  unit?: string;
  /** Longer help text. */
  description?: string;
  /**
   * May be bound to a normalized 0..1 control (MIDI knob). Requires a finite range for float / int.
   * Default: false.
   */
  midi?: boolean;
  /**
   * Safe to change while performing (no stall, no rebuild, no visible glitch beyond the change
   * itself). Default: true. `applyPreset(..., { liveOnly: true })` touches only these.
   */
  liveSafe?: boolean;
}

export interface FloatDecl extends DeclBase {
  type: 'float';
  default: number;
  min?: number;
  max?: number;
  /** Snap to multiples of `step` (from `min`, or 0). */
  step?: number;
  color?: ColorChannel;
}

export interface IntDecl extends DeclBase {
  type: 'int';
  default: number;
  min?: number;
  max?: number;
  /** Default 1. */
  step?: number;
}

export interface BoolDecl extends DeclBase {
  type: 'bool';
  default: boolean;
}

export interface EnumDecl extends DeclBase {
  type: 'enum';
  default: string;
  options: readonly string[];
}

/** Linear RGB, components 0..1 (HDR values above 1 are allowed when `max` says so). */
export interface ColorDecl extends DeclBase {
  type: 'color';
  default: readonly [number, number, number];
  /** Per-component upper bound, default 1. */
  max?: number;
}

export interface Vec2Decl extends DeclBase {
  type: 'vec2';
  default: readonly [number, number];
  min?: number;
  max?: number;
  step?: number;
}

export interface Vec3Decl extends DeclBase {
  type: 'vec3';
  default: readonly [number, number, number];
  min?: number;
  max?: number;
  step?: number;
  /** The three numbers are a linear RGB colour (display only: an editor says r g b, not x y z). */
  ui?: 'color';
}

export type ParamDecl = FloatDecl | IntDecl | BoolDecl | EnumDecl | ColorDecl | Vec2Decl | Vec3Decl;

/** The runtime value type of one declaration. */
export type ValueOf<D extends ParamDecl> = D extends { type: 'float' | 'int' }
  ? number
  : D extends { type: 'bool' }
    ? boolean
    : D extends { type: 'enum'; options: readonly (infer O)[] }
      ? O
      : D extends { type: 'vec2' }
        ? readonly [number, number]
        : D extends { type: 'color' | 'vec3' }
          ? readonly [number, number, number]
          : never;

export type ParamValue = number | boolean | string | readonly number[];

/** `{ [id]: value }` for a declaration list (literal ids when declared `as const` / via defineParams). */
export type ParamValues<Ds extends readonly ParamDecl[]> = {
  -readonly [D in Ds[number] as D['id']]: ValueOf<D>;
};

export type ParamId<Ds extends readonly ParamDecl[]> = Ds[number]['id'];

/** Scalar params can be driven by one normalized control. */
export function isScalar(d: ParamDecl): d is FloatDecl | IntDecl | BoolDecl | EnumDecl {
  return d.type === 'float' || d.type === 'int' || d.type === 'bool' || d.type === 'enum';
}

export const isMidiBindable = (d: ParamDecl): boolean => d.midi === true;
export const isLiveSafe = (d: ParamDecl): boolean => d.liveSafe !== false;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Structural problems of one declaration (empty = valid). */
export function declErrors(d: ParamDecl): string[] {
  const e: string[] = [];
  const at = `param ${JSON.stringify(d.id)}`;
  if (typeof d.id !== 'string' || !PARAM_ID_RE.test(d.id)) e.push(`${at}: invalid id`);
  if (!(PARAM_TYPES as readonly string[]).includes(d.type)) {
    e.push(`${at}: unknown type ${JSON.stringify((d as { type: unknown }).type)}`);
    return e;
  }
  if (typeof d.label !== 'string' || d.label.length === 0) e.push(`${at}: label required`);
  const range = (min?: number, max?: number) => {
    if (min !== undefined && !finite(min)) e.push(`${at}: min must be finite`);
    if (max !== undefined && !finite(max)) e.push(`${at}: max must be finite`);
    if (finite(min) && finite(max) && min > max) e.push(`${at}: min > max`);
  };
  switch (d.type) {
    case 'float':
    case 'int':
      range(d.min, d.max);
      if (d.step !== undefined && !(finite(d.step) && d.step > 0))
        e.push(`${at}: step must be > 0`);
      if (d.type === 'int' && d.step !== undefined && !Number.isInteger(d.step))
        e.push(`${at}: int step must be an integer`);
      if (d.midi && !(finite(d.min) && finite(d.max)))
        e.push(`${at}: midi-bindable ${d.type} needs min and max`);
      break;
    case 'bool':
      break;
    case 'enum':
      if (!Array.isArray(d.options) || d.options.length === 0) e.push(`${at}: options required`);
      else if (new Set(d.options).size !== d.options.length) e.push(`${at}: duplicate options`);
      break;
    case 'color':
      if (d.max !== undefined && !(finite(d.max) && d.max > 0)) e.push(`${at}: max must be > 0`);
      if (d.midi) e.push(`${at}: color is not a scalar, cannot be midi-bindable`);
      break;
    case 'vec2':
    case 'vec3':
      range(d.min, d.max);
      if (d.step !== undefined && !(finite(d.step) && d.step > 0))
        e.push(`${at}: step must be > 0`);
      if (d.midi) e.push(`${at}: ${d.type} is not a scalar, cannot be midi-bindable`);
      break;
  }
  if (e.length === 0) {
    const v = coerce(d, d.default);
    if (!v.ok) e.push(`${at}: default ${v.error}`);
  }
  return e;
}

export type Coerced = { ok: true; value: ParamValue } | { ok: false; error: string };

const clamp = (v: number, min?: number, max?: number) =>
  Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));

function snap(v: number, step: number | undefined, origin: number | undefined): number {
  if (!step) return v;
  const o = origin ?? 0;
  // Round away float noise of the multiplication (0.1 * 3 = 0.30000000000000004).
  return Number((o + Math.round((v - o) / step) * step).toPrecision(12));
}

/**
 * A finite number brought into a float / int declaration's domain (clamped, snapped to `step`,
 * int rounded); the number part of `coerce` without its result object (TL18: the timeline's
 * per-frame writes).
 */
export function coerceNumber(d: FloatDecl | IntDecl, v: number): number {
  const step = d.type === 'int' ? (d.step ?? 1) : d.step;
  let x = snap(clamp(v, d.min, d.max), step, d.min);
  x = clamp(x, d.min, d.max);
  if (d.type === 'int') x = Math.round(x);
  return x;
}

/**
 * Validate a value for a declaration and bring it into the declared domain: numbers are clamped
 * to [min, max] and snapped to `step` (int: rounded). Wrong types are errors (never coerced
 * across types: `"1"` is not a number).
 */
export function coerce(d: ParamDecl, v: unknown): Coerced {
  switch (d.type) {
    case 'float':
    case 'int': {
      if (!finite(v)) return { ok: false, error: 'expected a finite number' };
      return { ok: true, value: coerceNumber(d, v) };
    }
    case 'bool':
      return typeof v === 'boolean'
        ? { ok: true, value: v }
        : { ok: false, error: 'expected a boolean' };
    case 'enum':
      return typeof v === 'string' && d.options.includes(v)
        ? { ok: true, value: v }
        : { ok: false, error: `expected one of ${d.options.join(' | ')}` };
    case 'color':
    case 'vec2':
    case 'vec3': {
      const n = d.type === 'vec2' ? 2 : 3;
      if (!Array.isArray(v) || v.length !== n || !v.every(finite))
        return { ok: false, error: `expected ${n} finite numbers` };
      const min = d.type === 'color' ? 0 : d.min;
      const max = d.type === 'color' ? (d.max ?? 1) : d.max;
      const step = d.type === 'color' ? undefined : d.step;
      return {
        ok: true,
        value: Object.freeze(
          v.map((x: number) => clamp(snap(clamp(x, min, max), step, min), min, max)),
        ),
      };
    }
  }
}

/** Scalar value -> 0..1 (bool 0/1, enum = index / (n - 1)). NaN when the param has no range. */
export function toNormalized(d: ParamDecl, v: ParamValue): number {
  switch (d.type) {
    case 'float':
    case 'int': {
      if (!finite(d.min) || !finite(d.max)) return NaN;
      if (d.max === d.min) return 0;
      return clamp(((v as number) - d.min) / (d.max - d.min), 0, 1);
    }
    case 'bool':
      return v ? 1 : 0;
    case 'enum':
      return d.options.length <= 1 ? 0 : d.options.indexOf(v as string) / (d.options.length - 1);
    default:
      return NaN;
  }
}

/**
 * 0..1 -> scalar value (non-finite = 0): float / int map linearly onto [min, max] then snap;
 * bool is `v >= 0.5`; enum picks the nearest option. Null for non-scalar or range-less params.
 */
export function fromNormalized(d: ParamDecl, v01: number): ParamValue | null {
  const t = clamp(finite(v01) ? v01 : 0, 0, 1);
  switch (d.type) {
    case 'float':
    case 'int': {
      if (!finite(d.min) || !finite(d.max)) return null;
      const r = coerce(d, d.min + (d.max - d.min) * t);
      return r.ok ? r.value : null;
    }
    case 'bool':
      return t >= 0.5;
    case 'enum':
      return d.options[Math.round(t * (d.options.length - 1))] ?? d.default;
    default:
      return null;
  }
}

export function sameValue(a: ParamValue, b: ParamValue): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => x === b[i]);
  return a === b;
}
