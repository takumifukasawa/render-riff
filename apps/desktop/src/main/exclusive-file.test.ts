import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSketchFiles, replaceSketchFiles } from './sketch-files';
import { createTimelineFile, scanTimelines } from './timeline-files';

/** DA1: a new file on a disk without hard links (exFAT, some network disks). */
let linkError: string | null = null;
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  return {
    ...real,
    link: (from: string, to: string) =>
      linkError === null
        ? real.link(from, to)
        : Promise.reject(Object.assign(new Error(`${linkError}: link`), { code: linkError })),
  };
});

let root: string;
beforeEach(async () => void (root = await mkdtemp(join(tmpdir(), 'rr-exclusive-'))));
afterEach(async () => {
  linkError = null;
  await rm(root, { recursive: true, force: true });
});

describe.each(['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS', 'EISDIR'])('link fails: %s', (code) => {
  beforeEach(() => void (linkError = code));

  it('a new post file is made; an existing one is never replaced', async () => {
    const files = createSketchFiles(root, 20);
    const create = (text: string) => replaceSketchFiles(files, 'post', 'a.post.json', text, null);
    expect(await Promise.all([create('one'), create('two')])).toEqual([
      { ok: true },
      { ok: false, current: 'one' },
    ]);
    expect(await readdir(join(root, 'post'))).toEqual(['a.post.json']);
    expect(await readFile(join(root, 'post', 'a.post.json'), 'utf8')).toBe('one');
  });

  it('a new timeline is made with the signature the next scan sees; not over another one', async () => {
    const c = await createTimelineFile(root, 'intro', {});
    const scanned = await scanTimelines(root, new Map([['intro', c]]), () => {});
    expect(scanned.get('intro')).toBe(c);
    await writeFile(join(root, 'timelines', 'x.timeline.json'), 'theirs');
    await expect(createTimelineFile(root, 'x', {})).rejects.toThrow(/already exists/);
    expect(await readFile(join(root, 'timelines', 'x.timeline.json'), 'utf8')).toBe('theirs');
    expect((await readdir(join(root, 'timelines'))).sort()).toEqual([
      'intro.timeline.json',
      'x.timeline.json',
    ]);
  });
});

it('another link error is reported and leaves no file', async () => {
  linkError = 'EIO';
  await mkdir(join(root, 'timelines'));
  await expect(createTimelineFile(root, 'intro', {})).rejects.toThrow(/EIO/);
  expect(await readdir(join(root, 'timelines'))).toEqual([]);
});
