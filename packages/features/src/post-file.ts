/**
 * G5P3 (decision 0046, plan post-passes.md §3): a post pass is a project file
 * `post/<id>.post.json`: which GLSL file of the same folder it runs, where in the post chain, and
 * the values of the params that file declares (`rr-post`). Pure: shared by the output
 * (host/post-passes.ts), the API and the export.
 *
 * Parsing checks the shape only, since the shader may not be compiled yet; `resolvePostValues`
 * compares the values with its declaration. Every error starts with `post/<file>: ` and names the
 * field and what it takes.
 *
 * `postParamDecls` gives the pass's live params (`post.<id>.<param>`). Their `default` is the value
 * the file asks for (else the declared one), so "back to the default" is "back to the file". A
 * `vec4` param has no live type and becomes 4 floats `<name>_x` .. `_w`, as a VFX module's does.
 */
import { declErrors, type ParamDecl, type ParamValue } from '@render-riff/params';
import {
  isPlainObject,
  MATERIAL_ID_RE,
  materialParamDefaults,
  materialParamProblem,
  meshParamsProblem,
  type MaterialDeclaration,
  type MaterialParam,
  type MaterialParamValue,
} from '@render-riff/scene';

/** The project folder of post files and their shaders. */
export const POST_DIR = 'post';
export const POST_FILE_SUFFIX = '.post.json';
export const POST_FILE_VERSION = 1;
export const MAX_POST_FILES = 16;
/** Shader names that belong to the chain's own slots (`post/grade.glsl`, `post/fullpass.glsl`). */
export const RESERVED_POST_SHADERS: readonly string[] = ['grade', 'fullpass'];

/** In chain order. */
export const POST_FILE_POINTS = ['beforeBloom', 'afterTonemap', 'final'] as const;
export type PostFilePoint = (typeof POST_FILE_POINTS)[number];

export type PostFile = {
  version: typeof POST_FILE_VERSION;
  /** = the file name's stem. */
  id: string;
  /** `<name>.glsl` in `post/`. */
  shader: string;
  point: PostFilePoint;
  /** Order within the point, small first; ties by id. Default 0. */
  priority?: number;
  /** Default true. */
  enabled?: boolean;
  /** 0 = the input, 1 (default) = the shader's result. */
  mix?: number;
  /** By param name; one that is absent has its declared default. */
  values?: Record<string, MaterialParamValue>;
};

/** What the shader compiler says a post file declares (its `PostDeclaration`). */
export type PostFileDeclaration = MaterialDeclaration & { readonly reads: readonly 'prev'[] };

export type PostFileResult = { ok: true; file: PostFile } | { ok: false; error: string };

const KEYS = ['version', 'id', 'shader', 'point', 'priority', 'enabled', 'mix', 'values'];

export const isPostId = (v: unknown): v is string =>
  typeof v === 'string' && MATERIAL_ID_RE.test(v);

/** `<id>.post.json` (throws on an invalid id). */
export function postFileName(id: string): string {
  if (!isPostId(id)) throw new Error(`invalid post pass id ${JSON.stringify(id)}`);
  return `${id}${POST_FILE_SUFFIX}`;
}

/** The pass id of a file name `<id>.post.json`, or null. */
export function postIdOfFile(file: string): string | null {
  if (!file.endsWith(POST_FILE_SUFFIX)) return null;
  const id = file.slice(0, -POST_FILE_SUFFIX.length);
  return isPostId(id) ? id : null;
}

const stemOf = (file: string) => file.slice(0, -'.glsl'.length);

/** A post pass's shader file name: `<name>.glsl` (no folder), not one of the reserved names. */
export const isPostShaderFile = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.endsWith('.glsl') &&
  isPostId(stemOf(v)) &&
  !RESERVED_POST_SHADERS.includes(stemOf(v));

function shaderProblem(v: unknown): string | null {
  if (isPostShaderFile(v)) return null;
  const name = typeof v === 'string' ? v.replace(/\.glsl$/, '') : '';
  if (RESERVED_POST_SHADERS.includes(name))
    return `shader: ${name}.glsl belongs to the built-in slot post.${name}; use another file name`;
  return `shader: expected a <name>.glsl file name in ${POST_DIR}/ (no folder)`;
}

const unless = (ok: boolean, problem: string): string | null => (ok ? null : problem);

/** What is wrong with the fields of `raw` (everything but `version` and `id`), or null. */
function fieldProblem(raw: Record<string, unknown>): string | null {
  const { point, priority, enabled, mix } = raw;
  return (
    shaderProblem(raw['shader']) ??
    unless(
      (POST_FILE_POINTS as readonly unknown[]).includes(point),
      `point: expected one of ${POST_FILE_POINTS.join(', ')}`,
    ) ??
    unless(
      priority === undefined || Number.isFinite(priority),
      'priority: expected a finite number',
    ) ??
    unless(
      enabled === undefined || typeof enabled === 'boolean',
      'enabled: expected true or false',
    ) ??
    unless(
      mix === undefined || (typeof mix === 'number' && mix >= 0 && mix <= 1),
      'mix: expected a number from 0 to 1',
    ) ??
    meshParamsProblem(raw, 'values')
  );
}

/** Parse the text of post file `file` (a name inside `post/`). */
export function parsePostFile(file: string, text: string): PostFileResult {
  const fail = (m: string): PostFileResult => ({ ok: false, error: `${POST_DIR}/${file}: ${m}` });
  const id = postIdOfFile(file);
  if (id === null)
    return fail(
      `a post file is named <id>${POST_FILE_SUFFIX} (id: ${MATERIAL_ID_RE.source.slice(1, -1)})`,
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
  if (typeof version === 'number' && version > POST_FILE_VERSION)
    return fail(
      `version: ${version} is newer than this build of RenderRiff (it reads ${POST_FILE_VERSION})`,
    );
  if (version !== POST_FILE_VERSION) return fail(`version: expected ${POST_FILE_VERSION}`);
  const unknown = Object.keys(raw).find((k) => !KEYS.includes(k));
  if (unknown !== undefined)
    return fail(`${unknown}: unknown key (a post file has ${KEYS.join(', ')})`);
  if (raw['id'] !== id)
    return fail(
      `id: ${JSON.stringify(raw['id'])} differs from the file name (expected ${JSON.stringify(id)})`,
    );
  const problem = fieldProblem(raw);
  return problem === null ? { ok: true, file: raw as PostFile } : fail(problem);
}

/** Why `value` is no value of the declared param `name`, or null. */
export function postValueProblem(
  name: string,
  value: unknown,
  declaration: PostFileDeclaration,
): string | null {
  const p = declaration.params.find((x) => x.name === name);
  if (p) return materialParamProblem(p, value);
  const names = declaration.params.map((x) => x.name);
  return `unknown param (the shader declares ${names.length > 0 ? names.join(', ') : 'none'})`;
}

/**
 * The value of every declared param: declared default < `values`. A value that does not fit is
 * skipped and named in `problems` (`values.<name>: <reason>`).
 */
export function resolvePostValues(
  values: Readonly<Record<string, unknown>>,
  declaration: PostFileDeclaration,
): { values: Map<string, MaterialParamValue>; problems: string[] } {
  const out = materialParamDefaults(declaration);
  const problems: string[] = [];
  for (const [name, value] of Object.entries(values)) {
    const reason = postValueProblem(name, value, declaration);
    if (reason !== null) problems.push(`values.${name}: ${reason}`);
    else out.set(name, value as MaterialParamValue);
  }
  return { values: out, problems };
}

/**
 * A live param and the float (floats, for a vector) of `paramsPacked` it feeds. `fixed`: the param
 * cannot be live (see `problems`), the shader gets this value.
 */
export type PostParamSlot = {
  readonly id: string;
  readonly offset: number;
  readonly fixed?: ParamValue;
};

export type PostParamDecls = {
  /** `enabled`, `mix`, then the declared params in order. */
  readonly decls: ParamDecl[];
  readonly slots: PostParamSlot[];
  readonly problems: string[];
};

const VEC4_PARTS = ['x', 'y', 'z', 'w'];

/** The live params of a pass; `declaration` null = its shader never compiled (`enabled`, `mix`). */
export function postParamDecls(
  file: PostFile,
  declaration: PostFileDeclaration | null,
): PostParamDecls {
  const group = `post ${file.id}`;
  const decls: ParamDecl[] = [
    {
      id: 'enabled',
      label: 'enabled',
      group,
      type: 'bool',
      default: file.enabled ?? true,
      midi: true,
    },
    {
      id: 'mix',
      label: 'mix',
      group,
      type: 'float',
      default: file.mix ?? 1,
      min: 0,
      max: 1,
      midi: true,
      description: "0 = the pass's input, 1 = its result",
    },
  ];
  const slots: PostParamSlot[] = [];
  if (declaration === null) return { decls, slots, problems: [] };
  const { values, problems } = resolvePostValues(file.values ?? {}, declaration);
  const add = (id: string, offset: number, decl: ParamDecl) => {
    const why = decls.some((d) => d.id === id)
      ? 'another param of the shader has this live id; rename one'
      : declErrors(decl)[0]?.replace(/^param "[^"]*": /, '');
    if (why === undefined) {
      decls.push(decl);
      slots.push({ id, offset });
      return;
    }
    problems.push(`param ${id}: ${why} (it keeps the file's value)`);
    slots.push({ id, offset, fixed: decl.default });
  };
  const declared = materialParamDefaults(declaration);
  for (const p of declaration.params) {
    const value = values.get(p.name)!;
    const outside = p.min !== null && p.max !== null && p.min > p.max;
    const why = outside ? null : materialParamProblem(p, declared.get(p.name));
    if (why !== null)
      problems.push(`param ${p.name}: declared default: ${why} (the nearest value is used)`);
    if (p.type !== 'vec4') add(p.name, p.offset, declOf(p, p.name, group, value));
    else
      VEC4_PARTS.forEach((part, i) => {
        const id = `${p.name}_${part}`;
        const one = (value as readonly number[])[i]!;
        add(id, p.offset + i, declOf({ ...p, type: 'float' }, id, group, one, false));
      });
  }
  return { decls, slots, problems };
}

/** MIDI: a float / int with both ends of its range (a channel of a vector is not offered). */
function declOf(
  p: MaterialParam,
  id: string,
  group: string,
  value: MaterialParamValue,
  bindable = true,
): ParamDecl {
  const base = {
    id,
    label: id,
    group,
    description: p.doc,
    ...(p.unit !== null ? { unit: p.unit } : {}),
  };
  const range = {
    ...(p.min !== null ? { min: p.min } : {}),
    ...(p.max !== null ? { max: p.max } : {}),
  };
  const midi = bindable && p.min !== null && p.max !== null ? { midi: true } : {};
  switch (p.type) {
    case 'bool':
      return { ...base, type: 'bool', default: value as boolean };
    case 'vec2':
      return { ...base, ...range, type: 'vec2', default: value as [number, number] };
    case 'vec3':
      return { ...base, ...range, type: 'vec3', default: value as [number, number, number] };
    case 'int':
      return { ...base, ...range, ...midi, type: 'int', default: value as number };
    default:
      return { ...base, ...range, ...midi, type: 'float', default: value as number };
  }
}

/**
 * The text of a post file: the keys in the order of `KEYS`, `values` as they are, 2 spaces, a
 * newline at the end. Reading it back gives `file`.
 */
export function serializePostFile(file: PostFile): string {
  const from = file as unknown as Record<string, unknown>;
  const out = Object.fromEntries(
    KEYS.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]),
  );
  return `${JSON.stringify(out, null, 2)}\n`;
}
