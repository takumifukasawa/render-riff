/**
 * Discovery files of the external API (F7, decision 0021 F): one JSON file per running app in a
 * fixed per-user directory (independent of userData), so a client (the MCP bridge, AI05) can find
 * the socket and the token.
 *
 * PLAIN NODE: no Electron import (the bridge reads instances with `listApiInstances` outside the
 * app; `discovery.test.ts` checks the import list).
 *
 *   macOS / Linux  ~/.render-riff/instances/<pid>.json
 *   Windows        %LOCALAPPDATA%\render-riff\instances\<pid>.json
 *   env RENDER_RIFF_API=<dir> overrides (e2e / tests)
 *
 * The file is readable by the user only (0600, directory 0700): the token in it is the defence.
 */
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const DISCOVERY_KIND = 'render-riff-instance';
export const DISCOVERY_VERSION = 1;

export type ApiInstance = {
  kind: typeof DISCOVERY_KIND;
  version: typeof DISCOVERY_VERSION;
  pid: number;
  /** Unix socket path (macOS / Linux) or named pipe (`\\.\pipe\...`, Windows). */
  socket: string;
  token: string;
  projectRoot: string;
  /** The git worktree the app was started from (dev runs; null when packaged / not found). */
  worktreeRoot: string | null;
  appVersion: string;
  apiVersion: number;
  mode: 'dev' | 'packaged';
  /** ms since epoch. */
  startedAt: number;
};

type Env = Readonly<Record<string, string | undefined>>;

/** The per-user directory of the discovery files. */
export function discoveryDir(
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const override = env['RENDER_RIFF_API'];
  if (override) return resolve(override);
  if (platform === 'win32') {
    const local = env['LOCALAPPDATA'] || join(home, 'AppData', 'Local');
    return join(local, 'render-riff', 'instances');
  }
  return join(home, '.render-riff', 'instances');
}

export function discoveryFile(dir: string, pid: number): string {
  return join(dir, `${pid}.json`);
}

/** Unix sockets have a ~104-byte path limit (macOS); stay well under it. */
const MAX_SOCKET_PATH = 100;

/**
 * Where the endpoint listens: a short Unix socket path (`<tmp>/rr-<pid>.sock`, else
 * `/tmp/rr-<pid>.sock` when the temp dir is too long), or a named pipe on Windows (never TCP).
 */
export function apiSocketPath(
  pid: number,
  platform: NodeJS.Platform = process.platform,
  tmp: string = tmpdir(),
  suffix: string = randomBytes(4).toString('hex'),
): string {
  if (platform === 'win32') return `\\\\.\\pipe\\render-riff-${pid}-${suffix}`;
  const p = join(tmp, `rr-${pid}.sock`);
  return Buffer.byteLength(p) <= MAX_SOCKET_PATH ? p : `/tmp/rr-${pid}.sock`;
}

/** A fresh random token per run (never logged, never committed). */
export function createApiToken(): string {
  return randomBytes(32).toString('hex');
}

/** Write (atomically, user-only) the discovery file of this instance; returns its path. */
export function writeApiInstance(dir: string, inst: ApiInstance): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = discoveryFile(dir, inst.pid);
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(inst, null, 2)}\n`, { mode: 0o600 });
  if (process.platform !== 'win32') chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  return file;
}

/** Remove a discovery file (no error when it is already gone). */
export function removeApiInstance(file: string): void {
  rmSync(file, { force: true });
}

export function isApiInstance(v: unknown): v is ApiInstance {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    o['kind'] === DISCOVERY_KIND &&
    o['version'] === DISCOVERY_VERSION &&
    Number.isSafeInteger(o['pid']) &&
    (o['pid'] as number) > 0 &&
    typeof o['socket'] === 'string' &&
    typeof o['token'] === 'string' &&
    typeof o['projectRoot'] === 'string' &&
    (o['worktreeRoot'] === null || typeof o['worktreeRoot'] === 'string') &&
    typeof o['appVersion'] === 'string' &&
    typeof o['apiVersion'] === 'number' &&
    (o['mode'] === 'dev' || o['mode'] === 'packaged') &&
    typeof o['startedAt'] === 'number'
  );
}

/** Whether a process with `pid` exists (EPERM = exists but is someone else's). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The live instances in `dir`, newest first. A file whose pid is dead (an app that crashed without
 * removing it) is ignored, and removed when `prune` is set; unreadable / foreign files are ignored.
 */
export function listApiInstances(
  dir: string = discoveryDir(),
  opts: { alive?: (pid: number) => boolean; prune?: boolean } = {},
): ApiInstance[] {
  const alive = opts.alive ?? pidAlive;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: ApiInstance[] = [];
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    const file = join(dir, name);
    let inst: unknown;
    try {
      inst = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!isApiInstance(inst)) continue;
    if (!alive(inst.pid)) {
      if (opts.prune) removeApiInstance(file);
      continue;
    }
    out.push(inst);
  }
  return out.sort((a, b) => b.startedAt - a.startedAt);
}

/** The git worktree containing `start` (a `.git` file or folder), or null. */
export function findWorktreeRoot(start: string): string | null {
  let dir = resolve(start);
  for (;;) {
    const git = join(dir, '.git');
    if (existsSync(git)) {
      try {
        const st = statSync(git);
        if (st.isDirectory() || st.isFile()) return dir;
      } catch {
        // fall through to the parent
      }
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}
