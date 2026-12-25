/**
 * G2b (decision 0043 #3 / #5): a module param value can be a binding instead of a number.
 *
 *   "params": { "size": { "bind": "particle.age01" } }                   // a named value
 *   "params": { "size": { "expr": "0.02 + 0.3 * particle.age01" } }      // a GLSL expression
 *
 * - Only params of `initialize` / `update` modules (the compute kernels, where the particle is at
 *   hand) of type `float` / `int` (a custom module's `vecN` param is N float params `<name>_x`...,
 *   each can be bound alone). The value is a float; an `int` param gets `i32(...)`.
 * - `bind` names one of {@link PARAM_BINDS} or a float `local.<name>` and becomes WGSL directly (no
 *   compile).
 * - `expr` is a GLSL float expression over `particle.<member>`, the `particle.*` names of
 *   {@link PARAM_BINDS}, `local.<name>`, `time` and `deltaTime`. It is compiled with the custom module compiler
 *   (`compileVfxModule`, G0c) as a one-line module file ({@link exprModuleSource}) under the
 *   compile id `xp_<module id>_<param>` (`exprCompileId`), whose `vm_xp_<module id>_<param>_module` writes the value;
 *   codegen wraps it as `xp_<module id>_<param>(&pt, &ctx)` and passes that call as the argument.
 * - The attributes an expression or a bind reads (`particle.<member>`) join the module's reads,
 *   so they go through the same attribute validation as the module's own declaration.
 * - VX1: `local.<name>` is what the last earlier enabled module of the same stage wrote (`Value`, a
 *   custom module, `PositionFromDepth`; locals.ts). A vecN is read by component in an expression
 *   (`local.uv.x`). In the generated source a local is the argument `l_<name>` and the result is
 *   `rr_out`, so ids such as `value`, `time` or `mix` do not collide. In a disabled module a param
 *   that reads a local is not compiled, checked or emitted (binding kind `off`).
 * - Errors are `<stage>.<module id>.<param>:<column>: <message>`, the column (1-based, UTF-16) inside
 *   the expression as written.
 * - The param keeps its `Lane.vp` slot (holding the default), so the slots of the other params do
 *   not move when a value switches between a number and a binding; it is not a live lane param.
 */
import type { AttributeName, ParticleMember, PortType } from './blocks';
import { PARTICLE_MEMBERS, WGSL_TYPE } from './blocks';
import type { CompiledVfxModule } from './custom-module';
import { localWgsl, missingLocalReason, type LocalLookup } from './locals';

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

const ATTRIBUTE_REF = /\b(particle|local)\.([A-Za-z_][A-Za-z0-9_]*)/g;
const LOCAL_BIND = /^local\.([A-Za-z_][A-Za-z0-9_]*)$/;

/** A rewritten expression: binds and locals replaced by their GLSL; `shifts` maps columns back. */
interface Rewritten {
  text: string;
  reads: ParticleMember[];
  /** Each `local.<name>` read, with the column of its first use. */
  locals: { name: string; column: number }[];
  /** [offset in the rewritten text, delta to add to get the original offset] from that point on. */
  shifts: { at: number; end: number; orig: number; origEnd: number }[];
  errors: { column: number; message: string }[];
}

const COMMENT = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g;

/** VS1: the expression becomes one line, so its comments go first (as spaces: columns stay). */
const blankComments = (expr: string): string => expr.replace(COMMENT, (c) => ' '.repeat(c.length));

function rewrite(written: string): Rewritten {
  const expr = blankComments(written);
  const reads = new Set<ParticleMember>();
  const locals = new Map<string, number>();
  const shifts: Rewritten['shifts'] = [];
  const errors: Rewritten['errors'] = [];
  let text = '';
  let last = 0;
  for (const m of expr.matchAll(ATTRIBUTE_REF)) {
    const name = m[2]!;
    const start = m.index;
    const replace = (repl: string): void => {
      text += expr.slice(last, start);
      last = start + m[0].length;
      shifts.push({
        at: text.length,
        end: text.length + repl.length,
        orig: start,
        origEnd: last,
      });
      text += repl;
    };
    if (m[1] === 'local') {
      replace(`l_${name}`);
      if (!locals.has(name)) locals.set(name, start + 1);
      continue;
    }
    const bind = PARAM_BINDS[`particle.${name}`];
    if (bind) {
      replace(`(${bind.glsl})`);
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
  return {
    text,
    reads: [...reads],
    locals: [...locals].map(([name, column]) => ({ name, column })),
    shifts,
    errors,
  };
}

/** The names of the `local.<name>` an expression reads. */
export const exprLocals = (expr: string): string[] => rewrite(expr).locals.map((l) => l.name);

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

const HEAD_END = '    rr_out = float(\n';

/**
 * The module file an expression compiles as (`compileVfxModule(exprCompileId(...), source)`), the
 * expression alone on its line so a diagnostic's offset maps to a column. `types`: the type of each
 * local it reads; they are the arguments between `deltaTime` and `rr_out`, in order of first use.
 */
export function exprModuleSource(
  expr: string,
  types: ReadonlyMap<string, PortType> = new Map(),
): string {
  const r = rewrite(expr);
  const reads = [
    ...r.reads.map((m) => `"particle.${m}"`),
    ...r.locals.map((l) => `"local.l_${l.name}"`),
  ].join(', ');
  const args = r.locals.map((l) => `${types.get(l.name) ?? 'float'} l_${l.name}, `).join('');
  return (
    `/* rr-module\n{"reads": [${reads}], "writes": ["local.rr_out"]}\n*/\n` +
    `void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, ${args}out float rr_out) {\n` +
    `${HEAD_END}${r.text.replace(/[\r\n]/g, ' ')}\n);\n}\n`
  );
}

/** What codegen needs for one bound param. */
export type ResolvedBinding =
  | { kind: 'bind'; name: string; wgsl: string }
  | {
      kind: 'expr';
      expr: string;
      entry: string;
      functions: string;
      wrapper: string;
      /** The WGSL of the locals it reads (`n_<writer>.<field>`), in the wrapper's argument order. */
      locals: string[];
    }
  /** VX1: reads a local in a disabled module: not checked, nothing to emit. */
  | { kind: 'off' };

/** Where a binding sits: its stage, its module's `enabled` and the locals it can read. */
export type BindingScope = {
  stage: string;
  enabled: boolean;
  local: (name: string) => LocalLookup;
};

/**
 * Check a binding (and its compile result, for `expr`) for param `param` of module `moduleId`.
 * Errors are `<message>` with `column` (1-based) for expression errors; the caller prefixes them.
 * No errors with `ok: false`: it reads a local whose writer has an error of its own.
 */
export function resolveBinding(
  moduleId: string,
  param: string,
  v: ParamBinding,
  compiled: CompiledVfxModule | undefined,
  scope: BindingScope,
):
  | { ok: true; binding: ResolvedBinding; reads: AttributeName[] }
  | { ok: false; errors: { column: number | null; message: string }[] } {
  const keys = Object.keys(v);
  if (keys.length !== 1)
    return {
      ok: false,
      errors: [{ column: null, message: 'expected exactly one of {bind} or {expr}' }],
    };
  const missing = (name: string, disabled: readonly string[]): string =>
    `reads local.${name}, but ${missingLocalReason(scope.stage, disabled)}`;
  if ('bind' in v) {
    const local = LOCAL_BIND.exec(v.bind)?.[1];
    if (local !== undefined) {
      if (!scope.enabled) return { ok: true, binding: { kind: 'off' }, reads: [] };
      const w = scope.local(local);
      if (w.kind === 'unknown') return { ok: false, errors: [] };
      if (w.kind === 'missing')
        return { ok: false, errors: [{ column: null, message: missing(local, w.disabled) }] };
      if (w.output.type !== 'float') {
        const hint = w.output.type === 'bool' ? '' : `, e.g. {"expr": "local.${local}.x"}`;
        const message = `local.${local} is ${w.output.type}; {bind} reads a float (use {expr}${hint})`;
        return { ok: false, errors: [{ column: null, message }] };
      }
      return {
        ok: true,
        binding: { kind: 'bind', name: v.bind, wgsl: localWgsl(w.module, w.output) },
        reads: [`local.${local}`],
      };
    }
    const b = PARAM_BINDS[v.bind];
    if (!b)
      return {
        ok: false,
        errors: [
          {
            column: null,
            message: `unknown bind ${JSON.stringify(v.bind)} (one of ${Object.keys(PARAM_BINDS).join(', ')}, or local.<name>)`,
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
  if (r.locals.length > 0 && !scope.enabled)
    return { ok: true, binding: { kind: 'off' }, reads: [] };
  const errors = [...r.errors];
  const types = new Map<string, PortType>();
  const locals: string[] = [];
  let unknown = false;
  for (const { name, column } of r.locals) {
    const w = scope.local(name);
    if (w.kind === 'found') {
      types.set(name, w.output.type);
      locals.push(localWgsl(w.module, w.output));
    } else if (w.kind === 'unknown') unknown = true;
    else errors.push({ column, message: missing(name, w.disabled) });
  }
  if (unknown || errors.length > 0)
    return { ok: false, errors: errors.sort((a, b) => a.column - b.column) };
  if (v.expr.trim() === '')
    return { ok: false, errors: [{ column: 1, message: 'empty expression' }] };
  if (!compiled)
    return { ok: false, errors: [{ column: null, message: 'the expression is not compiled' }] };
  if (!compiled.ok || !compiled.wgsl) {
    const source = exprModuleSource(v.expr, types);
    const start = source.indexOf(HEAD_END) + HEAD_END.length;
    const failed = compiled.diagnostics.map((d) => {
      const message = d.message.replace(/\bl_(\w+)/g, (all, name: string) =>
        types.has(name) ? `local.${name}` : all,
      );
      const at = d.location?.utf16.start;
      if (at === undefined || at < start) return { column: null, message };
      const off = Math.min(at - start, r.text.length);
      return { column: originalOffset(r, off) + 1, message };
    });
    return {
      ok: false,
      errors: failed.length > 0 ? failed : [{ column: null, message: 'does not compile' }],
    };
  }
  const id = exprCompileId(moduleId, param);
  const params = r.locals.map((l) => `, l_${l.name}: ${WGSL_TYPE[types.get(l.name)!]}`).join('');
  const args = r.locals.map((l) => `l_${l.name}, `).join('');
  const wrapper =
    `fn ${id}(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>${params}) -> f32 {\n` +
    `  var v: f32;\n  ${compiled.entry}(pt, ctx, lane.time, lane.dt, ${args}&v);\n  return v;\n}`;
  return {
    ok: true,
    binding: {
      kind: 'expr',
      expr: v.expr,
      entry: id,
      functions: compiled.wgsl,
      wrapper,
      locals,
    },
    reads: [
      ...r.reads.map((m) => `particle.${m}` as const),
      ...r.locals.map((l) => `local.${l.name}` as const),
    ],
  };
}

/** The WGSL argument of a bound param inside a kernel (`pt`, `ctx` = the kernel's particle / ctx). */
export function bindingArg(b: ResolvedBinding): string {
  if (b.kind === 'off') throw new Error('a param of a disabled module has no argument');
  if (b.kind === 'bind') return `(${b.wgsl})`;
  return `${b.entry}(&pt, &ctx${b.locals.map((l) => `, ${l}`).join('')})`;
}

export type ParamExpression = {
  moduleId: string;
  param: string;
  expr: string;
  stage: string;
  /** The module's index in its stage. */
  index: number;
  enabled: boolean;
};

/** Every `{expr}` param of an effect document. */
export function paramExpressions(input: unknown): ParamExpression[] {
  if (typeof input !== 'object' || input === null) return [];
  const out: ParamExpression[] = [];
  for (const stage of ['emitter', 'initialize', 'update', 'render']) {
    const list = (input as Record<string, unknown>)[stage];
    if (!Array.isArray(list)) continue;
    for (const [index, m] of (list as unknown[]).entries()) {
      if (typeof m !== 'object' || m === null) continue;
      const { id, params, enabled: on } = m as Record<string, unknown>;
      const enabled = on !== false;
      if (typeof id !== 'string' || typeof params !== 'object' || params === null) continue;
      for (const [param, v] of Object.entries(params))
        if (isParamBinding(v) && 'expr' in v && typeof v.expr === 'string')
          out.push({ moduleId: id, param, expr: v.expr, stage, index, enabled });
    }
  }
  return out;
}
