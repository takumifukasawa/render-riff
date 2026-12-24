/**
 * The recent-project list as the File menu and the first-start picker show it (PJ02): each entry
 * with its name (project.json's, else the folder name) and whether the folder still exists.
 * RV01 (review try-out L): every probe is async and bounded by a timeout, so a hung network
 * mount in the list can never freeze main (the menu is rebuilt from a cached list, main/index.ts).
 * Plain functions.
 */
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  MAX_PROJECT_FILE_BYTES,
  PROJECT_FILE,
  parseProjectFile,
  projectNameFromFolder,
} from '../shared/project';
import type { RecentProject } from '../shared/project-switch';
import type { Projects } from './projects-file';

/** How long one folder probe may take before it counts as unavailable (a hung mount). */
export const RECENT_PROBE_TIMEOUT_MS = 1500;

/** `p` or `onTimeout` after `ms` (the probe keeps running in the background, unawaited). */
function bounded<T>(p: Promise<T>, ms: number, onTimeout: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(onTimeout), ms);
    void p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(onTimeout);
      },
    );
  });
}

/** The folder exists (false on any error); `timedOut` = it did not answer in time. */
export async function probeDir(
  path: string,
  timeoutMs = RECENT_PROBE_TIMEOUT_MS,
): Promise<{ exists: boolean; timedOut: boolean }> {
  const TIMEOUT = { exists: false, timedOut: true };
  return bounded(
    stat(path).then(
      (s) => ({ exists: s.isDirectory(), timedOut: false }),
      () => ({ exists: false, timedOut: false }),
    ),
    timeoutMs,
    TIMEOUT,
  );
}

/** project.json's name when it is usable, else the folder's last segment. */
export async function projectName(folder: string, timeoutMs = RECENT_PROBE_TIMEOUT_MS) {
  const read = async (): Promise<string> => {
    const file = join(folder, PROJECT_FILE);
    if ((await stat(file)).size > MAX_PROJECT_FILE_BYTES) throw new Error('too large');
    const r = parseProjectFile(await readFile(file, 'utf8'));
    if (!r.ok) throw new Error(r.problem);
    return r.project.name;
  };
  return bounded(read(), timeoutMs, projectNameFromFolder(folder));
}

export type RecentDeps = {
  probe: (path: string) => Promise<{ exists: boolean; timedOut: boolean }>;
  nameOf: (folder: string) => Promise<string>;
};

/**
 * The list with names and existence, probed in parallel. A folder that does not answer in time
 * is shown as missing (greyed) for now; `removeMissing` keeps it (it may come back).
 */
export function listRecent(
  p: Projects,
  deps: RecentDeps = { probe: (x) => probeDir(x), nameOf: (x) => projectName(x) },
): Promise<RecentProject[]> {
  return Promise.all(
    p.recent.map(async (path) => {
      const { exists } = await deps.probe(path);
      return { path, exists, name: exists ? await deps.nameOf(path) : projectNameFromFolder(path) };
    }),
  );
}

/** Which recent folders are definitely gone (a timed-out probe is not: the entry is kept). */
export async function goneFolders(
  paths: readonly string[],
  probe: RecentDeps['probe'] = (x) => probeDir(x),
): Promise<Set<string>> {
  const r = await Promise.all(paths.map(async (x) => [x, await probe(x)] as const));
  return new Set(r.filter(([, v]) => !v.exists && !v.timedOut).map(([x]) => x));
}

/**
 * Reads the list on each call and hands it to `apply`, but only the read that started last: an
 * earlier one that answers later (a slow folder probe) would bring removed entries back.
 */
export function createRecentRefresh<T>(
  read: () => Promise<T>,
  apply: (list: T) => void,
  onError: (e: unknown) => void,
): () => Promise<void> {
  let last = 0;
  return async () => {
    const id = ++last;
    try {
      const list = await read();
      if (id === last) apply(list);
    } catch (e) {
      onError(e);
    }
  };
}
