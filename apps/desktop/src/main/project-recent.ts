/**
 * The recent-project list as the File menu and the first-start picker show it (PJ02): each entry
 * with its name (project.json's, else the folder name) and whether the folder still exists.
 * Plain functions; main/project.ts supplies the fs probes.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  MAX_PROJECT_FILE_BYTES,
  PROJECT_FILE,
  parseProjectFile,
  projectNameFromFolder,
} from '../shared/project';
import type { RecentProject } from '../shared/project-switch';
import type { Projects } from './projects-file';

export const isDirSync = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** project.json's name when it is usable, else the folder's last segment. */
export function projectNameSync(folder: string): string {
  try {
    const file = join(folder, PROJECT_FILE);
    if (statSync(file).size <= MAX_PROJECT_FILE_BYTES) {
      const r = parseProjectFile(readFileSync(file, 'utf8'));
      if (r.ok) return r.project.name;
    }
  } catch {
    /* no project.json: the folder name */
  }
  return projectNameFromFolder(folder);
}

export function listRecent(
  p: Projects,
  deps: { isDir: (path: string) => boolean; nameOf: (folder: string) => string } = {
    isDir: isDirSync,
    nameOf: projectNameSync,
  },
): RecentProject[] {
  return p.recent.map((path) => {
    const exists = deps.isDir(path);
    return { path, exists, name: exists ? deps.nameOf(path) : projectNameFromFolder(path) };
  });
}
