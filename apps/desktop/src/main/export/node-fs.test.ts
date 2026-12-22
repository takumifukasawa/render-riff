import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeExportFs as fs } from './node-fs';

let dir = '';
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('nodeExportFs', () => {
  it('lists a project without hidden names, node_modules and links; a missing folder is null', async () => {
    dir = await mkdtemp(join(tmpdir(), 'rr-export-fs-'));
    await mkdir(join(dir, 'p/scenes'), { recursive: true });
    await mkdir(join(dir, 'p/.render-riff'));
    await mkdir(join(dir, 'p/node_modules/x'), { recursive: true });
    await writeFile(join(dir, 'p/scenes/a.scene.json'), '{}');
    await writeFile(join(dir, 'p/.render-riff/t.d.ts'), '');
    await writeFile(join(dir, 'p/node_modules/x/i.js'), '');
    await writeFile(join(dir, 'p/.DS_Store'), '');
    await writeFile(join(dir, 'outside.txt'), 'secret');
    await symlink(join(dir, 'outside.txt'), join(dir, 'p/link.txt'));
    expect(await fs.listFiles(join(dir, 'p'), true)).toEqual(['scenes/a.scene.json']);
    // an export folder: hidden files and links count (not empty), OS files do not
    expect(await fs.listFiles(join(dir, 'p'), false)).toEqual([
      '.render-riff/t.d.ts',
      'link.txt',
      'node_modules/x/i.js',
      'scenes/a.scene.json',
    ]);
    expect(await fs.listFiles(join(dir, 'none'), false)).toBeNull();
  });

  it('info hashes the bytes; rmdir refuses a folder with content', async () => {
    dir = await mkdtemp(join(tmpdir(), 'rr-export-fs-'));
    await writeFile(join(dir, 'a.txt'), 'abc');
    expect(await fs.info(join(dir, 'a.txt'))).toEqual({
      hash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      bytes: 3,
    });
    await expect(fs.rmdir(dir)).rejects.toThrow();
  });
});
