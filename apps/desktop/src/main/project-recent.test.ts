import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { goneFolders, listRecent, probeDir } from './project-recent';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('listRecent (PJ02)', () => {
  it('names an entry after project.json, else the folder; a missing folder is marked', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rr-recent-'));
    dirs.push(root);
    const named = join(root, 'folder-a');
    const plain = join(root, 'folder-b');
    const gone = join(root, 'folder-c');
    mkdirSync(named);
    mkdirSync(plain);
    writeFileSync(
      join(named, 'project.json'),
      JSON.stringify({ kind: 'render-riff.project', version: 1, project: { name: 'Show A' } }),
    );
    expect(await listRecent({ last: named, recent: [named, plain, gone] })).toEqual([
      { path: named, name: 'Show A', exists: true },
      { path: plain, name: 'folder-b', exists: true },
      { path: gone, name: 'folder-c', exists: false },
    ]);
  });
});

describe('a folder that never answers (RV01: a hung mount cannot freeze main)', () => {
  const hung = () => new Promise<never>(() => {});
  it('listing: the probe times out and the entry shows as unavailable, the rest is listed', async () => {
    const list = await listRecent(
      { last: null, recent: ['/mnt/hung', '/ok'] },
      {
        probe: (p) =>
          p === '/mnt/hung'
            ? Promise.race([hung(), probeDir('/definitely/not/here', 20)]).then(() => ({
                exists: false,
                timedOut: true,
              }))
            : Promise.resolve({ exists: true, timedOut: false }),
        nameOf: () => Promise.resolve('OK'),
      },
    );
    expect(list).toEqual([
      { path: '/mnt/hung', name: 'hung', exists: false },
      { path: '/ok', name: 'OK', exists: true },
    ]);
  });

  it('Remove Missing drops only folders that are really gone, never a timed-out one', async () => {
    const gone = await goneFolders(['/gone', '/hung', '/ok'], (p) =>
      Promise.resolve(
        p === '/gone'
          ? { exists: false, timedOut: false }
          : p === '/hung'
            ? { exists: false, timedOut: true }
            : { exists: true, timedOut: false },
      ),
    );
    expect([...gone]).toEqual(['/gone']);
  });

  it('probeDir answers within its timeout', async () => {
    const t0 = Date.now();
    expect(await probeDir(tmpdir(), 1000)).toEqual({ exists: true, timedOut: false });
    expect(await probeDir(join(tmpdir(), 'rr-nope-x'), 1000)).toEqual({
      exists: false,
      timedOut: false,
    });
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});
