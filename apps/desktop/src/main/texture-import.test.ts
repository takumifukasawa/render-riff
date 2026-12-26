import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_TEXTURE_BYTES } from '../shared/texture-files';
import { importTextureFiles, textureNameOf } from './texture-import';

let tmp: string;
let root: string;
let src: string;
const put = (name: string, text = name) => {
  writeFileSync(join(src, name), text);
  return join(src, name);
};
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'rr-m4u-'));
  [root, src] = [join(tmp, 'proj'), join(tmp, 'src')];
  mkdirSync(root);
  mkdirSync(src);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('importTextureFiles (M4U)', () => {
  it('copies into textures/ under a name a material can use, and never overwrites', async () => {
    mkdirSync(join(root, 'textures'));
    writeFileSync(join(root, 'textures', 'wood.png'), 'mine');
    const r = await importTextureFiles(root, [put('wood.png'), put('My oak (1).JPG')]);
    expect(r).toMatchObject({
      ok: true,
      imported: [{ file: 'textures/wood-2.png' }, { file: 'textures/My-oak-1.jpg' }],
      skipped: [],
    });
    expect(readFileSync(join(root, 'textures', 'wood.png'), 'utf8')).toBe('mine');
    expect(readFileSync(join(root, 'textures', 'wood-2.png'), 'utf8')).toBe('wood.png');
  });

  it('refuses what is no image, too large, not a file; makes no name outside the rule', async () => {
    const big = put('big.png');
    truncateSync(big, MAX_TEXTURE_BYTES + 1);
    mkdirSync(join(src, 'dir.png'));
    const r = await importTextureFiles(root, [big, put('a.gif'), join(src, 'dir.png'), 'a.png', 3]);
    expect(r).toMatchObject({ ok: true, imported: [] });
    expect(r.ok && r.skipped.map((s) => s.reason)).toEqual([
      'larger than 64 MB',
      expect.stringContaining('not an image'),
      'not a readable file',
      'not an absolute file path',
      'not an absolute file path',
    ]);
    expect(readdirSync(join(root, 'textures'))).toEqual([]);
    expect(await importTextureFiles(root, 'x')).toMatchObject({ ok: false });
  });

  it('a textures/ that links out of the project gets nothing', async () => {
    const out = join(tmp, 'out');
    mkdirSync(out);
    symlinkSync(out, join(root, 'textures'));
    expect(await importTextureFiles(root, [put('a.png')])).toMatchObject({ ok: false });
    expect(readdirSync(out)).toEqual([]);
  });

  it('names', () => {
    expect(textureNameOf('木目.png')).toEqual({ stem: 'image', ext: '.png' });
    expect(textureNameOf(`${'a'.repeat(90)}.webp`)).toEqual({ stem: 'a'.repeat(58), ext: '.webp' });
    for (const n of ['png', '.png', 'a.tar']) {
      const r = textureNameOf(n);
      if (n === '.png') expect(r).toEqual({ stem: 'image', ext: '.png' });
      else expect(r).toHaveProperty('reason');
    }
  });
});
