// Which post params the operator panel exposes as sliders / colour triples (R404), with ranges
// taken from the declarations in host/post-params.ts so the UI can never drift from them.
// Pure data: the components (PostControl, GradeControl) only render these specs.
import type { ColorDecl, FloatDecl, IntDecl, ParamDecl } from '@render-riff/params';
import {
  BLOOM_PARAMS,
  FULL_PASS_PARAM_DECLS,
  GRADE_PARAMS,
  TONEMAP_PARAMS,
} from '../host/post-params';

export type SliderSpec = {
  /** Global param id (`grade.user0`). */
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  /** Declared default. */
  def: number;
  /** Test id suffix: the id with `.` -> `-`. */
  key: string;
};

export type ColorSpec = {
  id: string;
  label: string;
  max: number;
  /** Declared default (shown until the first `hud.tick` reports the value). */
  def: readonly [number, number, number];
  key: string;
};

const key = (id: string) => id.replace(/\./g, '-');

const allDecls = (): { id: string; decl: ParamDecl }[] =>
  [
    ['bloom', BLOOM_PARAMS],
    ['tonemap', TONEMAP_PARAMS],
    ['grade', GRADE_PARAMS],
    ['fullpass', FULL_PASS_PARAM_DECLS],
  ].flatMap(([ns, p]) =>
    (p as typeof BLOOM_PARAMS).params.map((decl) => ({ id: `${ns as string}.${decl.id}`, decl })),
  );

function declOf(id: string): ParamDecl {
  const r = allDecls().find((d) => d.id === id);
  if (!r) throw new Error(`post-param-model: no param ${id}`);
  return r.decl;
}

export function sliderSpec(id: string, label?: string): SliderSpec {
  const d = declOf(id) as FloatDecl | IntDecl;
  if (d.type !== 'float' && d.type !== 'int')
    throw new Error(`post-param-model: ${id} is not a number`);
  const min = d.min ?? 0;
  const max = d.max ?? 1;
  const step = d.step ?? (d.type === 'int' ? 1 : (max - min) / 200);
  return { id, label: label ?? d.label, min, max, step, def: d.default, key: key(id) };
}

export function colorSpec(id: string, label?: string): ColorSpec {
  const d = declOf(id) as ColorDecl;
  if (d.type !== 'color') throw new Error(`post-param-model: ${id} is not a colour`);
  return { id, label: label ?? d.label, max: d.max ?? 1, def: d.default, key: key(id) };
}

/** Bloom / tonemap params without a button of their own (PostControl, "post params" section). */
export const POST_SLIDERS: readonly SliderSpec[] = [
  sliderSpec('bloom.threshold', 'threshold'),
  sliderSpec('bloom.knee', 'knee'),
  sliderSpec('bloom.intensity', 'intensity'),
  sliderSpec('bloom.spread', 'spread'),
  sliderSpec('bloom.levels', 'levels'),
  sliderSpec('tonemap.exposure', 'exposure'),
];
export const POST_COLORS: readonly ColorSpec[] = [colorSpec('bloom.tint', 'bloom tint')];

/** Grade params (GradeControl, "grade params" section); user0..3 = `rrParam(0..3)`. */
export const GRADE_SLIDERS: readonly SliderSpec[] = [
  sliderSpec('grade.recolor.amount', 'recolor amt'),
  sliderSpec('grade.vignette.smoothness', 'vig. smooth'),
  sliderSpec('grade.ca.radial', 'CA radial'),
  ...[0, 1, 2, 3].map((i) => sliderSpec(`grade.user${i}`, `rrParam ${i}`)),
];
export const GRADE_COLORS: readonly ColorSpec[] = [
  colorSpec('grade.recolor.dark', 'dark'),
  colorSpec('grade.recolor.mid', 'mid'),
  colorSpec('grade.recolor.light', 'light'),
];

/** Full-pass params `p0..p7` = `rrParam(0..7)` of the full pass shader. */
export const FULL_PASS_SLIDERS: readonly SliderSpec[] = Array.from({ length: 8 }, (_, i) =>
  sliderSpec(`fullpass.p${i}`, `p${i}`),
);

/** Every param id that has a slider / colour control in this model. */
export function modelParamIds(): string[] {
  return [
    ...POST_SLIDERS,
    ...GRADE_SLIDERS,
    ...FULL_PASS_SLIDERS,
    ...POST_COLORS,
    ...GRADE_COLORS,
  ].map((s) => s.id);
}

/** Current value of a colour param as 3 numbers (default when the HUD has not reported it yet). */
export function colorValue(v: unknown, fallback: readonly [number, number, number]): number[] {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number')
    ? (v as number[])
    : [...fallback];
}

/** The same colour with component `i` replaced. */
export function withComponent(c: readonly number[], i: number, v: number): number[] {
  const out = [...c];
  out[i] = v;
  return out;
}
