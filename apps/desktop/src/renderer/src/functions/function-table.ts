// F6-4: the app's editable functions as data, shared by the editor (`editor/functions/`: the
// registry, sessions, switcher) and the output side (`stage3/function-apply.ts`, the host's user
// passes, SDF maps, frame capture): ids, each function's sketch / file / default GLSL, the
// project's function file map and the apply result shape. Neutral: no React, no editor state, so
// the output side imports it without pulling the editor in. `editor/functions/app-functions.ts`
// and `registry.ts` re-export it.
import {
  DEFAULT_FIELD_UPDATE,
  DEFAULT_FULL_PASS_GLSL,
  DEFAULT_GRADE_GLSL,
  DEFAULT_SDF_MAP_GLSL,
  DEFAULT_SURFACE_GLSL,
  DEFAULT_VFX_MODULE_GLSL,
  isPostShaderFile,
  POST_DIR,
} from '@render-riff/features';
import {
  isMaterialShaderFile,
  isSdfMapFile,
  MATERIALS_DIR,
  SDF_MAP_SKETCH,
} from '@render-riff/scene';
import { MATERIAL_FRAGMENT_PREFIX, POST_FRAGMENT_PREFIX } from '../../../shared/compiler-protocol';
import { sanitizeFunctionFiles, type FunctionFiles } from '../../../shared/function-files';
import { vfxModuleFileOfPath } from '../../../shared/project-rename-refs';
import type { ApplyOutcome } from '../live/apply-controller';
import type { EditorDiagnostic } from '../editor/diagnostics';

/** What the editor needs back from an apply. */
export interface FunctionApplyResult {
  /**
   * `applied` / `compile-failed` / `gpu-failed` / `stale` ... (ApplyOutcomeStatus), or `queued`:
   * the target is not running (e.g. the stage-3 view is closed); the text is kept and applied when
   * it starts.
   */
  status: string;
  /** Diagnostics of that revision; null = stale (nothing to show). */
  diagnostics: readonly EditorDiagnostic[] | null;
}

export interface EditableFunction {
  /** Stable id, e.g. `free-particles.acceleration`, `vfx.pointcloud.update`. */
  readonly id: string;
  /** Switcher label. */
  readonly label: string;
  /** Group heading in the switcher (e.g. `Stage 1`, `VFX lane`). */
  readonly group: string;
  /** `sketches/<sketch>/<file>` (sketch name = directory). */
  readonly sketch: string;
  readonly file: string;
  /** Text written to the file on first load. */
  defaultText(): string;
  /** Compile + swap `text`. */
  apply(text: string): Promise<FunctionApplyResult>;
}

/** Display path of a function's file (diagnostics, switcher tooltip). */
export const functionPath = (f: Pick<EditableFunction, 'sketch' | 'file'>): string =>
  `sketches/${f.sketch}/${f.file}`;
export const FREE_PARTICLES_FUNCTION_ID = 'free-particles.acceleration';

export const FIELD_FUNCTION_ID = 'field.fieldUpdate';

export const POST_GRADE_FUNCTION_ID = 'post.grade';

export const POST_FULLPASS_FUNCTION_ID = 'post.fullpass';

/** T416: the function id of an SDF map file (`sphere.glsl` -> `sdf.sphere`). */
export const sdfMapFunctionId = (file: string): string => `sdf.${file.replace(/\.glsl$/, '')}`;
/** The map file of an `sdf.<name>` function id (null = not one). */
export function sdfMapFileOf(id: string): string | null {
  if (!id.startsWith('sdf.')) return null;
  const file = `${id.slice('sdf.'.length)}.glsl`;
  return isSdfMapFile(file) ? file : null;
}

/** M2b: the function id of a material's GLSL file (`stripes.glsl` -> `material.stripes`). */
export const materialFunctionId = (file: string): string =>
  `${MATERIAL_FRAGMENT_PREFIX}${file.replace(/\.glsl$/, '')}`;
/** The GLSL file (a name inside `materials/`) of a `material.<name>` function id (null = not one). */
export function materialShaderFileOf(id: string): string | null {
  if (!id.startsWith(MATERIAL_FRAGMENT_PREFIX)) return null;
  const file = `${id.slice(MATERIAL_FRAGMENT_PREFIX.length)}.glsl`;
  return isMaterialShaderFile(file) ? file : null;
}

/** G5P3: the function id of a post pass's GLSL file (`scanlines.glsl` -> `post.scanlines`). */
export const postShaderFunctionId = (file: string): string =>
  `${POST_FRAGMENT_PREFIX}${file.replace(/\.glsl$/, '')}`;
/**
 * The GLSL file (a name inside `post/`) of a `post.<name>` function id (null = not one; `post.grade`
 * and `post.fullpass` are the chain's own slots).
 */
export function postShaderFileOf(id: string): string | null {
  if (!id.startsWith(POST_FRAGMENT_PREFIX)) return null;
  const file = `${id.slice(POST_FRAGMENT_PREFIX.length)}.glsl`;
  return isPostShaderFile(file) ? file : null;
}

/** G2a-2: the sketch folder of the custom module files (`vfx/<name>.glsl`, beside the effect files). */
export const VFX_MODULE_SKETCH = 'vfx';
const VFX_MODULE_PREFIX = 'vfxModule.';
/** Whether `file` (a name inside `vfx/`) can be a custom module file. */
export const isVfxModuleFile = (file: string): boolean =>
  vfxModuleFileOfPath(`${VFX_MODULE_SKETCH}/${file}`) === file;
/** The function id of module file `file` (`pointcloudUpdate.glsl` -> `vfxModule.pointcloudUpdate`). */
export const vfxModuleFunctionId = (file: string): string =>
  `${VFX_MODULE_PREFIX}${file.replace(/\.glsl$/, '')}`;
/** The module file of a `vfxModule.<name>` function id (null = not one). */
export function vfxModuleFileOf(id: string): string | null {
  if (!id.startsWith(VFX_MODULE_PREFIX)) return null;
  const file = `${id.slice(VFX_MODULE_PREFIX.length)}.glsl`;
  return isVfxModuleFile(file) ? file : null;
}
/** The module file of a project path `vfx/<name>.glsl` (null = not one). */
export function vfxModuleOfPath(path: string): string | null {
  const [dir, file, ...rest] = path.split('/');
  return dir === VFX_MODULE_SKETCH &&
    file !== undefined &&
    rest.length === 0 &&
    isVfxModuleFile(file)
    ? file
    : null;
}
/** Functions whose file is their identity (no entry in the project's function file map). */
export const fileIsIdentity = (id: string): boolean =>
  id.startsWith('sdf.') ||
  id.startsWith(MATERIAL_FRAGMENT_PREFIX) ||
  postShaderFileOf(id) !== null ||
  id.startsWith(VFX_MODULE_PREFIX);

export const toResult = (o: ApplyOutcome | null): FunctionApplyResult =>
  o === null
    ? { status: 'queued', diagnostics: null }
    : { status: o.status, diagnostics: o.diagnostics };

export const QUEUED = async (): Promise<FunctionApplyResult> => ({
  status: 'queued',
  diagnostics: null,
});

/** The stage-1 function; `apply` is the Engine's apply controller (created by the app). */
export function freeParticlesFunction(
  apply: (text: string) => Promise<ApplyOutcome> | undefined,
  defaultText: () => string,
): EditableFunction {
  return {
    id: FREE_PARTICLES_FUNCTION_ID,
    label: 'Free particles · acceleration',
    group: 'Stage 1',
    sketch: 'default',
    file: 'acceleration.glsl',
    defaultText,
    apply: async (text) => toResult((await apply(text)) ?? null),
  };
}

/**
 * Routes an apply to the engine side (UI registry: the `function.apply` protocol request; on the
 * output side and in unit tests `stage3/function-apply.ts` `directRoute`). Absent = queued: this
 * module never reaches the engine side itself (the editor window imports it, T411).
 */
export type FunctionRoute = (id: string, text: string) => Promise<FunctionApplyResult>;

/**
 * G2a-2: a custom module file `sketches/vfx/<file>` an effect names (slot `vfx.customModule`).
 * Apply = the effects naming the file are checked with the text and their lanes rebuilt (engine
 * side); a compile error is on the module file's line. New files start from `DEFAULT_VFX_MODULE_GLSL`.
 */
export function vfxModuleFunction(file: string, route?: FunctionRoute): EditableFunction {
  const id = vfxModuleFunctionId(file);
  return {
    id,
    label: `VFX module · ${file.replace(/\.glsl$/, '')}`,
    group: 'VFX module',
    sketch: VFX_MODULE_SKETCH,
    file,
    defaultText: () => DEFAULT_VFX_MODULE_GLSL,
    apply: route ? (text) => route(id, text) : QUEUED,
  };
}

/**
 * The 3D grid field's `fieldUpdate` (T308): `sketches/field/fieldUpdate.glsl`, compile kind
 * `fieldUpdate` (fragment id `fieldUpdate`), applied through the stage-3 field pass
 * (`stage3/field/active-field.ts`, queued while the view is closed).
 */
export function fieldFunction(
  defaultText: string = DEFAULT_FIELD_UPDATE,
  route?: FunctionRoute,
): EditableFunction {
  return {
    id: FIELD_FUNCTION_ID,
    label: 'Field · fieldUpdate',
    group: 'Field',
    sketch: 'field',
    file: 'fieldUpdate.glsl',
    defaultText: () => defaultText,
    apply: route ? (text) => route(FIELD_FUNCTION_ID, text) : QUEUED,
  };
}

/** The post chain's `grade()` slot (T409): `sketches/post/grade.glsl`, fragment id `grade`. */
export function postGradeFunction(route?: FunctionRoute): EditableFunction {
  return {
    id: POST_GRADE_FUNCTION_ID,
    label: 'Post · grade',
    group: 'Post',
    sketch: 'post',
    file: 'grade.glsl',
    defaultText: () => DEFAULT_GRADE_GLSL,
    apply: route ? (text) => route(POST_GRADE_FUNCTION_ID, text) : QUEUED,
  };
}

/** The full fragment-shader pass (T409): `sketches/post/fullpass.glsl`, fragment id `fragmentPass`. */
export function postFullPassFunction(route?: FunctionRoute): EditableFunction {
  return {
    id: POST_FULLPASS_FUNCTION_ID,
    label: 'Post · full fragment pass',
    group: 'Post',
    sketch: 'post',
    file: 'fullpass.glsl',
    defaultText: () => DEFAULT_FULL_PASS_GLSL,
    apply: route ? (text) => route(POST_FULLPASS_FUNCTION_ID, text) : QUEUED,
  };
}

/**
 * An SDF object's `map(p)` file (T416): `sketches/sdf/<file>`, fragment id `map` (template
 * `fragmentSdf`), applied on the engine side (host/sdf-maps.ts). New files start from
 * `DEFAULT_SDF_MAP_GLSL` (a sphere).
 */
export function sdfMapFunction(file: string, route?: FunctionRoute): EditableFunction {
  const id = sdfMapFunctionId(file);
  return {
    id,
    label: `SDF · ${file.replace(/\.glsl$/, '')}`,
    group: 'SDF',
    sketch: SDF_MAP_SKETCH,
    file,
    defaultText: () => DEFAULT_SDF_MAP_GLSL,
    apply: route ? (text) => route(id, text) : QUEUED,
  };
}

/**
 * M2c: a material's GLSL file `sketches/materials/<file>` (fragment id = the function id, template
 * `fragmentMaterial`), applied on the engine side (host/material-files.ts). New files start from
 * `DEFAULT_SURFACE_GLSL` (the material's values as they are).
 */
export function materialFunction(file: string, route?: FunctionRoute): EditableFunction {
  const id = materialFunctionId(file);
  return {
    id,
    label: `Material · ${file.replace(/\.glsl$/, '')}`,
    group: 'Material',
    sketch: MATERIALS_DIR,
    file,
    defaultText: () => DEFAULT_SURFACE_GLSL,
    apply: route ? (text) => route(id, text) : QUEUED,
  };
}

const DEFAULT_POST_GLSL = `// post(): one pass of the post chain, named by a <id>.post.json of this folder. \`color\` is the
// picture so far (linear RGB), \`uv\` is 0..1 from the top left.
vec3 post(vec3 color, vec2 uv) {
    return color;
}
`;

/**
 * G5P3: a post pass's GLSL file `sketches/post/<file>` (fragment id = the function id, template
 * `fragmentPost`), applied on the engine side (host/post-passes.ts).
 */
export function postShaderFunction(file: string, route?: FunctionRoute): EditableFunction {
  const id = postShaderFunctionId(file);
  return {
    id,
    label: `Post · ${file.replace(/\.glsl$/, '')}`,
    group: 'Post',
    sketch: POST_DIR,
    file,
    defaultText: () => DEFAULT_POST_GLSL,
    apply: route ? (text) => route(id, text) : QUEUED,
  };
}

/**
 * PB07 (Q130): the project's function file map (`settings.functionFiles`, read by main). A fixed
 * function (field / post) listed here uses that file instead of its built-in
 * path. Set once per window before the functions are built (the editor's boot, the stage-3
 * loaders); a function without an entry keeps its default, so an older project is unchanged.
 */
let functionFiles: FunctionFiles = {};

export function setFunctionFiles(raw: unknown): void {
  functionFiles = sanitizeFunctionFiles(raw);
}

/** `fn` reading / writing the file the project map gives it (`fn` itself when the map has no usable entry for it). */
export function mappedFunction(fn: EditableFunction): EditableFunction {
  const path = functionFiles[fn.id];
  if (path === undefined) return fn;
  const [sketch, file] = path.split('/');
  return sketch === undefined || file === undefined ? fn : { ...fn, sketch, file };
}

/**
 * The absolute path of a compiler label (`sketches/<sketch>/<file>`, `/`-separated) under the
 * project folder `root`: the folder IS the sketches root (`<root>/<sketch>/<file>`), so the
 * label's `sketches/` is dropped. The folder's own separator is used; an unknown root or an
 * absolute label stays as it is.
 */
export function absoluteFile(root: string | null, label: string): string {
  if (root === null || label.startsWith('/') || /^[A-Za-z]:[\\/]/.test(label)) return label;
  const file = label.replace(/^sketches\//, '');
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  const rel = sep === '/' ? file : file.replaceAll('/', sep);
  return root.endsWith(sep) ? `${root}${rel}` : `${root}${sep}${rel}`;
}
