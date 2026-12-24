/**
 * M2c (plan f4-materials.md D5): one GLSL slot `scene.surface` used to draw every mesh. On project
 * open, a project whose file of that slot was edited gets `materials/default.material.json` with
 * that file as its shader: the material of every mesh that names none, so the picture stays.
 *
 * - The file: `settings.functionFiles["scene.surface"]`, else `materials/surface.glsl`. Only the
 *   file on disk counts. Absent, or the default text apart from comments and whitespace: nothing
 *   is written.
 * - A material names its shader inside `materials/`: a file elsewhere is copied there under a free
 *   name (the original stays, nothing is overwritten).
 * - `values` stay out of the material: the slot's template started from the values of the built-in
 *   material (surface-migration.test.ts compares them).
 * - `project.json` then loses the function file row and gets `settings.surfaceMigrated`, so a user
 *   who deletes `default.material.json` keeps the built-in look at the next open.
 * - All or nothing: when a write fails, what this run wrote is removed again and the reason is
 *   reported.
 * - F4R: a project with nothing to convert gets the mark too, in one write at its first open, and so
 *   does a new one (project-new.ts): a `materials/surface.glsl` made later is a shader like any
 *   other. That write is silent, also when it fails (the next open looks again).
 * - F4R: a run that was stopped part way is finished by the next one: a copy of the shader that is
 *   there is used, and a `default.material.json` of the slot's shader only needs the mark.
 * - A project with any `*.material.json` in `materials/` uses materials already and is left alone (its
 *   `surface.glsl` may be the shader of a named material; no release had both files and the slot).
 * Plain data + functions.
 */
import { mkdir, readdir, readFile, rename, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_SURFACE_GLSL } from '@render-riff/features';
import {
  DEFAULT_MATERIAL_ID,
  isMaterialShaderFile,
  MATERIAL_FILE_SUFFIX,
  MATERIAL_FILE_VERSION,
  materialFileName,
  MATERIALS_DIR,
  parseMaterialFile,
  serializeMaterialFile,
} from '@render-riff/scene';
import { FUNCTION_FILES_KEY, functionFilesOf } from '../shared/function-files';
import { MAX_CODE_BYTES } from '../shared/ipc-validation';
import type { ProjectNote } from '../shared/project-switch';
import { readProject, updateProjectSettings } from './project-function-files';
import { assertRealInside, projectPath } from './project-root';

const SURFACE_ID = 'scene.surface';
const SURFACE_PATH = `${MATERIALS_DIR}/surface.glsl`;
/** `project.json` `settings`: this project has no `scene.surface` to convert (any more). */
export const SURFACE_MIGRATED_KEY = 'surfaceMigrated';

/**
 * `text` without comments, every run of whitespace one space, and none beside punctuation. GLSL has
 * no strings, but a quoted text is kept as it is (comment marks inside it are not comments).
 */
export function glslCode(text: string): string {
  return text
    .replace(/"[^"\n]*"|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, (m) => (m.startsWith('"') ? m : ' '))
    .split(/("[^"\n]*")/)
    .map((part, i) =>
      i % 2 === 1 ? part : part.replace(/\s+/g, ' ').replace(/ ?([^\w ]) ?/g, '$1'),
    )
    .join('')
    .trim();
}

/** Whether a `scene.surface` text does something else than the default one. */
export const isEditedSurface = (text: string): boolean =>
  glslCode(text) !== glslCode(DEFAULT_SURFACE_GLSL);

const isCode = (e: unknown, ...codes: string[]) =>
  codes.includes((e as NodeJS.ErrnoException | null)?.code ?? '');
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `settings` after the migration: no `scene.surface` row (the other rows as they are). */
function migratedSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...settings, [SURFACE_MIGRATED_KEY]: true };
  const files = settings[FUNCTION_FILES_KEY];
  if (isObject(files) && SURFACE_ID in files) {
    const rest = { ...files };
    delete rest[SURFACE_ID];
    if (Object.keys(rest).length > 0) next[FUNCTION_FILES_KEY] = rest;
    else delete next[FUNCTION_FILES_KEY];
  }
  return next;
}

const markedSettings = (settings: Record<string, unknown>): Record<string, unknown> => ({
  ...settings,
  [SURFACE_MIGRATED_KEY]: true,
});

/** The text of the project file `path`, null = there is none. */
async function readSurface(root: string, path: string): Promise<string | null> {
  const abs = projectPath(root, ...path.split('/'));
  try {
    await assertRealInside(root, abs);
    const { size } = await stat(abs);
    if (size > MAX_CODE_BYTES) throw new Error(`too large (${size} bytes)`);
    return await readFile(abs, 'utf8');
  } catch (e) {
    if (isCode(e, 'ENOENT', 'ENOTDIR')) return null;
    throw e;
  }
}

/**
 * `text` as a file `materials/<stem>.glsl` (`-2`, `-3`, ... when taken by another text): its name.
 * `made`: it was not there (a run that was stopped may have left it).
 */
async function shaderCopy(
  dir: string,
  path: string,
  text: string,
): Promise<{ file: string; made: boolean }> {
  const stem = path.slice(path.lastIndexOf('/') + 1).replace(/\.glsl$/, '');
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    // a material's shader name has at most 64 characters
    const file = `${stem.slice(0, 64 - suffix.length)}${suffix}.glsl`;
    try {
      await writeFile(join(dir, file), text, { encoding: 'utf8', flag: 'wx' });
      return { file, made: true };
    } catch (e) {
      if (!isCode(e, 'EEXIST')) throw e;
      if ((await readFile(join(dir, file), 'utf8').catch(() => null)) === text)
        return { file, made: false };
      if (n >= 1000) throw e;
    }
  }
}

/** Whether `materials/default.material.json` is the one a run made for the slot's file `path`. */
async function madeBefore(root: string, path: string, text: string): Promise<boolean> {
  const file = materialFileName(DEFAULT_MATERIAL_ID);
  const json = await readSurface(root, `${MATERIALS_DIR}/${file}`).catch(() => null);
  const r = json === null ? null : parseMaterialFile(file, json);
  const shader = r?.ok ? r.file.shader : undefined;
  if (shader === undefined) return false;
  const made = `${MATERIALS_DIR}/${shader}`;
  if (made === path) return true;
  return (
    !path.startsWith(`${MATERIALS_DIR}/`) &&
    (await readSurface(root, made).catch(() => null)) === text
  );
}

/** Run once per app start, before a window reads the project. Returns what the Console says. */
export async function migrateSceneSurface(root: string): Promise<ProjectNote[]> {
  let path = SURFACE_PATH;
  /** Undo steps of what was written, newest last. */
  const undo: (() => Promise<unknown>)[] = [];
  try {
    const project = await readProject(root).catch((e: unknown) => {
      if (isCode(e, 'ENOENT')) return null;
      throw e;
    });
    const settings = project?.ok ? project.project.settings : {};
    if (settings[SURFACE_MIGRATED_KEY] === true) return [];
    path = functionFilesOf(settings)[SURFACE_ID] ?? SURFACE_PATH;
    const text = await readSurface(root, path);
    // `updateProjectSettings` answers with a problem instead of failing: nobody is told
    const mark = async (change: typeof markedSettings): Promise<ProjectNote[]> => {
      if (project?.ok) await updateProjectSettings(root, change);
      return [];
    };
    if (text === null || !isEditedSurface(text)) return await mark(markedSettings);

    const dir = projectPath(root, MATERIALS_DIR);
    const target = join(dir, materialFileName(DEFAULT_MATERIAL_ID));
    await assertRealInside(root, dir);
    const entries = await readdir(dir).catch((e: unknown) => {
      if (isCode(e, 'ENOENT')) return [];
      throw e;
    });
    if (entries.some((f) => f.endsWith(MATERIAL_FILE_SUFFIX)))
      return await mark((await madeBefore(root, path, text)) ? migratedSettings : markedSettings);
    if ((await mkdir(dir, { recursive: true })) !== undefined) undo.push(() => rmdir(dir));

    const [folder, name] = path.split('/') as [string, string];
    let shader = name;
    if (folder !== MATERIALS_DIR || !isMaterialShaderFile(name)) {
      const copy = await shaderCopy(dir, path, text);
      shader = copy.file;
      if (copy.made) undo.push(() => unlink(join(dir, copy.file)));
    }
    const tmp = `${target}.${process.pid}.tmp`;
    undo.push(() => unlink(tmp));
    await writeFile(
      tmp,
      serializeMaterialFile({ version: MATERIAL_FILE_VERSION, id: DEFAULT_MATERIAL_ID, shader }),
      'utf8',
    );
    await rename(tmp, target);
    undo.push(() => unlink(target));
    const { problem } = await updateProjectSettings(root, migratedSettings);
    if (problem !== null) throw new Error(problem);

    const made = `${MATERIALS_DIR}/${materialFileName(DEFAULT_MATERIAL_ID)}`;
    const copied =
      shader === name && folder === MATERIALS_DIR
        ? ''
        : ` ${path} was copied to ${MATERIALS_DIR}/${shader}, where a material's shader must be; edit the copy from now on (the original is not used any more).`;
    return [
      {
        level: 'info',
        message: `The mesh surface() of this project is a material now: ${made} was created with the shader ${shader}. Every mesh without a material uses it.${copied}`,
      },
    ];
  } catch (e) {
    for (const step of undo.reverse()) await step().catch(() => {});
    return [
      {
        level: 'error',
        message: `${path} could not be turned into a material (${errText(e)}). Nothing was changed; meshes without a material have the built-in look.`,
      },
    ];
  }
}
