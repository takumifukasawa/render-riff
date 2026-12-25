// CF1: listing reads a clip once per size and mtime, and never the one being written.
import { appendFile, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { appendClipFrame, createClipWriter, finishClipWriter } from '@render-riff/frame-format';
import { createClipListCache, createClipSink, listClips, openClipFile } from './clip-files';
import { framePayload } from './testing/fake-link';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'rrlist-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

async function record(file: string, frames: number, footer: boolean): Promise<void> {
  const clip = await createClipSink(dir, file);
  const w = createClipWriter(clip);
  for (let i = 1; i <= frames; i++)
    await appendClipFrame(w, framePayload(i, 1000), { frameId: i, arkit: i / 30, receivedAt: i });
  if (footer) await finishClipWriter(w);
  await clip.close();
}

function reads() {
  const log: string[] = [];
  const open: typeof openClipFile = async (d, file) => {
    const src = await openClipFile(d, file);
    return {
      ...src,
      read: (o, n) => {
        log.push(file);
        return src.read(o, n);
      },
    };
  };
  return { log, open };
}

it('a clip without a footer is scanned once; again only when the file changed', async () => {
  await record('crashed.rrclip', 5, false);
  await record('good.rrclip', 3, true);
  const { log, open } = reads();
  const cache = createClipListCache();
  const first = await listClips(dir, { cache, open });
  expect(first.map((c) => [c.file, c.frames, c.recovered]).sort()).toEqual([
    ['crashed.rrclip', 5, true],
    ['good.rrclip', 3, false],
  ]);
  expect(log.length).toBeGreaterThan(0);
  log.length = 0;
  expect(await listClips(dir, { cache, open })).toEqual(first);
  expect(log).toEqual([]);

  await utimes(join(dir, 'good.rrclip'), 1, 1); // the same size, another mtime
  await appendFile(join(dir, 'crashed.rrclip'), await readFile(join(dir, 'crashed.rrclip')));
  await listClips(dir, { cache, open });
  expect(new Set(log)).toEqual(new Set(['good.rrclip', 'crashed.rrclip']));

  await rm(join(dir, 'crashed.rrclip'));
  expect((await listClips(dir, { cache, open })).map((c) => c.file)).toEqual(['good.rrclip']);
  expect([...cache.keys()]).toEqual(['good.rrclip']);
});

it('the clip being written is neither read nor listed', async () => {
  await record('now.rrclip', 5, false);
  await writeFile(join(dir, 'notes.txt'), '');
  const { log, open } = reads();
  expect(await listClips(dir, { open, writing: () => 'now.rrclip' })).toEqual([]);
  expect(log).toEqual([]);
  expect(await listClips(dir, { open, writing: () => null })).toHaveLength(1);
});
