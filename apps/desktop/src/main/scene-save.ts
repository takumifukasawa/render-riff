/**
 * The saves of the scene files (`scene:save`): one after the other per file, and never inside a
 * Rename / Delete of the Project panel (RQ1, write-gate.ts). Plain data + functions.
 *
 * SV1: main remembers the text it last served or wrote per scene file. A save reads the file first
 * and writes nothing when it holds another text (an editor, git, a sync tool): it answers
 * `conflict` and the editor window asks (shared/scene-save.ts). The text is compared, not the
 * mtime: a touch or an identical rewrite is no conflict.
 */
import { lstat, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  MAX_SCENE_FILE_BYTES,
  parseSceneFile,
  sceneFileName,
  serializeSceneFile,
  type Scene,
  type SceneMigrationInput,
} from '@render-riff/scene';
import type { SceneLoadResult } from '../shared/preload-api';
import type { RenamedItem } from '../shared/project-rename-refs';
import type { SceneSaveAnswer, SceneSaveMode } from '../shared/scene-save';
import { assertRealInside, projectPath } from './project-root';
import { sceneAfterRename } from './rename-queued';
import { copyBackupNoLinks } from './safe-backup';
import {
  readSceneFile,
  sceneBackupPath,
  sceneFileText,
  scenePath,
  writeSceneText,
} from './scene-file';
import { runWrite, type WriteGate } from './write-gate';

/** `asked`: the outside text the editor was told about (`overwrite` may replace that one). */
type KnownText = { text: string; asked: string | null };

export type SceneSaves = {
  readonly root: () => string;
  readonly gate: WriteGate;
  /** Absolute path -> its last save. */
  readonly queues: Map<string, Promise<unknown>>;
  /** Absolute path -> what the app knows is in the file. Not there: never loaded, not compared. */
  readonly known: Map<string, KnownText>;
  /** Every save that has not ended, also one that waits for a rename. */
  readonly pending: Set<Promise<unknown>>;
};

export const createSceneSaves = (root: () => string, gate: WriteGate): SceneSaves => ({
  root,
  gate,
  queues: new Map(),
  known: new Map(),
  pending: new Set(),
});

/** Save a validated scene. One that waited for a rename is saved with the new names. */
export function saveScene(
  self: SceneSaves,
  name: string,
  scene: Scene,
  mode: SceneSaveMode = 'save',
): Promise<SceneSaveAnswer> {
  const file = sceneFileName(name);
  const done = runWrite(self.gate, file, (target) => {
    const next = target.renamed ? sceneAfterRename(file, scene, target.renamed) : scene;
    const root = self.root();
    const path = projectPath(root, ...target.path.split('/'));
    const run = sceneSaved(self, path).then(async () => {
      await assertRealInside(root, path); // RV01: a linked scenes/ may not lead out
      if (target.renamed) await knownAfterRename(self, file, path, target.renamed);
      return writeChecked(self, target.path, path, sceneFileText(next), mode);
    });
    self.queues.set(path, run);
    const end = () => void (self.queues.get(path) === run && self.queues.delete(path));
    run.then(end, end);
    return run;
  });
  self.pending.add(done);
  const end = () => void self.pending.delete(done);
  done.then(end, end);
  return done;
}

async function writeChecked(
  self: SceneSaves,
  file: string,
  path: string,
  text: string,
  mode: SceneSaveMode,
): Promise<SceneSaveAnswer> {
  const known = self.known.get(path);
  const disk = known ? await diskText(path) : null;
  const answer: SceneSaveAnswer = {};
  if (known && disk && disk.text !== known.text && disk.text !== text) {
    const problem = disk.problem ?? sceneProblem(disk.text);
    if (mode !== 'overwrite' || disk.text !== known.asked) {
      const conflict = { file, problem };
      if (mode === 'leave') {
        known.asked ??= disk.text; // the question that may be open is about that one
        const kept = `${file}${await keepCopy(path, text)}`;
        console.log(`[scene] ${file} changed outside the app: the editor's scene is in ${kept}`);
        return { conflict, kept };
      }
      known.asked = disk.text;
      return { conflict };
    }
    if (problem !== null) {
      await copyBackupNoLinks(path, sceneBackupPath(path));
      answer.kept = sceneBackupPath(file);
    }
  }
  await writeSceneText(path, text);
  self.known.set(path, { text, asked: null });
  return answer;
}

/** The file's text now (null: there is none). One too large to be a scene is not read. */
async function diskText(path: string): Promise<{ text: string; problem?: string } | null> {
  try {
    const { size, mtimeMs } = await stat(path);
    if (size > MAX_SCENE_FILE_BYTES)
      return {
        text: `\0${size}:${mtimeMs}`, // only compared
        problem: `it is too large (${size} bytes, limit ${MAX_SCENE_FILE_BYTES})`,
      };
    return { text: await readFile(path, 'utf8') };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

function sceneProblem(text: string): string | null {
  const r = parseSceneFile(text);
  return r.ok ? null : r.problem;
}

const MAX_COPIES = 99;

/** Write `text` as the first free `<path>.mine<n>` (or find it there); returns the suffix. */
async function keepCopy(path: string, text: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  for (let n = 1; n <= MAX_COPIES; n++) {
    const suffix = `.mine${n}`;
    const to = `${path}${suffix}`;
    try {
      await writeFile(to, text, { encoding: 'utf8', flag: 'wx' });
      return suffix;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    if ((await lstat(to)).isFile() && (await readFile(to, 'utf8')) === text) return suffix;
  }
  throw new Error(`there are already ${MAX_COPIES} copies next to ${path}`);
}

/**
 * A rename moved the file or changed the references in it: the app's own write, so the known text
 * follows (project-files-rename.ts makes the same text). The file of the open scene is not
 * rewritten (the editor's save does it): the known text is still the one on disk then.
 */
async function knownAfterRename(
  self: SceneSaves,
  file: string,
  path: string,
  item: RenamedItem,
): Promise<void> {
  const from = projectPath(self.root(), ...file.split('/'));
  const known = self.known.get(from);
  if (!known) return;
  if (from !== path) {
    self.known.delete(from);
    self.known.set(path, known);
  }
  if ((await diskText(path))?.text === known.text) return;
  const parsed = parseSceneFile(known.text);
  if (!parsed.ok) return;
  const next = sceneAfterRename(file, parsed.scene, item);
  if (next !== parsed.scene) known.text = serializeSceneFile(next);
}

/** Read a scene for the editor: from now on its text is the known one. */
export async function loadScene(
  self: SceneSaves,
  name: string,
  lastGood: () => Promise<Scene | null>,
  migration?: () => Promise<SceneMigrationInput>,
): Promise<SceneLoadResult> {
  const path = scenePath(self.root(), name);
  await sceneSaved(self, path); // a load waits for the saves already queued for that file
  await assertRealInside(self.root(), path); // RV01: a linked scenes/ may not lead out
  let text: string | null = null;
  const loaded = await readSceneFile(
    path,
    name,
    lastGood,
    undefined,
    migration,
    (t) => void (text = t),
  );
  if (text !== null) self.known.set(path, { text, asked: null });
  // too large to be read, a copy was made: the next save may replace it
  else if (loaded.origin !== 'unreadable') self.known.delete(path);
  return loaded;
}

/** Resolves once the saves queued for the scene file at `path` ended (well or not). */
export const sceneSaved = (self: SceneSaves, path: string): Promise<void> =>
  (self.queues.get(path) ?? Promise.resolve()).then(
    () => undefined,
    () => undefined,
  );

/** Resolves once every save asked so far ended (well or not). */
export const scenesSettled = async (self: SceneSaves): Promise<void> => {
  await Promise.allSettled([...self.pending]);
};
