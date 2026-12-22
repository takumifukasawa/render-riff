/**
 * G2b (decision 0043 #3 / #5): a module param value can be a binding instead of a number.
 *
 *   "params": { "size": { "bind": "particle.age01" } }                   // a named value
 *   "params": { "size": { "expr": "0.02 + 0.3 * particle.age01" } }      // a GLSL expression
 *
 * - Only params of `initialize` / `update` modules (the compute kernels, where the particle is at
 *   hand) of type `float` / `int` (a custom module's `vecN` param is N float params `<name>_x`...,
 *   each can be bound alone). The value is a float; an `int` param gets `i32(...)`.
 * - `bind` names one of {@link PARAM_BINDS} and becomes WGSL directly (no compile).
 * - `expr` is a GLSL float expression over `particle.<member>`, the `particle.*` names of
 *   {@link PARAM_BINDS}, `time` and `deltaTime`. It is compiled with the custom module compiler
 *   (`compileVfxModule`, G0c) as a one-line module file ({@link exprModuleSource}) under the
 *   compile id `xp_<module id>_<param>` (`exprCompileId`), whose `vm_xp_<module id>_<param>_module` writes the value;
 *   codegen wraps it as `xp_<module id>_<param>(&pt, &ctx)` and passes that call as the argument.
 * - The attributes an expression or a bind reads (`particle.<member>`) join the module's reads,
 *   so they go through the same attribute validation as the module's own declaration.
 * - Errors are `<stage>.<module id>.<param>:<column>: <message>`, the column (1-based, UTF-16) inside
 *   the expression as written.
 * - The param keeps its `Lane.vp` slot (holding the default), so the slots of the other params do
 *   not move when a value switches between a number and a binding; it is not a live lane param.
 */
import type { AttributeName, ParticleMember } from './blocks';
import { PARTICLE_MEMBERS } from './blocks';
import type { CompiledVfxModule } from './custom-module';

export type ParamBinding = { bind: string } | { expr: string };

export const isParamBinding = (v: unknown): v is ParamBinding =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  (typeof (v as Record<string, unknown>)['bind'] === 'string' ||
    typeof (v as Record<string, unknown>)['expr'] === 'string');

interface BindDef {
  doc: string;
  /** WGSL over the kernel's `pt: Particle` and `lane`. */
  wgsl: string;
  /** GLSL over the module's `particle`, `time`, `deltaTime` (inside expressions). */
  glsl: string;
  reads: readonly ParticleMember[];
}

/** Named values for `{bind}` and inside `{expr}` (particle.age = position.w, lifetime = velocity.w). */
export const PARAM_BINDS: Readonly<Record<string, BindDef>> = {
  'particle.age01': {
    doc: 'Age / lifetime, clamped to [0, 1].',
    wgsl: 'clamp(pt.position.w / max(pt.velocity.w, 1e-6), 0.0, 1.0)',
    glsl: 'clamp(particle.position.w / max(particle.velocity.w, 1e-6), 0.0, 1.0)',
    reads: ['position', 'velocity'],
  },
  'particle.age': {
    doc: 'Seconds since spawn (position.w).',
    wgsl: 'pt.position.w',
    glsl: 'particle.position.w',
    reads: ['position'],
  },
  'particle.lifetime': {
    doc: 'Lifetime in seconds (velocity.w).',
    wgsl: 'pt.velocity.w',
    glsl: 'particle.velocity.w',
    reads: ['velocity'],
  },
  'particle.size': {
    doc: 'Size (attrib.x, metres).',
    wgsl: 'pt.attrib.x',
    glsl: 'particle.attrib.x',
    reads: ['attrib'],
  },
  'particle.random': {
    doc: 'Per-particle random in [0, 1) drawn at spawn (attrib.y).',
    wgsl: 'pt.attrib.y',
    glsl: 'particle.attrib.y',
    reads: ['attrib'],
  },
  'particle.speed': {
    doc: 'Length of the velocity (m/s).',
    wgsl: 'length(pt.velocity.xyz)',
    glsl: 'length(particle.velocity.xyz)',
    reads: ['velocity'],
  },
  time: { doc: 'Lane time (s).', wgsl: 'lane.time', glsl: 'time', reads: [] },
  deltaTime: { doc: 'Frame step (s).', wgsl: 'lane.dt', glsl: 'deltaTime', reads: [] },
};

/**
 * The compile id (and WGSL prefix) of the expression of `<module id>.<param>`: `xp_<module>_<param>`
 * when neither has a `_` (exactly two `_`), else `xp_<module length>_<module>_<param>` (G-R1 F9:
 * module `a_b` param `c` and module `a` param `b_c` no longer share one id).
 */
export const exprCompileId = (moduleId: string, param: string): string =>
  moduleId.includes('_') || param.includes('_')
    ? `xp_${moduleId.length}_${moduleId}_${param}`
    : `xp_${moduleId}_${param}`;

/** The key of an expression's compile result in `CustomModules` (no stack entry id has a dot). */
export const exprKey = (moduleId: string, param: string): string => `${moduleId}.${param}`;

const PARTICLE_REF = /\bparticle\.([A-Za-z_][A-Za-z0-9_]*)/g;

/** A rewritten expression: binds replaced by their GLSL; `shifts` maps columns back. */
interface Rewritten {
  text: string;
  reads: ParticleMember[];
  /** [offset in the rewritten text, delta to add to get the original offset] from that point on. */
  shifts: { at: number; end: number; orig: number; origEnd: number }[];
  errors: { column: number; message: string }[];
}

function rewrite(expr: string): Rewritten {
  const reads = new Set<ParticleMember>();
  const shifts: Rewritten['shifts'] = [];
  const errors: Rewritten['errors'] = [];
  let text = '';
  let last = 0;
  for (const m of expr.matchAll(PARTICLE_REF)) {
    const name = m[1]!;
    const start = m.index;
    const bind = PARAM_BINDS[`particle.${name}`];
    if (bind) {
      text += expr.slice(last, start);
      const repl = `(${bind.glsl})`;
      shifts.push({
        at: text.length,
        end: text.length + repl.length,
        orig: start,
        origEnd: start + m[0].length,
      });
      text += repl;
      last = start + m[0].length;
      for (const r of bind.reads) reads.add(r);
    } else if ((PARTICLE_MEMBERS as readonly string[]).includes(name)) {
      reads.add(name as ParticleMember);
    } else {
      errors.push({
        column: start + 1,
        message: `unknown attribute particle.${name} (members: ${PARTICLE_MEMBERS.join(', ')}; names: ${Object.keys(PARAM_BINDS).join(', ')})`,
      });
    }
  }
  text += expr.slice(last);
  return { text, reads: [...reads], shifts, errors };
}

/** Offset in the rewritten text -> offset in the expression as written. */
function originalOffset(r: Rewritten, off: number): number {
  let delta = 0;
  for (const s of r.shifts) {
    if (off < s.at) break;
    if (off < s.end) return s.orig; // inside a replaced name: its start
    delta = s.origEnd - s.end;
  }
  return off + delta;
}

const HEAD_END = '    value = float(\n';

/**
 * The module file an expression compiles as (`compileVfxModule(exprCompileId(...), source)`), the
 * expression alone on its line so a diagnostic's offset maps to a column.
 */
export function exprModuleSource(expr: string): string {
  const r = rewrite(expr);
  const reads = r.reads.map((m) => `"particle.${m}"`).join(', ');
  return (
    `/* rr-module\n{"reads": [${reads}], "writes": ["local.value"]}\n*/\n` +
    `void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, out float value) {\n` +
    `${HEAD_END}${r.text.replace(/\n/g, ' ')}\n);\n}\n`
  );
}

/** What codegen needs for one bound param. */
export type ResolvedBinding =
  | { kind: 'bind'; name: string; wgsl: string }
  | { kind: 'expr'; expr: string; entry: string; functions: string; wrapper: string };

/**
 * Check a binding (and its compile result, for `expr`) for param `param` of module `moduleId`.
 * Errors are `<message>` with `column` (1-based) for expression errors; the caller prefixes them.
 */
export function resolveBinding(
  moduleId: string,
  param: string,
  v: ParamBinding,
  compiled: CompiledVfxModule | undefined,
):
  | { ok: true; binding: ResolvedBinding; reads: AttributeName[] }
  | { ok: false; errors: { column: number | null; message: string }[] } {
  const keys = Object.keys(v);
  if (keys.length !== 1)
    return {
      ok: false,
      errors: [{ column: null, message: 'expected exactly one of {bind} or {expr}' }],
    };
  if ('bind' in v) {
    const b = PARAM_BINDS[v.bind];
    if (!b)
      return {
        ok: false,
        errors: [
          {
            column: null,
            message: `unknown bind ${JSON.stringify(v.bind)} (one of ${Object.keys(PARAM_BINDS).join(', ')})`,
          },
        ],
      };
    return {
      ok: true,
      binding: { kind: 'bind', name: v.bind, wgsl: b.wgsl },
      reads: b.reads.map((m) => `particle.${m}` as const),
    };
  }
  const r = rewrite(v.expr);
  if (r.errors.length > 0) return { ok: false, errors: r.errors };
  if (v.expr.trim() === '')
    return { ok: false, errors: [{ column: 1, message: 'empty expression' }] };
  if (!compiled)
    return { ok: false, errors: [{ column: null, message: 'the expression is not compiled' }] };
  if (!compiled.ok || !compiled.wgsl) {
    const source = exprModuleSource(v.expr);
    const start = source.indexOf(HEAD_END) + HEAD_END.length;
    const errors = compiled.diagnostics.map((d) => {
      const at = d.location?.utf16.start;
      if (at === undefined || at < start) return { column: null, message: d.message };
      const off = Math.min(at - start, r.text.length);
      return { column: originalOffset(r, off) + 1, message: d.message };
    });
    return {
      ok: false,
      errors: errors.length > 0 ? errors : [{ column: null, message: 'does not compile' }],
    };
  }
  const id = exprCompileId(moduleId, param);
  const wrapper =
    `fn ${id}(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>) -> f32 {\n` +
    `  var v: f32;\n  ${compiled.entry}(pt, ctx, lane.time, lane.dt, &v);\n  return v;\n}`;
  return {
    ok: true,
    binding: { kind: 'expr', expr: v.expr, entry: id, functions: compiled.wgsl, wrapper },
    reads: r.reads.map((m) => `particle.${m}` as const),
  };
}

/** The WGSL argument of a bound param inside a kernel (`pt`, `ctx` = the kernel's particle / ctx). */
export const bindingArg = (b: ResolvedBinding): string =>
  b.kind === 'bind' ? `(${b.wgsl})` : `${b.entry}(&pt, &ctx)`;

/** Every `{expr}` param of an effect document: `{moduleId, param, expr}`. */
export function paramExpressions(
  input: unknown,
): { moduleId: string; param: string; expr: string }[] {
  if (typeof input !== 'object' || input === null) return [];
  const out: { moduleId: string; param: string; expr: string }[] = [];
  for (const stage of ['emitter', 'initialize', 'update', 'render']) {
    const list = (input as Record<string, unknown>)[stage];
    if (!Array.isArray(list)) continue;
    for (const m of list) {
      if (typeof m !== 'object' || m === null) continue;
      const { id, params } = m as Record<string, unknown>;
      if (typeof id !== 'string' || typeof params !== 'object' || params === null) continue;
      for (const [param, v] of Object.entries(params))
        if (isParamBinding(v) && 'expr' in v && typeof v.expr === 'string')
          out.push({ moduleId: id, param, expr: v.expr });
    }
  }
  return out;
}
