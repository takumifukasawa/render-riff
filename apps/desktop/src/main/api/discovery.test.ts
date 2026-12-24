import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RENDER_RIFF_API_IDENTITY as APP } from './app-identity';
import {
  apiSocketPath,
  createApiToken,
  discoveryDir,
  findWorktreeRoot,
  listApiInstances,
  pruneDeadSockets,
  pruneStaleApiInstances,
  removeApiInstance,
  socketAnswers,
  writeApiInstance,
  type ApiInstance,
} from './discovery';

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'rr-api-disc-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const inst = (pid: number, startedAt = 1): ApiInstance => ({
  kind: 'render-riff-instance',
  version: 1,
  pid,
  socket: `/tmp/rr-${pid}.sock`,
  token: 'secret',
  projectRoot: '/p',
  worktreeRoot: null,
  appVersion: '0.0.0',
  apiVersion: 1,
  mode: 'dev',
  startedAt,
});

describe('discovery files (AI01, decision 0021 F)', () => {
  it('the directory is fixed per user, overridable by RENDER_RIFF_API', () => {
    expect(discoveryDir(APP, {}, 'darwin', '/h/u')).toBe('/h/u/.render-riff/instances');
    expect(discoveryDir(APP, {}, 'linux', '/h/v')).toBe('/h/v/.render-riff/instances');
    expect(discoveryDir(APP, { LOCALAPPDATA: 'C:\\L' }, 'win32', 'C:\\U')).toMatch(
      /render-riff[\\/]instances$/,
    );
    expect(discoveryDir(APP, { RENDER_RIFF_API: '/x/y' }, 'darwin', '/h/u')).toBe('/x/y');
  });

  it('socket: short Unix path, named pipe on Windows, never TCP', () => {
    expect(apiSocketPath(APP, 42, 'darwin', '/var/T', 'ab')).toBe('/var/T/rr-42.sock');
    expect(apiSocketPath(APP, 42, 'darwin', `/${'x'.repeat(120)}`, 'ab')).toBe('/tmp/rr-42.sock');
    expect(apiSocketPath(APP, 42, 'win32', 'C:\\T', 'ab')).toBe('\\\\.\\pipe\\render-riff-42-ab');
  });

  it('tokens are random, 256-bit hex', () => {
    const a = createApiToken();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(createApiToken()).not.toBe(a);
  });

  it('writes a user-only file, lists it, removes it', () => {
    const dir = join(tempDir(), 'instances');
    const file = writeApiInstance(dir, inst(process.pid));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(inst(process.pid));
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }
    expect(listApiInstances(APP, dir).map((i) => i.pid)).toEqual([process.pid]);
    removeApiInstance(file);
    removeApiInstance(file); // already gone: fine
    expect(listApiInstances(APP, dir)).toEqual([]);
  });

  it('ignores stale files (dead pid) and prunes them on request', () => {
    const dir = tempDir();
    writeApiInstance(dir, inst(111, 1));
    writeApiInstance(dir, inst(222, 2));
    const alive = (pid: number) => pid === 222;
    expect(listApiInstances(APP, dir, { alive }).map((i) => i.pid)).toEqual([222]);
    expect(readFileSync(join(dir, '111.json'), 'utf8')).toContain('111');
    listApiInstances(APP, dir, { alive, prune: true });
    expect(() => readFileSync(join(dir, '111.json'))).toThrow();
  });

  it('a real dead pid is ignored with the default check', () => {
    const dir = tempDir();
    // pid 2^22 + 12345: above every default pid_max, never a live process
    writeApiInstance(dir, inst(4_206_649));
    expect(listApiInstances(APP, dir)).toEqual([]);
  });

  it('ignores foreign / broken files and sorts newest first', () => {
    const dir = tempDir();
    writeFileSync(join(dir, '1.json'), '{nope');
    writeFileSync(join(dir, '2.json'), JSON.stringify({ kind: 'other' }));
    writeFileSync(join(dir, 'notes.txt'), 'x');
    writeApiInstance(dir, inst(10, 5));
    writeApiInstance(dir, inst(11, 9));
    expect(listApiInstances(APP, dir, { alive: () => true }).map((i) => i.pid)).toEqual([11, 10]);
    expect(listApiInstances(APP, join(dir, 'missing'))).toEqual([]);
  });

  it('prunes stale instances at startup: dead pid, or a reused pid whose socket does not answer (R702 C4)', async () => {
    const dir = tempDir();
    const sockDir = tempDir();
    const mk = (pid: number) => {
      const socket = join(sockDir, `rr-${pid}.sock`);
      writeFileSync(socket, '');
      writeApiInstance(dir, { ...inst(pid, pid), socket });
      return socket;
    };
    const dead = mk(111);
    const reused = mk(222);
    const live = mk(333);
    const self = mk(444);
    const removed = await pruneStaleApiInstances(APP, dir, {
      self: 444,
      alive: (pid) => pid !== 111,
      answers: async (s) => s === live,
    });
    expect(removed.sort()).toEqual([111, 222]);
    expect(existsSync(join(dir, '111.json'))).toBe(false);
    expect(existsSync(join(dir, '222.json'))).toBe(false);
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(reused)).toBe(false);
    expect(existsSync(join(dir, '333.json'))).toBe(true);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(join(dir, '444.json'))).toBe(true); // ourselves
    expect(existsSync(self)).toBe(true);
  });

  it('socketAnswers tells a listener from a stale socket file', async () => {
    const dir = tempDir();
    const path = join(dir, 'rr-1.sock');
    const server = createServer();
    await new Promise<void>((r) => server.listen(path, r));
    expect(await socketAnswers(path)).toBe(true);
    await new Promise<void>((r) => server.close(() => r()));
    writeFileSync(join(dir, 'rr-2.sock'), ''); // a file, nobody listens
    expect(await socketAnswers(join(dir, 'rr-2.sock'))).toBe(false);
    expect(await socketAnswers(join(dir, 'missing.sock'))).toBe(false);
  });

  it('removes rr-<pid>.sock files of dead processes only', () => {
    const dir = tempDir();
    for (const n of ['rr-5.sock', 'rr-6.sock', 'rr-7.sock', 'other.sock'])
      writeFileSync(join(dir, n), '');
    const removed = pruneDeadSockets(APP, [dir], { self: 7, alive: (p) => p === 6 });
    if (process.platform === 'win32') return expect(removed).toEqual([]);
    expect(removed).toEqual([join(dir, 'rr-5.sock')]);
    expect(existsSync(join(dir, 'rr-6.sock'))).toBe(true);
    expect(existsSync(join(dir, 'rr-7.sock'))).toBe(true);
    expect(existsSync(join(dir, 'other.sock'))).toBe(true);
  });

  it('finds the worktree root by its .git (file or folder)', () => {
    const root = tempDir();
    writeFileSync(join(root, '.git'), 'gitdir: elsewhere\n');
    mkdirSync(join(root, 'apps', 'desktop'), { recursive: true });
    expect(findWorktreeRoot(join(root, 'apps', 'desktop'))).toBe(root);
  });

  it('is plain Node: no Electron import (the MCP bridge reads it outside the app)', () => {
    const src = readFileSync(join(import.meta.dirname, 'discovery.ts'), 'utf8');
    const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(imports.every((i) => i!.startsWith('node:'))).toBe(true);
  });
});
