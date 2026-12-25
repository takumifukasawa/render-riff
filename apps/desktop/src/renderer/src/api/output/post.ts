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
import {
  DOC_APPLY_MAX_LABEL,
  DOC_APPLY_MAX_OPS,
  type DocApplyResult,
  type DocCheckResult,
  type DocStepResult,
} from '../../../../shared/api/doc-schemas';
import type {
  PostCreateResult,
  PostGetResult,
  PostListResult,
} from '../../../../shared/api/methods-post';
import { postShaderFunctionId } from '../../functions/function-table';
import {
  changedPostFile,
  statePostPass,
  statsPostPasses,
  type PostPasses,
  type PostPassInfo,
} from '../../host/post-passes';
import type { ApiHandlerRegistry } from 'app-mcp-bridge/window';
import { bad, nameOf, parseDocOps, parseLabel } from './doc-params';
import {
  applyFolderDoc,
  checkFolderDoc,
  createFolderDoc,
  createFolderDocs,
  getFolderDoc,
  listFolderDocs,
  stepFolderDoc,
  type FolderDocFamily,
  type FolderDocs,
} from './folder-docs';
import {
  checkShaderDoc,
  docStepsInfo,
  registerDocMethods,
  settleShaderDoc,
  shaderApiParams,
  type ShaderDocFamily,
  type ShaderDocsDeps,
} from './shader-docs';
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

const POST_SHADERS: ShaderDocFamily<PostFile, PostFileDeclaration> = {
  api: 'post',
  folder: POST_DIR,
  shaderOf: (f) => f.shader,
  functionIdOf: postShaderFunctionId,
  declarationOf: (r) => r.post,
  // params that cannot be live are notes
  judge: (file, declaration) => {
    const found = declaration ? postParamDecls(file, declaration).problems : [];
    return {
      errors: found.filter((p) => p.startsWith('values.')),
      notes: found.filter((p) => !p.startsWith('values.')),
    };
  },
};

export type PostDocsDeps = ShaderDocsDeps & {
  /** The running passes (null: no engine yet). */
  passes: () => PostPasses | null;
};

export type PostDocs = FolderDocs<PostFile> & { readonly passes: () => PostPasses | null };

export function createPostDocs(d: PostDocsDeps): PostDocs {
  const docs = createFolderDocs(POST_FAMILY, {
    sketch: d.sketch,
    check: (next, before, companions) => checkShaderDoc(d, POST_SHADERS, next, before, companions),
    saved: (file, text) => {
      const p = d.passes();
      if (p) changedPostFile(p, file, text);
    },
    settle: (name) =>
      settleShaderDoc(
        () => {
          const p = d.passes();
          return p && statePostPass(p, name);
        },
        {
          api: 'post',
          overLimit: `more than ${MAX_POST_FILES} post files: this one is not used until another is deleted`,
          ...(d.waitMs === undefined ? {} : { waitMs: d.waitMs }),
        },
      ),
  });
  return Object.assign(docs, { passes: d.passes });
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
    params: info?.declaration ? shaderApiParams(info.declaration) : null,
    reads: [...(info?.declaration?.reads ?? [])],
    live: Object.fromEntries(
      Object.entries(info?.values ?? {}).map(([k, v]) => [`post.${name}.${k}`, v]),
    ),
    revision: state?.revision ?? null,
    ...docStepsInfo(d),
  };
}

export async function postApply(docs: PostDocs, params: unknown): Promise<DocApplyResult> {
  const name = nameOf(params);
  const p = params as Record<string, unknown>;
  const ops = parseDocOps(p['ops'], DOC_APPLY_MAX_OPS);
  return applyFolderDoc(docs, name, ops, parseLabel(p['label'], DOC_APPLY_MAX_LABEL));
}

export async function postCheck(docs: PostDocs, params: unknown): Promise<DocCheckResult> {
  const name = nameOf(params);
  const ops = parseDocOps((params as Record<string, unknown>)['ops'], DOC_APPLY_MAX_OPS);
  return checkFolderDoc(docs, name, ops);
}

export const postUndo = (docs: PostDocs, params: unknown): Promise<DocStepResult> =>
  stepFolderDoc(docs, nameOf(params), 'undo');
export const postRedo = (docs: PostDocs, params: unknown): Promise<DocStepResult> =>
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
export const POST_METHODS: Readonly<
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
export const registerOutputPostHandlers = (
  api: ApiHandlerRegistry,
  src: () => PostDocs | null,
): (() => void) => registerDocMethods(api, 'post', POST_METHODS, src);
