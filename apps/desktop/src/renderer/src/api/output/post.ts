/**
 * G5P4: the output window's `post.*` handlers (catalogue: shared/api/methods-post.ts) over the
 * documents of `post/` (folder-docs.ts). This file has what is special about posts: the check of an
 * edit (the shader compiled beside the running one, never put to use), the running passes
 * (host/post-passes.ts) they are told to, and what `list` / `get` add from them.
 */
import {
  isPostId,
  MAX_POST_FILES,
  parsePostFile,
  POST_DIR,
  POST_FILE_VERSION,
  postFileName,
  postIdOfFile,
  postParamDecls,
  serializePostFile,
  type PostFile,
  type PostFileDeclaration,
} from '@render-riff/features';
import { materialParamDefaults } from '@render-riff/scene';
import type { CompileRequest, CompileResponse } from '../../../../shared/compiler-protocol';
import {
  POST_APPLY_MAX_LABEL,
  POST_APPLY_MAX_OPS,
  POST_SETTLE_WAIT_MS,
  type PostApiParam,
  type PostApplyResult,
  type PostCheckResult,
  type PostCreateResult,
  type PostGetResult,
  type PostListResult,
  type PostStepResult,
} from '../../../../shared/api/methods-post';
import { createApiError } from '../../../../shared/api/protocol';
import { lineColAt } from '../../../../shared/line-col';
import type { SketchApi } from '../../../../shared/preload-api';
import { fromCompilerDiagnostic } from '../../functions/diagnostics';
import { postShaderFunctionId } from '../../functions/function-table';
import {
  changedPostFile,
  statePostPass,
  statsPostPasses,
  type PostPasses,
  type PostPassInfo,
} from '../../host/post-passes';
import { registerApiHandler, type ApiHandlerRegistry } from '../registry';
import { bad, isRecord, nameOf, parseDocOps, parseLabel } from './doc-params';
import {
  applyFolderDoc,
  checkFolderDoc,
  createFolderDoc,
  createFolderDocs,
  folderDocSteps,
  getFolderDoc,
  listFolderDocs,
  readFolderFile,
  stepFolderDoc,
  type FolderDocBuild,
  type FolderDocCheck,
  type FolderDocCompanions,
  type FolderDocFamily,
  type FolderDocs,
} from './folder-docs';
import { postBlocks } from './post-blocks';

const POST_FAMILY: FolderDocFamily<PostFile> = {
  api: 'post',
  what: 'post pass',
  folder: POST_DIR,
  fileOf: postFileName,
  nameOf: postIdOfFile,
  parse: parsePostFile,
  serialize: serializePostFile,
  maxFiles: MAX_POST_FILES,
};

export type PostDocsDeps = {
  sketch: Pick<SketchApi, 'list' | 'load' | 'replace'>;
  /** The compiler itself, not the engine's recording one: a check leaves no trace in an export. */
  compile: (req: CompileRequest) => Promise<CompileResponse>;
  /** The running passes (null: no engine yet). */
  passes: () => PostPasses | null;
  /** Tests. */
  waitMs?: number;
};

export type PostDocs = FolderDocs<PostFile> & { readonly passes: () => PostPasses | null };

export function createPostDocs(d: PostDocsDeps): PostDocs {
  const docs = createFolderDocs(POST_FAMILY, {
    sketch: d.sketch,
    check: (next, before, companions) => checkPost(d, next, before, companions),
    saved: (file, text) => {
      const p = d.passes();
      if (p) changedPostFile(p, file, text);
    },
    settle: (name) => settlePost(d, name),
  });
  return Object.assign(docs, { passes: d.passes });
}

type Shader = { declaration: PostFileDeclaration | null; errors: string[] };

/** Compile the shader file of a document as it is on disk (or as it is about to be written). */
async function compileShader(
  d: PostDocsDeps,
  file: string,
  companions: FolderDocCompanions,
): Promise<Shader> {
  const path = `${POST_DIR}/${file}`;
  const text = companions.get(file) ?? (await readFolderFile(d.sketch, POST_DIR, file));
  if (text === null)
    return {
      declaration: null,
      errors: [`shader: ${path} does not exist (post.create {glsl} writes one)`],
    };
  const fragmentId = postShaderFunctionId(file);
  const res = await d.compile({ sketchPath: path, fragmentId, code: text, revision: 0 });
  if (!res.result)
    return {
      declaration: null,
      errors: [`${path}: not compiled: ${res.hostError ?? 'no result'}`],
    };
  const errors = res.result.diagnostics.map((x) => {
    const m = fromCompilerDiagnostic(x, path, fragmentId);
    const at = m.range ? lineColAt(text, m.range.from) : null;
    return `${path}${at ? `:${at.line}:${at.col}` : ''}: ${m.message}`;
  });
  if (errors.length === 0 && res.result.wgsl === null) errors.push(`${path}: no WGSL produced`);
  return { declaration: errors.length > 0 ? null : (res.result.post ?? null), errors };
}

/** Errors of the edit; what was wrong before it, and params that cannot be live, are warnings. */
async function checkPost(
  d: PostDocsDeps,
  next: PostFile,
  before: PostFile | null,
  companions: FolderDocCompanions,
): Promise<FolderDocCheck> {
  const shader = await compileShader(d, next.shader, companions);
  const problems = (file: PostFile, s: Shader) => {
    const found = s.declaration ? postParamDecls(file, s.declaration).problems : [];
    return {
      errors: [...s.errors, ...found.filter((p) => p.startsWith('values.'))],
      notes: found.filter((p) => !p.startsWith('values.')),
    };
  };
  const now = problems(next, shader);
  const was =
    before && now.errors.length > 0
      ? problems(
          before,
          before.shader === next.shader
            ? shader
            : await compileShader(d, before.shader, companions),
        ).errors
      : [];
  return {
    errors: now.errors.filter((e) => !was.includes(e)),
    warnings: [...now.errors.filter((e) => was.includes(e)), ...now.notes],
  };
}

const POLL_MS = 16;

/** The output takes a file in at its next frame and compiles a new shader off the frame path. */
async function settlePost(d: PostDocsDeps, name: string): Promise<FolderDocBuild> {
  const until = performance.now() + (d.waitMs ?? POST_SETTLE_WAIT_MS);
  for (;;) {
    const p = d.passes();
    if (!p)
      return {
        status: 'stored',
        revision: null,
        errors: [],
        warnings: ['no engine runs in the output window: the file is written, nothing draws it'],
      };
    const { state, revision, errors, warnings } = statePostPass(p, name);
    if (state === 'waiting')
      return {
        status: 'stored',
        revision,
        errors,
        warnings: [
          ...warnings,
          `more than ${MAX_POST_FILES} post files: this one is not used until another is deleted`,
        ],
      };
    if (state !== 'pending')
      return { status: state === 'ready' ? 'applied' : 'failed', revision, errors, warnings };
    if (performance.now() >= until)
      return {
        status: 'staged',
        revision,
        errors,
        warnings: [
          ...warnings,
          'the output has not taken the edit in yet (post.get shows it later)',
        ],
      };
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

/** What the output has of a pass: `list` / `get` add it to the file. */
function runningPasses(docs: PostDocs): {
  passes: Map<string, PostPassInfo>;
  waiting: ReadonlySet<string>;
} {
  const p = docs.passes();
  if (!p) return { passes: new Map(), waiting: new Set() };
  const s = statsPostPasses(p);
  return { passes: new Map(s.passes.map((x) => [x.id, x])), waiting: new Set(s.waiting) };
}

export async function postList(docs: PostDocs): Promise<PostListResult> {
  const list = await listFolderDocs(docs);
  const { passes, waiting } = runningPasses(docs);
  return {
    snapshot: docs.rev,
    passes: list.map(({ name, file, problem }) => ({
      name,
      status: file ? 'ok' : 'bad',
      running: passes.get(name)?.on ?? false,
      ...(waiting.has(name) ? { waiting: true } : {}),
      ...(file
        ? {
            shader: file.shader,
            point: file.point,
            priority: file.priority ?? 0,
            enabled: file.enabled ?? true,
          }
        : {}),
      ...(problem === null ? {} : { problems: [problem] }),
    })),
  };
}

function paramsOf(declaration: PostFileDeclaration): PostApiParam[] {
  const defaults = materialParamDefaults(declaration);
  return declaration.params.map((p) => ({
    name: p.name,
    type: p.type,
    default: defaults.get(p.name)!,
    doc: p.doc,
    ...(p.unit === null ? {} : { unit: p.unit }),
    ...(p.min === null ? {} : { min: p.min }),
    ...(p.max === null ? {} : { max: p.max }),
  }));
}

export async function postGet(docs: PostDocs, params: unknown): Promise<PostGetResult> {
  const name = nameOf(params);
  const d = await getFolderDoc(docs, name);
  const { passes, waiting } = runningPasses(docs);
  const info = passes.get(name);
  const p = docs.passes();
  const state = p && statePostPass(p, name);
  const problems = [
    ...(d.problem === null ? [] : [d.problem]),
    ...(state?.errors ?? []),
    ...(state?.warnings ?? []),
  ];
  return {
    name,
    status: d.file ? 'ok' : 'bad',
    running: info?.on ?? false,
    ...(waiting.has(name) ? { waiting: true } : {}),
    ...(d.file ? { pass: d.file } : {}),
    problems: [...new Set(problems)],
    params: info?.declaration ? paramsOf(info.declaration) : null,
    reads: [...(info?.declaration?.reads ?? [])],
    live: Object.fromEntries(
      Object.entries(info?.values ?? {}).map(([k, v]) => [`post.${name}.${k}`, v]),
    ),
    revision: state?.revision ?? null,
    ...folderDocSteps(d),
    ...(d.build
      ? {
          build: {
            status: d.build.status,
            revision: d.build.revision,
            errors: [...d.build.errors],
          },
        }
      : {}),
  };
}

export async function postApply(docs: PostDocs, params: unknown): Promise<PostApplyResult> {
  const name = nameOf(params);
  const p = params as Record<string, unknown>;
  const ops = parseDocOps(p['ops'], POST_APPLY_MAX_OPS);
  return applyFolderDoc(docs, name, ops, parseLabel(p['label'], POST_APPLY_MAX_LABEL));
}

export async function postCheck(docs: PostDocs, params: unknown): Promise<PostCheckResult> {
  const name = nameOf(params);
  const ops = parseDocOps((params as Record<string, unknown>)['ops'], POST_APPLY_MAX_OPS);
  return checkFolderDoc(docs, name, ops);
}

export const postUndo = (docs: PostDocs, params: unknown): Promise<PostStepResult> =>
  stepFolderDoc(docs, nameOf(params), 'undo');
export const postRedo = (docs: PostDocs, params: unknown): Promise<PostStepResult> =>
  stepFolderDoc(docs, nameOf(params), 'redo');

const CREATE_KEYS = [
  'name',
  'point',
  'shader',
  'glsl',
  'priority',
  'enabled',
  'mix',
  'values',
] as const;

export async function postCreate(docs: PostDocs, params: unknown): Promise<PostCreateResult> {
  const name = nameOf(params);
  if (!isPostId(name))
    throw bad('name must be 1 to 64 letters, digits, "_" or "-" (post/<name>.post.json)', ['name']);
  const p = params as Record<string, unknown>;
  const unknown = Object.keys(p).find((k) => !(CREATE_KEYS as readonly string[]).includes(k));
  if (unknown !== undefined)
    throw bad(`unknown key ${unknown} (post.create takes ${CREATE_KEYS.join(', ')})`, [unknown]);
  const { glsl } = p;
  if (glsl !== undefined && (typeof glsl !== 'string' || glsl.trim() === ''))
    throw bad('glsl must be the text of the shader', ['glsl']);
  const shader = p['shader'] ?? `${name}.glsl`;
  const doc: Record<string, unknown> = {
    version: POST_FILE_VERSION,
    id: name,
    shader,
    point: p['point'],
    enabled: p['enabled'] ?? false,
  };
  for (const k of ['priority', 'mix', 'values']) if (p[k] !== undefined) doc[k] = p[k];
  const { file, ...step } = await createFolderDoc(
    docs,
    name,
    doc,
    new Map(typeof glsl === 'string' ? [[String(shader), glsl]] : []),
  );
  return { name, pass: file, ...step };
}

/** The `post.*` methods by short name. */
const POST_METHODS: Readonly<
  Record<string, (docs: PostDocs, params: unknown) => Promise<unknown>>
> = {
  list: (docs) => postList(docs),
  get: postGet,
  create: postCreate,
  apply: postApply,
  undo: postUndo,
  redo: postRedo,
  check: postCheck,
  blocks: async () => postBlocks(),
};

/** Registers `post.*`. Returns unregister. */
export function registerOutputPostHandlers(
  api: ApiHandlerRegistry,
  src: () => PostDocs | null,
): () => void {
  const offs = Object.entries(POST_METHODS).map(([m, fn]) =>
    registerApiHandler(api, `post.${m}`, (p) => {
      const docs = src();
      if (!docs) throw createApiError('noOutput', 'the post files are not available yet');
      return fn(docs, isRecord(p) ? p : {});
    }),
  );
  return () => {
    for (const off of offs) off();
  };
}
