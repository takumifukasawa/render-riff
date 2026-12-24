/**
 * New Project (PJ02, decision 0016): a new project folder starts as a copy of the sample project
 * (the tracked part of the repo's `sketches/`; packaged: the `sample-project` resources folder),
 * with a project.json carrying the chosen name. Plain functions; the dialog is main/project-ipc.ts.
 */
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  PROJECT_FILE,
  newProject,
  parseProjectFile,
  projectNameFromFolder,
  serializeProjectFile,
} from '../shared/project';
import { SAMPLE_PROJECT_ENTRIES } from '../shared/project-switch';
import { SURFACE_MIGRATED_KEY } from './surface-migration';

/** What `createProjectFromSample` made (RV01: so a failed later step can undo exactly that). */
export type CreatedProject = {
  name: string;
  target: string;
  /** The folder did not exist before: it is removed as a whole on undo. */
  madeFolder: boolean;
  /** The top-level entries written into the folder (a later import step adds its own). */
  entries: string[];
};

/**
 * Undo a create: the folder it made (as a whole: nothing but this flow wrote into it), or only the
 * top-level entries it wrote into an existing empty folder.
 */
export async function removeCreatedProject(c: CreatedProject): Promise<void> {
  if (c.madeFolder) return rm(c.target, { recursive: true, force: true });
  for (const e of new Set(c.entries)) await rm(join(c.target, e), { recursive: true, force: true });
}

/**
 * Copy the sample project into `target` (created; an existing folder must be empty) and write its
 * project.json named after the folder. Never overwrites anything. RV01: a failure part way removes
 * what this call wrote (and the folder when it made it), so a retry is not blocked by a
 * half-copied folder; the error is rethrown.
 */
export async function createProjectFromSample(
  sampleDir: string,
  target: string,
  nameOverride?: string,
): Promise<CreatedProject> {
  const existing = await stat(target).catch(() => null);
  if (existing) {
    if (!existing.isDirectory()) throw new Error(`not a folder: ${target}`);
    if ((await readdir(target)).length > 0) throw new Error(`folder is not empty: ${target}`);
  }
  const name = nameOverride ?? projectNameFromFolder(basename(target) || target);
  const made: CreatedProject = { name, target, madeFolder: !existing, entries: [] };
  await mkdir(target, { recursive: true });
  try {
    for (const entry of SAMPLE_PROJECT_ENTRIES) {
      if (entry === PROJECT_FILE) continue; // written below with the new name
      const from = join(sampleDir, entry);
      if (!(await stat(from).catch(() => null))) continue;
      made.entries.push(entry);
      await cp(from, join(target, entry), { recursive: true, errorOnExist: true, force: false });
    }
    const project = { ...newProject(name), settings: { [SURFACE_MIGRATED_KEY]: true } };
    // `wx`: a project.json somebody else wrote meanwhile is neither replaced nor removed on undo
    await writeFile(join(target, PROJECT_FILE), serializeProjectFile(project), {
      encoding: 'utf8',
      flag: 'wx',
    });
    made.entries.push(PROJECT_FILE);
  } catch (e) {
    await removeCreatedProject(made).catch(() => {});
    throw e;
  }
  return made;
}

/**
 * RV01 (packaged first start): null when `sampleDir` is a usable sample project (a valid
 * project.json and every other SAMPLE_PROJECT_ENTRIES entry), else what is wrong. The packaged
 * smoke runs it against Resources/sample-project.
 */
export async function checkSampleProjectDir(sampleDir: string): Promise<string | null> {
  const text = await readFile(join(sampleDir, PROJECT_FILE), 'utf8').catch(() => null);
  if (text === null) return `no ${PROJECT_FILE} in ${sampleDir}`;
  const r = parseProjectFile(text);
  if (!r.ok) return `${PROJECT_FILE}: ${r.problem}`;
  for (const entry of SAMPLE_PROJECT_ENTRIES)
    if (!(await stat(join(sampleDir, entry)).catch(() => null))) return `no ${entry}`;
  return null;
}
