/**
 * New Project (PJ02, decision 0016): a new project folder starts as a copy of the sample project
 * (the tracked part of the repo's `sketches/`; packaged: the `sample-project` resources folder),
 * with a project.json carrying the chosen name. Plain functions; the dialog is main/project-ipc.ts.
 */
import { cp, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  PROJECT_FILE,
  newProject,
  projectNameFromFolder,
  serializeProjectFile,
} from '../shared/project';
import { SAMPLE_PROJECT_ENTRIES } from '../shared/project-switch';

/**
 * Copy the sample project into `target` (created; an existing folder must be empty) and write its
 * project.json named after the folder. Returns the name. Never overwrites anything.
 */
export async function createProjectFromSample(
  sampleDir: string,
  target: string,
  nameOverride?: string,
): Promise<{ name: string }> {
  const existing = await stat(target).catch(() => null);
  if (existing) {
    if (!existing.isDirectory()) throw new Error(`not a folder: ${target}`);
    if ((await readdir(target)).length > 0) throw new Error(`folder is not empty: ${target}`);
  }
  await mkdir(target, { recursive: true });
  for (const entry of SAMPLE_PROJECT_ENTRIES) {
    if (entry === PROJECT_FILE) continue; // written below with the new name
    const from = join(sampleDir, entry);
    if (!(await stat(from).catch(() => null))) continue;
    await cp(from, join(target, entry), { recursive: true, errorOnExist: true, force: false });
  }
  const name = nameOverride ?? projectNameFromFolder(basename(target) || target);
  await writeFile(join(target, PROJECT_FILE), serializeProjectFile(newProject(name)), {
    encoding: 'utf8',
    flag: 'wx',
  });
  return { name };
}
