/**
 * M2d: folder documents (folder-docs.ts) that name a GLSL file of the same folder: `post/`,
 * `materials/`. The check of an edit with that file compiled beside the running one (never put to
 * use), the wait until the output runs the saved document, the params as `get` shows them, and the
 * registration of the methods. What a family declares and which values it takes is data
 * (`ShaderDocFamily`).
 */
import { materialParamDefaults, type MaterialDeclaration } from '@render-riff/scene';
import type { CompileResult } from '@render-riff/shader-compiler-wasm/types';
import type { CompileRequest, CompileResponse } from '../../../../shared/compiler-protocol';
import {
  DOC_SETTLE_WAIT_MS,
  type DocStepsInfo,
  type ShaderApiParam,
} from '../../../../shared/api/doc-schemas';
import { createApiError } from '../../../../shared/api/protocol';
import { lineColAt } from '../../../../shared/line-col';
import type { SketchApi } from '../../../../shared/preload-api';
import { fromCompilerDiagnostic } from '../../functions/diagnostics';
import type { ShaderDocState } from '../../host/shader-doc-state';
import { registerApiHandler, type ApiHandlerRegistry } from 'app-mcp-bridge/window';
import { bad, isRecord } from './doc-params';
import {
  folderDocSteps,
  readFolderFile,
  type FolderDoc,
  type FolderDocBuild,
  type FolderDocCheck,
  type FolderDocCompanions,
} from './folder-docs';

export type ShaderDocsDeps = {
  sketch: Pick<SketchApi, 'list' | 'load' | 'replace'>;
  /** The compiler itself, not the engine's recording one: a check leaves no trace in an export. */
  compile: (req: CompileRequest) => Promise<CompileResponse>;
  /** Tests. */
  waitMs?: number;
};

/** `T` = the parsed document, `D` = what its shader's comment declares. */
export type ShaderDocFamily<T, D> = {
  readonly api: string;
  readonly folder: string;
  readonly shaderOf: (doc: T) => string | undefined;
  /** Function id = fragment id of a shader file. */
  readonly functionIdOf: (shader: string) => string;
  /** What it is compiled as, when that depends on its text (M4T; absent: the function id). */
  readonly requestIdOf?: (shader: string, text: string) => string;
  readonly declarationOf: (result: CompileResult) => D | undefined;
  /**
   * What is wrong with the document's values. `declaration`: absent = it names no shader, null =
   * the shader does not compile.
   */
  readonly judge: (
    doc: T,
    declaration: D | null | undefined,
  ) => { errors: string[]; notes: string[] };
};

export type CheckedShader<D> = { declaration: D | null; errors: string[] };

/** Compile the shader `file` as it is on disk (or as it is about to be written: `companions`). */
export async function compileDocShader<T, D>(
  d: ShaderDocsDeps,
  family: ShaderDocFamily<T, D>,
  file: string,
  companions: FolderDocCompanions = new Map(),
): Promise<CheckedShader<D>> {
  const path = `${family.folder}/${file}`;
  const failed = (message: string) => ({ declaration: null, errors: [message] });
  const text = companions.get(file) ?? (await readFolderFile(d.sketch, family.folder, file));
  if (text === null)
    return failed(`shader: ${path} does not exist (${family.api}.create {glsl} writes one)`);
  const fragmentId = family.functionIdOf(file);
  const res = await d.compile({
    sketchPath: path,
    fragmentId: family.requestIdOf?.(file, text) ?? fragmentId,
    code: text,
    revision: 0,
  });
  if (!res.result) return failed(`${path}: not compiled: ${res.hostError ?? 'no result'}`);
  const errors = res.result.diagnostics.map((x) => {
    const m = fromCompilerDiagnostic(x, path, fragmentId);
    const at = m.range ? lineColAt(text, m.range.from) : null;
    return `${path}${at ? `:${at.line}:${at.col}` : ''}: ${m.message}`;
  });
  if (errors.length === 0 && res.result.wgsl === null) errors.push(`${path}: no WGSL produced`);
  return {
    declaration: errors.length > 0 ? null : (family.declarationOf(res.result) ?? null),
    errors,
  };
}

/** Errors of the edit; what was wrong before it, and the family's notes, are warnings. */
export async function checkShaderDoc<T, D>(
  d: ShaderDocsDeps,
  family: ShaderDocFamily<T, D>,
  next: T,
  before: T | null,
  companions: FolderDocCompanions,
): Promise<FolderDocCheck> {
  const compiled = async (doc: T, texts?: FolderDocCompanions) => {
    const file = family.shaderOf(doc);
    return file === undefined ? null : compileDocShader(d, family, file, texts);
  };
  const problems = (doc: T, s: CheckedShader<D> | null) => {
    const { errors, notes } = family.judge(doc, s === null ? undefined : s.declaration);
    return { errors: [...(s?.errors ?? []), ...errors], notes };
  };
  const shader = await compiled(next, companions);
  const now = problems(next, shader);
  let was: string[] = [];
  if (before && now.errors.length > 0) {
    const file = family.shaderOf(before);
    const same = file === family.shaderOf(next) && !(file !== undefined && companions.has(file));
    was = problems(before, same ? shader : await compiled(before)).errors;
  }
  return {
    errors: now.errors.filter((e) => !was.includes(e)),
    warnings: [...now.errors.filter((e) => was.includes(e)), ...now.notes],
  };
}

const POLL_MS = 16;
const BUILD_STATUS = {
  waiting: 'stored',
  unused: 'stored',
  ready: 'applied',
  failed: 'failed',
} as const;

/**
 * Wait until the output runs a saved document, or will not: it takes a file in at its next frame
 * and compiles a new shader off the frame path. `read` null = no engine.
 */
export async function settleShaderDoc(
  read: () => ShaderDocState | null,
  o: { api: string; overLimit: string; waitMs?: number },
): Promise<FolderDocBuild> {
  const until = performance.now() + (o.waitMs ?? DOC_SETTLE_WAIT_MS);
  for (;;) {
    const s = read();
    if (!s)
      return {
        status: 'stored',
        revision: null,
        errors: [],
        warnings: ['no engine runs in the output window: the file is written, nothing draws it'],
      };
    const { state, revision, errors, warnings } = s;
    if (state !== 'pending')
      return {
        status: BUILD_STATUS[state],
        revision,
        errors,
        warnings: state === 'waiting' ? [...warnings, o.overLimit] : warnings,
      };
    if (performance.now() >= until)
      return {
        status: 'staged',
        revision,
        errors,
        warnings: [
          ...warnings,
          `the output has not taken the edit in yet (${o.api}.get shows it later)`,
        ],
      };
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

/** The declared params as `get` lists them. */
export function shaderApiParams(declaration: MaterialDeclaration): ShaderApiParam[] {
  const defaults = materialParamDefaults(declaration);
  return declaration.params.map((p) => ({
    name: p.name,
    type: p.type,
    default: defaults.get(p.name)!,
    doc: p.doc,
    ...(p.unit === null ? {} : { unit: p.unit }),
    ...(p.min === null ? {} : { min: p.min }),
    ...(p.max === null ? {} : { max: p.max }),
    ...(p.ui === undefined ? {} : { ui: p.ui }),
  }));
}

/** The undo steps and the last edit's outcome, for `get`. */
export function docStepsInfo(d: FolderDoc<unknown>): DocStepsInfo {
  const b = d.build;
  return {
    ...folderDocSteps(d),
    ...(b ? { build: { status: b.status, revision: b.revision, errors: [...b.errors] } } : {}),
  };
}

/** The methods of a document API by short name; `S` = its documents. */
export type DocMethods<S> = Readonly<
  Record<string, (docs: S, params: unknown) => Promise<unknown>>
>;

/** Run `<api>.<method>`: the external API and the editor's `doc.call` (M3b) both do it here. */
export async function runDocMethod<S>(
  api: string,
  methods: DocMethods<S>,
  src: () => S | null,
  method: string,
  params: unknown,
): Promise<unknown> {
  const fn = Object.hasOwn(methods, method) ? methods[method] : undefined;
  if (!fn)
    throw bad(`unknown ${api} method "${method}" (${Object.keys(methods).join(', ')})`, ['method']);
  const docs = src();
  if (!docs) throw createApiError('noOutput', `the ${api} files are not available yet`);
  return fn(docs, isRecord(params) ? params : {});
}

/** Registers `<api>.<method>` for every entry. Returns unregister. */
export function registerDocMethods<S>(
  reg: ApiHandlerRegistry,
  api: string,
  methods: DocMethods<S>,
  src: () => S | null,
): () => void {
  const offs = Object.keys(methods).map((m) =>
    registerApiHandler(reg, `${api}.${m}`, (p) => runDocMethod(api, methods, src, m, p)),
  );
  return () => {
    for (const off of offs) off();
  };
}
