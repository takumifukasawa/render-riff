/**
 * PB03 (decision 0016 "Implemented (PB03)"): which scene of a project is open, remembered per
 * project on the VIEWER's side: `<userData>/project-state/<key>.json` (key = the last-good key of
 * the project folder, main/last-good-name.ts). Not in `project.json`: that file is shared work
 * (copied with the project, maybe under version control), the open scene is what this viewer last
 * looked at. A missing, corrupt, foreign or newer file reads as "nothing remembered" (the
 * project opens `main`). Written atomically (temp file + rename).
 */
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isSceneName } from '@render-riff/scene';
import { lastGoodKey } from './last-good-name';

export const PROJECT_STATE_DIR = 'project-state';
const KIND = 'render-riff.project-state';
const VERSION = 1;
const MAX_BYTES = 64 * 1024;

export type ProjectViewState = {
  /** The scene name (`scenes/<name>.scene.json`) the project opens on, or null. */
  openScene: string | null;
};

export function projectStatePath(userData: string, root: string): string {
  return join(userData, PROJECT_STATE_DIR, `${lastGoodKey(root)}.json`);
}

export function parseProjectViewState(text: string): ProjectViewState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { openScene: null };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { openScene: null };
  const o = raw as Record<string, unknown>;
  if (o['kind'] !== KIND || o['version'] !== VERSION) return { openScene: null };
  return { openScene: isSceneName(o['openScene']) ? o['openScene'] : null };
}

export function serializeProjectViewState(s: ProjectViewState): string {
  return `${JSON.stringify({ kind: KIND, version: VERSION, openScene: s.openScene }, null, 2)}\n`;
}

export async function readProjectViewState(path: string): Promise<ProjectViewState> {
  try {
    if ((await stat(path)).size > MAX_BYTES) return { openScene: null };
    return parseProjectViewState(await readFile(path, 'utf8'));
  } catch {
    return { openScene: null };
  }
}

let tmpSeq = 0;

export async function writeProjectViewState(path: string, s: ProjectViewState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${++tmpSeq}.tmp`;
  try {
    await writeFile(tmp, serializeProjectViewState(s), 'utf8');
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}
