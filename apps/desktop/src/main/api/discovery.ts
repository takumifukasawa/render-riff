/**
 * Discovery files of the external API (F7, decision 0021 F): one JSON file per running app in a
 * fixed per-user directory (independent of userData), so a client (the MCP bridge, AI05) can find
 * the socket and the token.
 *
 * PLAIN NODE: no Electron import (the bridge reads instances with `listApiInstances` outside the
 * app; `discovery.test.ts` checks the import list).
 *
 *   macOS / Linux  ~/.<app id>/instances/<pid>.json
 *   Windows        %LOCALAPPDATA%\<app id>\instances\<pid>.json
 *   an env variable the app names overrides the directory (e2e / tests)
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
import { connect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const DISCOVERY_VERSION = 1;

/** The names this file needs of an app (part of `ApiAppIdentity`, identity.ts). */
export type DiscoveryIdentity = {
  /** Lower-case name: the per-user folder and the Windows pipe prefix. */
  readonly id: string;
  /** `kind` of the discovery files; a file of another kind is ignored. */
  readonly discoveryKind: string;
  /** Socket files are `<prefix>-<pid>.sock`. Short: a socket path has a length limit. */
  readonly socketPrefix: string;
  readonly env: {
    /** Overrides the discovery directory. */
    readonly dir: string;
  };
};

export type ApiInstance = {
  /** The app's `discoveryKind`. */
  kind: string;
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
  app: DiscoveryIdentity,
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const override = env[app.env.dir];
  if (override) return resolve(override);
  if (platform === 'win32') {
    const local = env['LOCALAPPDATA'] || join(home, 'AppData', 'Local');
    return join(local, app.id, 'instances');
  }
  return join(home, `.${app.id}`, 'instances');
}

export function discoveryFile(dir: string, pid: number): string {
  return join(dir, `${pid}.json`);
}

/** Unix sockets have a ~104-byte path limit (macOS); stay well under it. */
const MAX_SOCKET_PATH = 100;

/**
 * Where the endpoint listens: a short Unix socket path (`<tmp>/<prefix>-<pid>.sock`, else
 * the same name in `/tmp` when the temp dir is too long), or a named pipe on Windows (never TCP).
 */
export function apiSocketPath(
  app: DiscoveryIdentity,
  pid: number,
  platform: NodeJS.Platform = process.platform,
  tmp: string = tmpdir(),
  suffix: string = randomBytes(4).toString('hex'),
): string {
  if (platform === 'win32') return `\\\\.\\pipe\\${app.id}-${pid}-${suffix}`;
  const name = `${app.socketPrefix}-${pid}.sock`;
  const p = join(tmp, name);
  return Buffer.byteLength(p) <= MAX_SOCKET_PATH ? p : `/tmp/${name}`;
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

export function isApiInstance(app: DiscoveryIdentity, v: unknown): v is ApiInstance {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    o['kind'] === app.discoveryKind &&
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
  app: DiscoveryIdentity,
  dir: string = discoveryDir(app),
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
    if (!isApiInstance(app, inst)) continue;
    if (!alive(inst.pid)) {
      if (opts.prune) removeApiInstance(file);
      continue;
    }
    out.push(inst);
  }
  return out.sort((a, b) => b.startedAt - a.startedAt);
}

/** Whether something accepts connections at `socket` (a refused / missing one: no). */
export function socketAnswers(socket: string, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolveAnswer) => {
    const c = connect(socket);
    const done = (v: boolean) => {
      clearTimeout(timer);
      c.destroy();
      resolveAnswer(v);
    };
    // a connect that hangs is a busy listener, not a stale file
    const timer = setTimeout(() => done(true), timeoutMs);
    c.once('connect', () => done(true));
    c.once('error', () => done(false));
  });
}

/** The pid in the name of a socket file this app made, else null. */
function ownSocketPid(app: DiscoveryIdentity, name: string): number | null {
  const head = `${app.socketPrefix}-`;
  const pid = name.startsWith(head) ? /^(\d+)\.sock$/.exec(name.slice(head.length)) : null;
  return pid ? Number(pid[1]) : null;
}

/**
 * Startup housekeeping (0021 F): remove the discovery files (and their socket files) of instances
 * that are gone. Stale = the pid is dead, OR it is alive but nothing answers on the socket (the
 * pid was reused by an unrelated process after a crash). `self` is never touched. Returns the pids
 * removed. A file that cannot be removed is skipped (the bridge skips unanswering sockets too).
 */
export async function pruneStaleApiInstances(
  app: DiscoveryIdentity,
  dir: string = discoveryDir(app),
  opts: {
    self?: number;
    alive?: (pid: number) => boolean;
    answers?: (socket: string) => Promise<boolean>;
  } = {},
): Promise<number[]> {
  const alive = opts.alive ?? pidAlive;
  const answers = opts.answers ?? socketAnswers;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const removed: number[] = [];
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    const file = join(dir, name);
    let inst: unknown;
    try {
      inst = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!isApiInstance(app, inst) || inst.pid === opts.self) continue;
    if (alive(inst.pid) && (await answers(inst.socket))) continue;
    try {
      removeApiInstance(file);
      removeStaleSocketFile(app, inst.socket);
      removed.push(inst.pid);
    } catch {
      // someone else's / read-only: leave it
    }
  }
  return removed;
}

/** Remove a socket file we named (`<prefix>-<pid>.sock`); named pipes and other names are left alone. */
function removeStaleSocketFile(app: DiscoveryIdentity, socket: string): void {
  if (socket.startsWith('\\\\.\\pipe\\') || ownSocketPid(app, basename(socket)) === null) return;
  rmSync(socket, { force: true });
}

/**
 * `<prefix>-<pid>.sock` files of dead processes left in the temp directories (a crash before the
 * discovery file was written leaves one nobody lists). Returns the files removed.
 */
export function pruneDeadSockets(
  app: DiscoveryIdentity,
  dirs: readonly string[] = [tmpdir(), '/tmp'],
  opts: { self?: number; alive?: (pid: number) => boolean } = {},
): string[] {
  if (process.platform === 'win32') return [];
  const alive = opts.alive ?? pidAlive;
  const removed: string[] = [];
  for (const dir of new Set(dirs)) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const pid = ownSocketPid(app, name);
      if (pid === null || pid === opts.self || alive(pid)) continue;
      try {
        rmSync(join(dir, name), { force: true });
        removed.push(join(dir, name));
      } catch {
        // someone else's file in a shared temp dir
      }
    }
  }
  return removed;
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
