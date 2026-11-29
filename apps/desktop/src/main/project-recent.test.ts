import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listRecent } from './project-recent';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('listRecent (PJ02)', () => {
  it('names an entry after project.json, else the folder; a missing folder is marked', () => {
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
    expect(listRecent({ last: named, recent: [named, plain, gone] })).toEqual([
      { path: named, name: 'Show A', exists: true },
      { path: plain, name: 'folder-b', exists: true },
      { path: gone, name: 'folder-c', exists: false },
    ]);
  });
});
