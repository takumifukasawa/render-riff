/**
 * The app's project list (PJ01, decision 0016): `<userData>/projects.json`, app data (not part of
 * any project): the recently opened project folders (most recent first, at most
 * MAX_RECENT_PROJECTS) and the last one opened, which the next start opens
 * (main/project-root.ts). Only an explicit open (`setProjectRoot`) records a project; the
 * e2e / dev override variable and the fallback sample / userData folder are never recorded.
 * A corrupt / foreign / newer file reads as empty (the list is rebuilt by the next open).
 */
import { readFileSync, statSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

export const PROJECTS_FILE = 'projects.json';
const KIND = 'render-riff.projects';
const VERSION = 1;
export const MAX_RECENT_PROJECTS = 10;
const MAX_PROJECTS_FILE_BYTES = 256 * 1024;

export type Projects = {
  /** The project the next start opens (absolute folder), or null. */
  last: string | null;
  /** Most recent first, absolute folders, no duplicates. */
  recent: string[];
};

export function emptyProjects(): Projects {
  return { last: null, recent: [] };
}

export function projectsPath(userData: string): string {
  return join(userData, PROJECTS_FILE);
}

export function recordOpenedProject(p: Projects, folder: string): Projects {
  if (!isAbsolute(folder)) throw new Error(`project folder must be absolute: ${folder}`);
  const recent = [folder, ...p.recent.filter((r) => r !== folder)].slice(0, MAX_RECENT_PROJECTS);
  return { last: folder, recent };
}

const isPath = (v: unknown): v is string => typeof v === 'string' && v !== '' && isAbsolute(v);

export function parseProjects(text: string): Projects {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return emptyProjects();
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return emptyProjects();
  const o = raw as Record<string, unknown>;
  if (o['kind'] !== KIND || o['version'] !== VERSION) return emptyProjects();
  const recent: string[] = [];
  for (const r of Array.isArray(o['recent']) ? (o['recent'] as unknown[]) : []) {
    if (isPath(r) && !recent.includes(r)) recent.push(r);
  }
  return {
    last: isPath(o['last']) ? o['last'] : null,
    recent: recent.slice(0, MAX_RECENT_PROJECTS),
  };
}

export function serializeProjects(p: Projects): string {
  return `${JSON.stringify({ kind: KIND, version: VERSION, last: p.last, recent: p.recent }, null, 2)}\n`;
}

/** Sync: main resolves the project root once, before any IPC is registered. */
export function readProjectsSync(path: string): Projects {
  try {
    if (statSync(path).size > MAX_PROJECTS_FILE_BYTES) return emptyProjects();
    return parseProjects(readFileSync(path, 'utf8'));
  } catch {
    return emptyProjects();
  }
}

let tmpSeq = 0;

export async function writeProjects(path: string, p: Projects): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${++tmpSeq}.tmp`;
  try {
    await writeFile(tmp, serializeProjects(p), 'utf8');
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Forget one recent project; `last` (what the next start opens) is kept. */
export function removeRecentProject(p: Projects, folder: string): Projects {
  return { last: p.last, recent: p.recent.filter((r) => r !== folder) };
}

/** Forget every recent project; `last` is kept. */
export function clearRecentProjects(p: Projects): Projects {
  return { last: p.last, recent: [] };
}

/** Forget the recent projects whose folder is gone. */
export function removeMissingProjects(p: Projects, isDir: (path: string) => boolean): Projects {
  return { last: p.last, recent: p.recent.filter((r) => isDir(r)) };
}
