// M4T: the images of `textures/`: which files are listed, the read (cap, links, a file being written)
// and the watch, which tells a new content only once it is written.
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_TEXTURE_BYTES, type TextureSnapshot } from '../shared/texture-files';
import {
  createTextureWatch,
  disposeTextureWatch,
  lookAtTextures,
  readTextureFile,
  type TextureWatch,
} from './texture-files';

const SETTLE = 60;
let root = '';
let outside = '';
let watching: TextureWatch | null = null;
const at = (file: string) => join(root, 'textures', file);
/** `file` as written long ago. */
const put = (file: string, data: string | Uint8Array = 'x') => {
  mkdirSync(join(root, 'textures'), { recursive: true });
  writeFileSync(at(file), data);
  utimesSync(at(file), 1000, 1000);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-tex-'));
  outside = mkdtempSync(join(tmpdir(), 'rr-tex-out-'));
});
afterEach(() => {
  if (watching) disposeTextureWatch(watching);
  watching = null;
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('readTextureFile', () => {
  const read = (file: string) => readTextureFile(root, file, SETTLE);

  it('gives the bytes with the size and time they were read at', async () => {
    put('a.png', new Uint8Array([1, 0, 255]));
    const r = await read('a.png');
    expect([...r.data]).toEqual([1, 0, 255]);
    expect(r).toMatchObject({ bytes: 3, mtimeMs: 1_000_000 });
  });

  it('refuses other names, a missing file, a folder, a link out of the project, one over the cap', async () => {
    writeFileSync(join(outside, 'secret.png'), 's');
    mkdirSync(at('dir.png'), { recursive: true });
    symlinkSync(join(outside, 'secret.png'), at('link.png'));
    put('big.png');
    truncateSync(at('big.png'), MAX_TEXTURE_BYTES + 1);
    utimesSync(at('big.png'), 1000, 1000);
    for (const bad of ['../a.png', 'a.gif', 'sub/a.png', 'a.png\0', '.png'])
      await expect(read(bad), bad).rejects.toThrow(/invalid texture file/);
    await expect(read('none.png')).rejects.toThrow(/ENOENT/);
    await expect(read('dir.png')).rejects.toThrow(/not a file/);
    await expect(read('link.png')).rejects.toThrow(/outside the project/);
    await expect(read('big.png')).rejects.toThrow(/too large/);
  });

  it('waits for a file that is being written', async () => {
    put('a.png');
    writeFileSync(at('a.png'), 'one');
    // (a rest far longer than the gaps, so a busy machine does not make a gap look like one)
    const reading = readTextureFile(root, 'a.png', 600);
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 20));
      appendFileSync(at('a.png'), '+');
    }
    expect(new TextDecoder().decode((await reading).data)).toBe('one++++');
  });
});

describe('the watch of textures/', () => {
  const start = () => {
    const told: TextureSnapshot[] = [];
    watching = createTextureWatch(root, (s) => void told.push(s), undefined, SETTLE);
    return { told, files: () => told.at(-1)?.files.map((f) => `${f.file} ${f.bytes}`) };
  };

  it('lists images only; a folder that comes later, a change, a rename and a deletion are told', async () => {
    const t = start();
    expect(await lookAtTextures(watching!)).toEqual({ seq: 1, files: [], truncated: false });
    put('b.png');
    put('a.jpg', 'abc');
    put('notes.txt');
    put('bad name.png');
    await vi.waitFor(() => expect(t.files()).toEqual(['a.jpg 3', 'b.png 1']), 5000);
    writeFileSync(at('b.png'), 'longer');
    await vi.waitFor(() => expect(t.files()).toEqual(['a.jpg 3', 'b.png 6']), 5000);
    // same size, another time
    const { seq } = t.told.at(-1)!;
    writeFileSync(at('b.png'), 'LONGER');
    await vi.waitFor(() => expect(t.told.at(-1)!.seq).toBeGreaterThan(seq), 5000);
    renameSync(at('a.jpg'), at('c.jpg'));
    await vi.waitFor(() => expect(t.files()).toEqual(['b.png 6', 'c.jpg 3']), 5000);
    rmSync(join(root, 'textures'), { recursive: true });
    await vi.waitFor(() => expect(t.files()).toEqual([]), 5000);
  });

  it('a file being written keeps what was said of it until it rests', async () => {
    put('a.png');
    const t = start();
    await lookAtTextures(watching!);
    // the clock stands: however slow the machine is, the file has not rested
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    for (let i = 0; i < 8; i++) {
      appendFileSync(at('a.png'), '+');
      await lookAtTextures(watching!);
    }
    expect(t.files()).toEqual(['a.png 1']);
    clock.mockRestore();
    await vi.waitFor(() => expect(t.files()).toEqual(['a.png 9']), 5000);
    expect(t.told).toHaveLength(2);
  });
});
