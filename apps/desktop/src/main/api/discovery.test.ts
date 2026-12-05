import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  apiSocketPath,
  createApiToken,
  discoveryDir,
  findWorktreeRoot,
  listApiInstances,
  removeApiInstance,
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
    expect(discoveryDir({}, 'darwin', '/h/u')).toBe('/h/u/.render-riff/instances');
    expect(discoveryDir({}, 'linux', '/h/v')).toBe('/h/v/.render-riff/instances');
    expect(discoveryDir({ LOCALAPPDATA: 'C:\\L' }, 'win32', 'C:\\U')).toMatch(
      /render-riff[\\/]instances$/,
    );
    expect(discoveryDir({ RENDER_RIFF_API: '/x/y' }, 'darwin', '/h/u')).toBe('/x/y');
  });

  it('socket: short Unix path, named pipe on Windows, never TCP', () => {
    expect(apiSocketPath(42, 'darwin', '/var/T', 'ab')).toBe('/var/T/rr-42.sock');
    expect(apiSocketPath(42, 'darwin', `/${'x'.repeat(120)}`, 'ab')).toBe('/tmp/rr-42.sock');
    expect(apiSocketPath(42, 'win32', 'C:\\T', 'ab')).toBe('\\\\.\\pipe\\render-riff-42-ab');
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
    expect(listApiInstances(dir).map((i) => i.pid)).toEqual([process.pid]);
    removeApiInstance(file);
    removeApiInstance(file); // already gone: fine
    expect(listApiInstances(dir)).toEqual([]);
  });

  it('ignores stale files (dead pid) and prunes them on request', () => {
    const dir = tempDir();
    writeApiInstance(dir, inst(111, 1));
    writeApiInstance(dir, inst(222, 2));
    const alive = (pid: number) => pid === 222;
    expect(listApiInstances(dir, { alive }).map((i) => i.pid)).toEqual([222]);
    expect(readFileSync(join(dir, '111.json'), 'utf8')).toContain('111');
    listApiInstances(dir, { alive, prune: true });
    expect(() => readFileSync(join(dir, '111.json'))).toThrow();
  });

  it('a real dead pid is ignored with the default check', () => {
    const dir = tempDir();
    // pid 2^22 + 12345: above every default pid_max, never a live process
    writeApiInstance(dir, inst(4_206_649));
    expect(listApiInstances(dir)).toEqual([]);
  });

  it('ignores foreign / broken files and sorts newest first', () => {
    const dir = tempDir();
    writeFileSync(join(dir, '1.json'), '{nope');
    writeFileSync(join(dir, '2.json'), JSON.stringify({ kind: 'other' }));
    writeFileSync(join(dir, 'notes.txt'), 'x');
    writeApiInstance(dir, inst(10, 5));
    writeApiInstance(dir, inst(11, 9));
    expect(listApiInstances(dir, { alive: () => true }).map((i) => i.pid)).toEqual([11, 10]);
    expect(listApiInstances(join(dir, 'missing'))).toEqual([]);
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
