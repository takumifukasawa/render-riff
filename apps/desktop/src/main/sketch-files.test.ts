import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ACCELERATION, SketchFiles, type SketchChange } from './sketch-files';

let root: string;
let files: SketchFiles;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sketches-'));
  files = new SketchFiles(root, 20);
});
afterEach(async () => {
  files.dispose();
  await rm(root, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timeout');
    await sleep(10);
  }
}

describe('SketchFiles', () => {
  it('creates the default sketch with the template signature', async () => {
    const text = await files.load('default');
    expect(text).toBe(DEFAULT_ACCELERATION);
    expect(text).toContain('vec3 acceleration(vec3 position, vec3 velocity, float time)');
    expect(await readFile(join(root, 'default', 'acceleration.glsl'), 'utf8')).toBe(text);
  });

  it('rejects path traversal names', async () => {
    await expect(files.load('../x')).rejects.toThrow(/invalid sketch name/);
  });

  it('save round-trips and does not report its own write', async () => {
    await files.load('default');
    const seen: SketchChange[] = [];
    await files.watch('default', (c) => seen.push(c));
    await files.save(
      'default',
      '// 日本語\nvec3 acceleration(vec3 p, vec3 v, float t) { return p; }\n',
    );
    await sleep(200);
    expect(seen).toEqual([]);
    expect(await files.load('default')).toContain('日本語');
  });

  it('reports an external save once, with the new text', async () => {
    await files.load('default');
    const seen: SketchChange[] = [];
    await files.watch('default', (c) => seen.push(c));
    const p = join(root, 'default', 'acceleration.glsl');
    await writeFile(p, 'external 1', 'utf8');
    await writeFile(p, 'external 2', 'utf8');
    await waitFor(() => seen.length > 0);
    await sleep(100);
    expect(seen).toEqual([{ name: 'default', text: 'external 2' }]);
  });

  it('works for a sketch directory that did not exist', async () => {
    const seen: SketchChange[] = [];
    await files.watch('new', (c) => seen.push(c));
    await mkdir(join(root, 'new'), { recursive: true });
    await writeFile(join(root, 'new', 'acceleration.glsl'), 'x', 'utf8');
    await waitFor(() => seen.length > 0);
    expect(seen[0]).toEqual({ name: 'new', text: 'x' });
  });
});
