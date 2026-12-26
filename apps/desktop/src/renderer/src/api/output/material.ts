/**
 * M2d: the output window's `material.*` handlers (catalogue: shared/api/methods-material.ts) over the
 * documents of `materials/` (folder-docs.ts, shader-docs.ts). This file has what is special about
 * materials: no shader is needed, the running materials (host/material-files.ts) are told what was
 * saved, and `list` / `get` say which meshes and SDF objects of the scene use one.
 */
import {
  checkMaterialTextures,
  checkMaterialValues,
  isMaterialId,
  MATERIAL_FILE_VERSION,
  materialFileName,
  materialIdOfFile,
  MATERIALS_DIR,
  MAX_MATERIAL_FILES,
  entitiesOfMaterial,
  parseMaterialFile,
  primaryType,
  resolveMaterialValues,
  resolveMeshMaterial,
  serializeMaterialFile,
  soundDeclaration,
  type Entity,
  type MaterialDeclaration,
  type MaterialFile,
} from '@render-riff/scene';
import {
  DOC_APPLY_MAX_LABEL,
  DOC_APPLY_MAX_OPS,
  type DocApplyResult,
  type DocCheckResult,
  type DocStepResult,
} from '../../../../shared/api/doc-schemas';
import {
  MATERIAL_MAX_MESHES,
  type MaterialCreateResult,
  type MaterialGetResult,
  type MaterialListResult,
} from '../../../../shared/api/methods-material';
import { MAX_FOLDER_FILES } from '../../../../shared/ipc-validation';
import { materialFunctionId } from '../../functions/function-table';
import type { Materials } from '../../host/material-files';
import { materialRequestId } from '../../host/material-variant';
import { savedMaterialFile, stateMaterial } from '../../host/material-state';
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
  compileDocShader,
  docStepsInfo,
  registerDocMethods,
  settleShaderDoc,
  shaderApiParams,
  type DocMethods,
  type ShaderDocFamily,
  type ShaderDocsDeps,
} from './shader-docs';

const MATERIAL_FAMILY: FolderDocFamily<MaterialFile> = {
  api: 'material',
  what: 'material',
  folder: MATERIALS_DIR,
  fileOf: materialFileName,
  nameOf: materialIdOfFile,
  parse: parseMaterialFile,
  serialize: serializeMaterialFile,
  // the 16 of a scene are the scene's to refuse: a project has several scenes
  maxFolderFiles: MAX_FOLDER_FILES,
};

const MATERIAL_SHADERS: ShaderDocFamily<MaterialFile, MaterialDeclaration> = {
  api: 'material',
  folder: MATERIALS_DIR,
  shaderOf: (f) => f.shader,
  functionIdOf: materialFunctionId,
  requestIdOf: materialRequestId,
  declarationOf: (r) => r.material,
  judge: (file, declared) => {
    const sound = declared && soundDeclaration(declared);
    const declaration = sound ? sound.declaration : declared;
    return {
      errors: [
        ...checkMaterialValues(file.values ?? {}, declaration),
        ...checkMaterialTextures(file.textures, declaration),
      ],
      notes: sound?.problems ?? [],
    };
  },
};

export type MaterialDocsDeps = ShaderDocsDeps & {
  /** The running materials (null: no engine yet). */
  materials: () => Materials | null;
  /** The entities of the open scene as drawn (scripts and timelines applied), both layers. */
  entities: () => readonly Entity[];
};

export type MaterialDocs = FolderDocs<MaterialFile> & { readonly from: MaterialDocsDeps };

export function createMaterialDocs(d: MaterialDocsDeps): MaterialDocs {
  const docs = createFolderDocs(MATERIAL_FAMILY, {
    sketch: d.sketch,
    check: (next, before, companions) =>
      checkShaderDoc(d, MATERIAL_SHADERS, next, before, companions),
    saved: (file, text) => {
      const m = d.materials();
      if (m) savedMaterialFile(m, file, text);
    },
    settle: (name) =>
      settleShaderDoc(
        () => {
          const m = d.materials();
          return m && stateMaterial(m, name);
        },
        {
          api: 'material',
          overLimit: `the scene names more than ${MAX_MATERIAL_FILES} materials: this one is not used`,
          ...(d.waitMs === undefined ? {} : { waitMs: d.waitMs }),
        },
      ),
  });
  return Object.assign(docs, { from: d });
}

const stateOf = (docs: MaterialDocs, name: string) => {
  const m = docs.from.materials();
  return m && stateMaterial(m, name);
};

/** The entities drawn with material `name`, by type. */
function usersOf(entities: readonly Entity[], name: string) {
  const all = entitiesOfMaterial(entities, name);
  const sdfs = all.filter((e) => primaryType(e) === 'sdf');
  const meshes = sdfs.length === 0 ? all : all.filter((e) => !sdfs.includes(e));
  return { meshes, sdfs, counts: { meshCount: meshes.length, sdfCount: sdfs.length } };
}
const listOf = (users: readonly Entity[]) =>
  users.slice(0, MATERIAL_MAX_MESHES).map((e) => ({ id: e.id, name: e.name }));

export async function materialList(docs: MaterialDocs): Promise<MaterialListResult> {
  const list = await listFolderDocs(docs);
  const entities = docs.from.entities();
  return {
    snapshot: docs.rev,
    materials: list.map(({ name, file, problem }) => ({
      name,
      status: file ? 'ok' : 'bad',
      state: stateOf(docs, name)?.state ?? 'unused',
      ...usersOf(entities, name).counts,
      ...(file?.shader === undefined ? {} : { shader: file.shader }),
      ...(problem === null ? {} : { problems: [problem] }),
    })),
  };
}

/** The declaration the values of `file` are for, and what is wrong with its files as they are. */
async function readShader(
  docs: MaterialDocs,
  file: MaterialFile,
): Promise<{ declaration: MaterialDeclaration | null | undefined; problems: string[] }> {
  const { shader } = file;
  const s =
    shader === undefined ? null : await compileDocShader(docs.from, MATERIAL_SHADERS, shader);
  const declared = s === null ? undefined : s.declaration;
  const { errors, notes } = MATERIAL_SHADERS.judge(file, declared);
  return {
    declaration: declared && soundDeclaration(declared).declaration,
    problems: [...(s?.errors ?? []), ...errors, ...notes],
  };
}

/** What a mesh without values of its own is drawn with. */
function resolvedValues(
  file: MaterialFile,
  declaration: MaterialDeclaration | null | undefined,
): Record<string, unknown> {
  const own = resolveMaterialValues(file.values ?? {}, declaration);
  const { user, ...builtin } = resolveMeshMaterial({}, own, undefined, declaration);
  return { ...builtin, ...Object.fromEntries(user ?? []) };
}

export async function materialGet(docs: MaterialDocs, params: unknown): Promise<MaterialGetResult> {
  const name = nameOf(params);
  const d = await getFolderDoc(docs, name);
  const state = stateOf(docs, name);
  const users = usersOf(docs.from.entities(), name);
  const read = d.file
    ? state?.state === 'ready' && d.file.shader !== undefined
      ? { declaration: state.declaration, problems: [] }
      : await readShader(docs, d.file)
    : null;
  const { file } = d;
  return {
    name,
    status: file ? 'ok' : 'bad',
    state: state?.state ?? 'unused',
    ...(file && read ? { material: file, values: resolvedValues(file, read.declaration) } : {}),
    problems: [
      ...new Set([
        ...(d.problem === null ? [] : [d.problem]),
        ...(state?.errors ?? []),
        ...(state?.warnings ?? []),
        ...(read?.problems ?? []),
      ]),
    ],
    params:
      read === null || read.declaration === null ? null : shaderApiParams(read.declaration ?? NONE),
    ...(read?.declaration?.textures
      ? {
          textures: read.declaration.textures.map(({ name, doc, colorSpace }) => ({
            ...{ name, doc, colorSpace },
          })),
        }
      : {}),
    ...users.counts,
    meshes: listOf(users.meshes),
    sdfs: listOf(users.sdfs),
    revision: state?.revision ?? null,
    ...docStepsInfo(d),
  };
}
const NONE: MaterialDeclaration = { doc: null, params: [] };

export async function materialApply(docs: MaterialDocs, params: unknown): Promise<DocApplyResult> {
  const name = nameOf(params);
  const p = params as Record<string, unknown>;
  const ops = parseDocOps(p['ops'], DOC_APPLY_MAX_OPS);
  return applyFolderDoc(docs, name, ops, parseLabel(p['label'], DOC_APPLY_MAX_LABEL));
}

const glslOf = (p: Record<string, unknown>): string | undefined => {
  const { glsl } = p;
  if (glsl !== undefined && (typeof glsl !== 'string' || glsl.trim() === ''))
    throw bad('glsl must be the text of the shader', ['glsl']);
  return glsl as string | undefined;
};

export async function materialCheck(docs: MaterialDocs, params: unknown): Promise<DocCheckResult> {
  const name = nameOf(params);
  const p = params as Record<string, unknown>;
  const glsl = glslOf(p);
  const ops =
    glsl !== undefined && p['ops'] === undefined ? [] : parseDocOps(p['ops'], DOC_APPLY_MAX_OPS);
  return checkFolderDoc(docs, name, ops, ({ shader }) => {
    if (glsl === undefined) return new Map();
    if (shader === undefined)
      throw bad(`material "${name}" names no shader: add {op: "set", path: ["shader"], ...}`, [
        'glsl',
      ]);
    return new Map([[shader, glsl]]);
  });
}

export const materialUndo = (docs: MaterialDocs, params: unknown): Promise<DocStepResult> =>
  stepFolderDoc(docs, nameOf(params), 'undo');
export const materialRedo = (docs: MaterialDocs, params: unknown): Promise<DocStepResult> =>
  stepFolderDoc(docs, nameOf(params), 'redo');

const CREATE_KEYS: readonly string[] = ['name', 'shader', 'glsl', 'textures', 'values'];

export async function materialCreate(
  docs: MaterialDocs,
  params: unknown,
): Promise<MaterialCreateResult> {
  const name = nameOf(params);
  if (!isMaterialId(name))
    throw bad('name must be 1 to 64 letters, digits, "_" or "-" (materials/<name>.material.json)', [
      'name',
    ]);
  const p = params as Record<string, unknown>;
  const unknown = Object.keys(p).find((k) => !CREATE_KEYS.includes(k));
  if (unknown !== undefined)
    throw bad(`unknown key ${unknown} (material.create takes ${CREATE_KEYS.join(', ')})`, [
      unknown,
    ]);
  const glsl = glslOf(p);
  const shader = p['shader'] ?? (glsl === undefined ? undefined : `${name}.glsl`);
  const { file, ...step } = await createFolderDoc(
    docs,
    name,
    {
      version: MATERIAL_FILE_VERSION,
      id: name,
      ...(shader === undefined ? {} : { shader }),
      ...(p['textures'] === undefined ? {} : { textures: p['textures'] }),
      ...(p['values'] === undefined ? {} : { values: p['values'] }),
    },
    new Map(glsl === undefined ? [] : [[String(shader), glsl]]),
  );
  return { name, material: file, ...step };
}

/** The `material.*` methods by short name. */
export const MATERIAL_METHODS: DocMethods<MaterialDocs> = {
  list: (docs) => materialList(docs),
  get: materialGet,
  create: materialCreate,
  apply: materialApply,
  undo: materialUndo,
  redo: materialRedo,
  check: materialCheck,
};

/** Registers `material.*`. Returns unregister. */
export const registerOutputMaterialHandlers = (
  api: ApiHandlerRegistry,
  src: () => MaterialDocs | null,
): (() => void) => registerDocMethods(api, 'material', MATERIAL_METHODS, src);
