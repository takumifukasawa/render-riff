import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeExportFs as fs, renameAcross } from './node-fs';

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

  it('isLink sees a link to a folder (never followed); readBytes / writeBytes round-trip (F6-R2)', async () => {
    dir = await mkdtemp(join(tmpdir(), 'rr-export-fs-'));
    await mkdir(join(dir, 'real'));
    await symlink(join(dir, 'real'), join(dir, 'assets'));
    expect(await fs.isLink(join(dir, 'assets'))).toBe(true);
    expect(await fs.isLink(join(dir, 'real'))).toBe(false);
    expect(await fs.isLink(join(dir, 'missing'))).toBe(false);
    await fs.writeBytes(join(dir, 'b.bin'), new Uint8Array([0, 255, 7]));
    expect([...(await fs.readBytes(join(dir, 'b.bin')))]).toEqual([0, 255, 7]);
  });
});

describe('renameAcross (F6-R2)', () => {
  const exdev = () => Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
  it('a file across volumes is copied, then its source unlinked', async () => {
    const log: string[] = [];
    await renameAcross(
      {
        rename: async () => {
          throw exdev();
        },
        copyFile: async (a, b) => void log.push(`copy ${a} ${b}`),
        unlink: async (a) => void log.push(`unlink ${a}`),
        isFile: async () => true,
      },
      '/t/a',
      '/d/a',
    );
    expect(log).toEqual(['copy /t/a /d/a', 'unlink /t/a']);
  });
  it('a folder across volumes and any other error still fail', async () => {
    const ops = (err: Error, file: boolean) => ({
      rename: async () => {
        throw err;
      },
      copyFile: async () => undefined,
      unlink: async () => undefined,
      isFile: async () => file,
    });
    await expect(renameAcross(ops(exdev(), false), '/a', '/b')).rejects.toThrow('EXDEV');
    await expect(renameAcross(ops(new Error('EBUSY'), true), '/a', '/b')).rejects.toThrow('EBUSY');
  });
});
