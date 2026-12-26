/**
 * PF01 (review spec F1, decision 0016 Q124): who uses a file, over every saved scene of the
 * project (`scenes/*.scene.json`), so the Project panel's Rename / Delete warning names users in
 * any scene, not only the open one. Read-only and on demand (the panel asks when Rename / Delete
 * runs); bounded: at most `maxScenes` files, each under the scene file cap, within `deadlineMs`. What
 * was not read is said in `incomplete` (the panel then warns that the check is partial).
 * The renderer adds the open scene's in-memory references (unsaved edits) and the editable
 * functions' files itself. References are never rewritten here (Q124 is still open).
 */
import { readFile, stat } from 'node:fs/promises';
import {
  MAX_SCENE_FILE_BYTES,
  POST_LUT_PATH_ID,
  POST_PROCESS_ACTOR,
  parseSceneFile,
  sceneFileName,
  postFieldRaw,
  primaryData,
  primaryType,
  type JsonObject,
  type Scene,
} from '@render-riff/scene';
import './scene-registry'; // V6R01: the built-in extensions' scene types
import type { ProjectFileRef, ProjectRefsResult } from '../shared/project-files';
import { meshMaterialRefs } from '../shared/project-material-refs';
import { DOC_FOLDERS, docOfParam } from '../shared/project-doc-folders';
import { texturePath, texturesOfDoc } from '../shared/project-texture-refs';
import { listDocFiles, readDocFile } from './project-doc-files';
import { readProjectMidiTargets } from './project-midi';
import { assertRealInside } from './project-root';
import { listSceneNames, scenePath } from './scene-file';

export const MAX_SCANNED_SCENES = 200;
export const SCAN_DEADLINE_MS = 2000;

export type ScanOptions = {
  maxScenes?: number;
  deadlineMs?: number;
  /** Clock (tests). */
  now?: () => number;
};

/** The files `scene` uses: SDF objects' maps (`sdf/<map>`), Post Process Volumes' LUTs, materials. */
export function sceneRefsOf(scene: Scene, sceneName: string): ProjectFileRef[] {
  const out: ProjectFileRef[] = [];
  const where = ` in scene "${sceneName}"`;
  for (const e of scene.entities) {
    const type = primaryType(e);
    const data: JsonObject = primaryData(e) ?? {};
    if (type === 'sdf' && typeof data['map'] === 'string')
      out.push({
        path: `sdf/${data['map']}`,
        by: `SDF object "${e.name}"${where}`,
        scene: sceneName,
      });
    if (type === POST_PROCESS_ACTOR) {
      const lut = postFieldRaw(data, POST_LUT_PATH_ID);
      if (typeof lut === 'string' && lut !== '')
        out.push({ path: lut, by: `Post Process Volume "${e.name}"${where}`, scene: sceneName });
    }
  }
  for (const r of meshMaterialRefs(scene))
    out.push({ ...r, by: `${r.by}${where}`, scene: sceneName });
  return out;
}

/**
 * G5P4: who uses the files of the document folders: the documents their shaders (M4U: and images), the MIDI slots the
 * documents whose params they drive (`scene` ''). The timelines are the editor's to add.
 */
async function docFolderRefs(root: string, unread: string[]): Promise<ProjectFileRef[]> {
  const out: ProjectFileRef[] = [];
  for (const f of DOC_FOLDERS)
    for (const name of await listDocFiles(root, f)) {
      try {
        const doc = JSON.parse(await readDocFile(root, f, name)) as { shader?: unknown } | null;
        const by = `${f.what} "${name.slice(0, -f.suffix.length)}"`;
        if (typeof doc?.shader === 'string')
          out.push({ path: `${f.folder}/${doc.shader}`, by, scene: '' });
        if (f.images)
          for (const file of texturesOfDoc(doc))
            out.push({ path: texturePath(file), by, scene: '' });
      } catch (e) {
        unread.push(`${f.folder}/${name} (${e instanceof Error ? e.message : String(e)})`);
      }
    }
  const { overrides } = await readProjectMidiTargets(root);
  for (const [slot, id] of Object.entries(overrides)) {
    const path = id === null ? null : docOfParam(id);
    if (path !== null) out.push({ path, by: `MIDI slot ${Number(slot) + 1} (${id})`, scene: '' });
  }
  return out;
}

async function readScene(root: string, name: string): Promise<Scene | string> {
  const path = scenePath(root, name);
  try {
    await assertRealInside(root, path);
    const { size } = await stat(path);
    if (size > MAX_SCENE_FILE_BYTES) return 'too large';
    const r = parseSceneFile(await readFile(path, 'utf8'), {}, sceneFileName(name));
    return r.ok ? r.scene : r.problem;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export async function scanSceneRefs(
  root: string,
  opts: ScanOptions = {},
): Promise<ProjectRefsResult> {
  const max = opts.maxScenes ?? MAX_SCANNED_SCENES;
  const deadlineMs = opts.deadlineMs ?? SCAN_DEADLINE_MS;
  const now = opts.now ?? Date.now;
  const start = now();
  const names = await listSceneNames(root);
  const refs: ProjectFileRef[] = [];
  const unread: string[] = [];
  const todo = names.slice(0, max);
  let notes: string[] = [];
  if (names.length > max)
    notes.push(`only the first ${max} of ${names.length} scenes were checked`);
  for (let i = 0; i < todo.length; i++) {
    if (now() - start > deadlineMs) {
      notes.push(`checking the scenes took too long (${todo.length - i} not checked)`);
      break;
    }
    const name = todo[i]!;
    const scene = await readScene(root, name);
    if (typeof scene === 'string') {
      const file = sceneFileName(name);
      unread.push(scene.startsWith(`${file}: `) ? scene : `${file} (${scene})`);
    } else refs.push(...sceneRefsOf(scene, name));
  }
  refs.push(...(await docFolderRefs(root, unread)));
  if (unread.length > 0) notes = [`could not read ${unread.join(', ')}`, ...notes];
  return { refs, incomplete: notes.length > 0 ? notes.join('; ') : null };
}
