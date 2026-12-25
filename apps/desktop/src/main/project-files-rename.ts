/**
 * PB06 (decision 0016 Q124 rewrite), main side: a Rename in the Project panel rewrites the
 * references to the renamed file / folder in every SAVED scene (`scenes/*.scene.json`: SDF
 * objects' maps, Post Process Volumes' LUTs, meshes' materials, DA1: particles' effects) and, G2a-2, in every effect file
 * (`vfx/*.vfx.json`: the custom module files its stacks name; DA1: its own `id`) and, G5P4, in the files of the document
 * folders (`post/*.post.json`, `materials/*.material.json`: their own `id`, their `shader`; shared/project-doc-folders.ts). The scenes the editor has open are never written
 * from here (the editor rewrites its own in memory as one undo step; `project-files-open-scene.ts`
 * says which those are).
 *
 * Two phases around the rename itself, so a failure leaves as little half state as possible:
 *  1. `planSceneRewrites` (before the rename): read every saved scene (the same bounds as
 *     `project:files-references`), work out the new text of each one that refers to the item and
 *     stage it in a temp file next to the scene. Anything that makes the rewrite impossible (a
 *     reference that could not keep a loadable shape, an older-format scene, a scene too large
 *     once rewritten, a temp file that cannot be written) refuses the whole Rename: nothing has
 *     been renamed or written yet.
 *  2. `commitSceneRewrites` (after the rename): move each staged file over its scene (an atomic
 *     rename on the same folder). A commit that fails is reported by name with its reason and
 *     the scene keeps the old reference; the Rename is NOT rolled back (see decision 0016
 *     "Implemented (PB06)").
 * Plain data + functions.
 */
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import {
  MAX_SCENE_FILE_BYTES,
  isSceneOpError,
  applySceneOps,
  parseSceneFile,
  sceneFileName,
  serializeSceneFile,
} from '@render-riff/scene';
import './scene-registry'; // V6R01: the built-in extensions' scene types
import {
  DOC_FOLDERS,
  renameInDoc,
  touchesDocFolder,
  type DocFolder,
} from '../shared/project-doc-folders';
import { EFFECT_SUFFIX, VFX_FOLDER, effectIdOfPath } from '../shared/project-effect-refs';
import {
  noRenameRefs,
  renameInEffect,
  renameRefChanges,
  renameRefOps,
  renamedPath,
  type RenamedItem,
  type RenameRefsReport,
} from '../shared/project-rename-refs';
import {
  effectBindingProblem,
  effectNamedScene,
  type EffectNamedScene,
} from './project-files-effect-bindings';
import { assertRealInside, projectPath } from './project-root';
import { listDocFiles, readDocFile } from './project-doc-files';
import { MAX_SCANNED_SCENES, SCAN_DEADLINE_MS } from './project-files-refs';
import { renamedDocText } from './rename-queued';
import { listSceneNames } from './scene-file';

export type RenameScanOptions = {
  maxScenes?: number;
  deadlineMs?: number;
  now?: () => number;
};

/**
 * `suffix`: the temp file's name after the scene file's (it sits beside the scene). `was`: the text
 * the new one was made from; another text at the commit is an edit that must not be lost.
 */
type Staged = {
  scene: string;
  count: number;
  tmp: string;
  suffix: string;
  file: string;
  was?: string;
};

export type RenamePlan = {
  staged: Staged[];
  openReferrers: string[];
  notChecked: string | null;
};

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
let seq = 0;

/** Plan the rewrites; `{ reason }` = refuse the Rename (nothing was written). */
export async function planSceneRewrites(
  root: string,
  openScenes: readonly string[],
  item: RenamedItem,
  opts: RenameScanOptions = {},
): Promise<RenamePlan | { reason: string }> {
  const max = opts.maxScenes ?? MAX_SCANNED_SCENES;
  const deadlineMs = opts.deadlineMs ?? SCAN_DEADLINE_MS;
  const now = opts.now ?? Date.now;
  const start = now();
  const open = new Set(openScenes.map((n) => n.toLowerCase()));
  const names = await listSceneNames(root);
  const notes: string[] = [];
  const unread: string[] = [];
  const plan: RenamePlan = { staged: [], openReferrers: [], notChecked: null };
  if (names.length > max)
    notes.push(`only the first ${max} of ${names.length} scenes were checked`);
  const todo = names.slice(0, max);
  const effect = effectIdOfPath(item.from);
  const effectNamed: EffectNamedScene[] = [];
  for (let i = 0; i < todo.length; i++) {
    if (now() - start > deadlineMs) {
      notes.push(`checking the scenes took too long (${todo.length - i} not checked)`);
      break;
    }
    const name = todo[i]!;
    const file = sceneFileName(name);
    const path = projectPath(root, ...file.split('/'));
    let text: string;
    try {
      await assertRealInside(root, path);
      if ((await stat(path)).size > MAX_SCENE_FILE_BYTES) throw new Error('too large');
      text = await readFile(path, 'utf8');
    } catch (e) {
      unread.push(`${file} (${errText(e)})`);
      continue;
    }
    const parsed = parseSceneFile(text, {}, file);
    if (!parsed.ok) {
      unread.push(parsed.problem); // already starts with the file name
      continue;
    }
    const named = effect === null ? null : effectNamedScene(effect, name, parsed.scene);
    if (named) effectNamed.push(named);
    const { changes, problem } = renameRefChanges(parsed.scene, item);
    if (problem !== null) {
      await discard(plan.staged);
      return { reason: `scene "${name}": ${problem}` };
    }
    if (changes.length === 0) continue;
    if (open.has(name.toLowerCase())) {
      plan.openReferrers.push(name);
      continue;
    }
    if (parsed.migratedFrom !== undefined) {
      await discard(plan.staged);
      return {
        reason:
          `scene "${name}" uses ${item.from} and is an older file format (version ` +
          `${parsed.migratedFrom}): open it in the editor once to upgrade it, then rename`,
      };
    }
    try {
      const next = serializeSceneFile(applySceneOps(parsed.scene, renameRefOps(changes)).scene);
      if (Buffer.byteLength(next, 'utf8') > MAX_SCENE_FILE_BYTES)
        throw new Error('too large once rewritten');
      const tmp = `${path}.${process.pid}.${++seq}.rename.tmp`;
      await writeFile(tmp, next, 'utf8');
      plan.staged.push({
        scene: name,
        count: changes.length,
        tmp,
        suffix: tmp.slice(path.length),
        file,
      });
    } catch (e) {
      await discard(plan.staged);
      const why = isSceneOpError(e) ? e.message : errText(e);
      return { reason: `scene "${name}" could not be prepared for ${item.to}: ${why}` };
    }
  }
  if (effect !== null) {
    const reason = await effectBindingProblem(root, effect, effectNamed, unread);
    if (reason !== null) {
      await discard(plan.staged);
      return { reason };
    }
  }
  const effects = await planEffectRewrites(root, item, unread);
  if ('reason' in effects) {
    await discard(plan.staged);
    return effects;
  }
  plan.staged.push(...effects.staged);
  for (const f of DOC_FOLDERS) {
    const docs = await planDocRewrites(root, f, item, unread);
    if ('reason' in docs) {
      await discard(plan.staged);
      return docs;
    }
    plan.staged.push(...docs.staged);
  }
  if (unread.length > 0) notes.unshift(`could not read ${unread.join(', ')}`);
  plan.notChecked = notes.length > 0 ? notes.join('; ') : null;
  return plan;
}

/** Effect files read at most (a project has a handful; the cap bounds a hand-made folder). */
const MAX_EFFECT_FILES = 256;
const MAX_EFFECT_BYTES = 1024 * 1024;

/**
 * G2a-2: the effect files `vfx/<id>.vfx.json` whose stacks name a custom module file the rename
 * moves get the new name (staged like the scenes; `scene` = the effect file's path). A module
 * that would move out of `vfx/` (or to a name that does not load) refuses the Rename. Only a
 * rename of a `.glsl` file in `vfx/` or of the `vfx` folder can move one. DA1: a renamed effect file
 * gets its new `id`, so it must be readable.
 */
async function planEffectRewrites(
  root: string,
  item: RenamedItem,
  unread: string[],
): Promise<{ staged: Staged[] } | { reason: string }> {
  const staged: Staged[] = [];
  const touches =
    item.from === VFX_FOLDER ||
    (item.from.startsWith(`${VFX_FOLDER}/`) &&
      (item.from.endsWith('.glsl') || item.from.endsWith(EFFECT_SUFFIX)));
  if (!touches) return { staged };
  const names = (await readdir(projectPath(root, VFX_FOLDER)).catch(() => [] as string[]))
    .filter((n) => n.endsWith(EFFECT_SUFFIX))
    .sort()
    .slice(0, MAX_EFFECT_FILES);
  for (const name of names) {
    const file = `${VFX_FOLDER}/${name}`;
    const path = projectPath(root, VFX_FOLDER, name);
    let was: string;
    let doc: unknown;
    try {
      await assertRealInside(root, path);
      if ((await stat(path)).size > MAX_EFFECT_BYTES) throw new Error('too large');
      was = await readFile(path, 'utf8');
      doc = JSON.parse(was);
    } catch (e) {
      if (file === item.from) {
        await discard(staged);
        return { reason: `${file} could not be read (${errText(e)}): correct it first` };
      }
      unread.push(`${file} (${errText(e)})`);
      continue;
    }
    const r = renameInEffect(file, doc, item);
    if (r.problem !== null) {
      await discard(staged);
      return { reason: `effect ${file}: ${r.problem}` };
    }
    if (r.count === 0) continue;
    try {
      const tmp = `${path}.${process.pid}.${++seq}.rename.tmp`;
      await writeFile(tmp, renamedDocText(r.doc), 'utf8');
      const suffix = tmp.slice(path.length);
      staged.push({ scene: file, count: r.count, tmp, suffix, file, was });
    } catch (e) {
      await discard(staged);
      return { reason: `effect ${file} could not be prepared for ${item.to}: ${errText(e)}` };
    }
  }
  return { staged };
}

/**
 * G5P4: the documents of folder `f` that change with the rename (`renameInDoc`), staged like the
 * scenes. The renamed document itself must be readable: its `id` has to follow.
 */
export async function planDocRewrites(
  root: string,
  f: DocFolder,
  item: RenamedItem,
  unread: string[],
): Promise<{ staged: Staged[] } | { reason: string }> {
  const staged: Staged[] = [];
  if (!touchesDocFolder(f, item)) return { staged };
  const refuse = async (reason: string) => {
    await discard(staged);
    return { reason };
  };
  for (const name of await listDocFiles(root, f)) {
    const file = `${f.folder}/${name}`;
    let was: string;
    let doc: unknown;
    try {
      was = await readDocFile(root, f, name);
      doc = JSON.parse(was);
    } catch (e) {
      if (file === item.from)
        return refuse(`${file} could not be read (${errText(e)}): correct it first`);
      unread.push(`${file} (${errText(e)})`);
      continue;
    }
    const r = renameInDoc(f, name, doc, item);
    if ('problem' in r) return refuse(`${file}: ${r.problem}`);
    if (r.count === 0) continue;
    const path = projectPath(root, f.folder, name);
    const tmp = `${path}.${process.pid}.${++seq}.rename.tmp`;
    const entry = { scene: file, count: r.count, tmp, suffix: tmp.slice(path.length), file, was };
    staged.push(entry);
    try {
      await writeFile(tmp, renamedDocText(r.doc), 'utf8');
    } catch (e) {
      return refuse(`${file} could not be prepared for ${item.to}: ${errText(e)}`);
    }
  }
  return { staged };
}

/** Remove the staged temp files (the Rename was refused or failed). */
export async function discard(staged: readonly Staged[]): Promise<void> {
  await Promise.all(staged.map((s) => rm(s.tmp, { force: true })));
}

/**
 * After the item was renamed: move each staged file over its scene. `item` maps the paths when
 * the rename moved the scene or its folder itself. A failure is named, the temp file removed.
 */
export async function commitSceneRewrites(
  root: string,
  plan: RenamePlan,
  item: RenamedItem,
  commit: (tmp: string, dest: string) => Promise<void> = rename,
): Promise<RenameRefsReport> {
  const report = noRenameRefs();
  report.openReferrers = plan.openReferrers;
  report.notChecked = plan.notChecked;
  for (const s of plan.staged) {
    const moved = (p: string) => renamedPath(p, item) ?? p;
    const dest = projectPath(root, ...moved(s.file).split('/'));
    const scene = s.scene.includes('/') ? moved(s.scene) : s.scene;
    // the temp file sits beside the scene: it moved with its folder when that was renamed
    const tmp = projectPath(root, ...moved(`${s.file}${s.suffix}`).split('/'));
    try {
      await assertRealInside(root, dest);
      if (s.was !== undefined && (await readFile(dest, 'utf8')) !== s.was)
        throw new Error('it changed during the rename');
      await commit(tmp, dest);
      report.updated.push({ scene, count: s.count });
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => undefined);
      report.failed.push({ scene, reason: errText(e) });
    }
  }
  return report;
}
