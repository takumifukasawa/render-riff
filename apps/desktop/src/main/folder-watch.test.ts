import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderChange, FolderFile, WatchedFolder } from '../shared/preload-api';
import {
  assertWatchedFolder,
  createFolderWatch,
  disposeFolderWatch,
  listFolderWatch,
  type FolderWatch,
} from './folder-watch';
import { MAX_FOLDER_FILES } from '../shared/ipc-validation';
import {
  createSketchFiles,
  disposeSketchFiles,
  loadSketchFiles,
  saveSketchFiles,
  type SketchFiles,
} from './sketch-files';

let base: string;
let root: string;
let files: SketchFiles;
let open: FolderWatch[];

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'folder-watch-'));
  root = join(base, 'project');
  mkdirSync(root);
  files = createSketchFiles(root, 20);
  open = [];
});
afterEach(async () => {
  for (const w of open) disposeFolderWatch(w);
  disposeSketchFiles(files);
  await rm(base, { recursive: true, force: true });
});

const at = (file: string, folder = 'materials') => join(root, folder, file);
const write = (file: string, text: string, folder = 'materials') =>
  writeFileSync(at(file, folder), text);
const list = (w: FolderWatch): Promise<FolderFile[]> => listFolderWatch(w, (f) => f);

async function start(folder: WatchedFolder = 'materials') {
  const log: FolderChange[] = [];
  const w = createFolderWatch(files, folder, (c) => log.push(c));
  open.push(w);
  const first = await list(w);
  /** The changes so far as `kind file text`. */
  const seen = () => log.map((c) => [c.kind, c.file, 'text' in c ? c.text : ''].join(' ').trim());
  const until = (want: string[]) =>
    vi.waitFor(() => expect(seen()).toEqual(want), { timeout: 8000, interval: 20 });
  /** A file made now is reported: so is everything before it. */
  let n = 0;
  const flush = async () => {
    const mark = `mark${n++}.glsl`;
    write(mark, 'm', folder);
    await vi.waitFor(() => expect(seen()).toContain(`added ${mark} m`), {
      timeout: 8000,
      interval: 20,
    });
    return seen().filter((s) => !s.includes('mark'));
  };
  return { w, log, first, seen, until, flush };
}

describe('folder watch (G5P3a)', () => {
  it('lists what exists, then reports an added, a changed and a deleted file by name', async () => {
    mkdirSync(at(''));
    write('b.glsl', 'b1');
    write('a.material.json', '{}');
    write('notes.txt', 'x');
    const t = await start();
    expect(t.first).toEqual([
      { file: 'a.material.json', text: '{}' },
      { file: 'b.glsl', text: 'b1' },
    ]);
    write('c.glsl', 'c1');
    await t.until(['added c.glsl c1']);
    write('b.glsl', 'b2');
    await t.until(['added c.glsl c1', 'changed b.glsl b2']);
    rmSync(at('a.material.json'));
    await t.until(['added c.glsl c1', 'changed b.glsl b2', 'removed a.material.json']);
    expect(t.log.at(-1)).toEqual({ folder: 'materials', file: 'a.material.json', kind: 'removed' });
  });

  it('an atomic save is one change; so is moving the old file away before the new one is written', async () => {
    mkdirSync(at(''));
    write('a.glsl', '1');
    const t = await start();
    write('a.glsl.77.tmp', '2');
    renameSync(at('a.glsl.77.tmp'), at('a.glsl'));
    await t.until(['changed a.glsl 2']);
    renameSync(at('a.glsl'), at('a.glsl~'));
    await list(t.w); // a scan while the file is away
    write('a.glsl', '3');
    await t.until(['changed a.glsl 2', 'changed a.glsl 3']);
  });

  it('G5R C2: a rename reports the old name and the new one together, in this order', async () => {
    mkdirSync(at(''));
    write('a.glsl', '1');
    const t = await start();
    const when: number[] = [];
    const push = t.log.push.bind(t.log);
    t.log.push = (...c) => (when.push(performance.now()), push(...c));
    renameSync(at('a.glsl'), at('b.glsl'));
    await list(t.w); // a scan that finds both
    expect(t.seen()).toEqual([]);
    await t.until(['removed a.glsl', 'added b.glsl 1']);
    expect(when[1]! - when[0]!).toBeLessThan(5);
    // a new file waits for one scan only, whatever goes meanwhile
    renameSync(at('b.glsl'), at('c.glsl'));
    await list(t.w);
    write('d.glsl', '1');
    rmSync(at('c.glsl'));
    await t.until(['removed a.glsl', 'added b.glsl 1', 'removed b.glsl', 'added d.glsl 1']);
  });

  it('temp, hidden and foreign names are never reported, nor is a folder with a good name', async () => {
    mkdirSync(at(''));
    const t = await start();
    for (const f of ['.a.glsl', '.#b.glsl', 'c.glsl.tmp', 'd.glsl~', 'e.post.json', 'f.cube'])
      write(f, 'x');
    mkdirSync(at('g.glsl'));
    expect(await t.flush()).toEqual([]);
  });

  it('G5R S3: a name that is not allowed is told, as the list of now', async () => {
    mkdirSync(at('', 'post'));
    write('my pass.post.json', '{}', 'post');
    const told: string[][] = [];
    const w = createFolderWatch(
      files,
      'post',
      () => {},
      (names) => told.push(names),
    );
    open.push(w);
    expect(await list(w)).toEqual([]);
    expect(w.misnamed).toEqual(['my pass.post.json']); // goes with the answer
    for (const f of ['scan.json', '.a.glsl', 'b.glsl~', 'notes.txt', 'ok.glsl'])
      write(f, 'x', 'post');
    await vi.waitFor(() => expect(told).toEqual([['my pass.post.json', 'scan.json']]), {
      timeout: 8000,
    });
    rmSync(at('scan.json', 'post'));
    renameSync(at('my pass.post.json', 'post'), at('my-pass.post.json', 'post'));
    await vi.waitFor(() => expect(told.at(-1)).toEqual([]), { timeout: 8000 });
  });

  it('a burst is a report per file with its last text', async () => {
    mkdirSync(at(''));
    const t = await start();
    for (let round = 0; round < 5; round++)
      for (let i = 0; i < 10; i++) write(`f${i}.glsl`, `${i}-${round}`);
    await t.until(Array.from({ length: 10 }, (_, i) => `added f${i}.glsl ${i}-4`));
  });

  it('a folder made later is watched, and one deleted and made again keeps working', async () => {
    const t = await start();
    expect(t.first).toEqual([]);
    mkdirSync(at(''));
    write('a.glsl', '1');
    await t.until(['added a.glsl 1']);
    write('a.glsl', '2');
    await t.until(['added a.glsl 1', 'changed a.glsl 2']);
    rmSync(at(''), { recursive: true });
    await t.until(['added a.glsl 1', 'changed a.glsl 2', 'removed a.glsl']);
    mkdirSync(at(''));
    write('b.glsl', '1');
    await vi.waitFor(() => expect(t.seen()).toContain('added b.glsl 1'), { timeout: 8000 });
    write('b.glsl', '2');
    await vi.waitFor(() => expect(t.seen().at(-1)).toBe('changed b.glsl 2'), { timeout: 8000 });
    // swapped at once for another folder
    mkdirSync(join(root, 'next'));
    writeFileSync(join(root, 'next', 'b.glsl'), '3');
    renameSync(at(''), join(root, 'old'));
    renameSync(join(root, 'next'), at(''));
    await vi.waitFor(() => expect(t.seen().at(-1)).toBe('changed b.glsl 3'), { timeout: 8000 });
    write('b.glsl', '4');
    await vi.waitFor(() => expect(t.seen().at(-1)).toBe('changed b.glsl 4'), { timeout: 8000 });
  });

  it("the app's own saves are not reported, an outside edit back to a saved text is", async () => {
    mkdirSync(at(''));
    write('a.glsl', '0');
    const t = await start();
    const other = await start();
    await saveSketchFiles(files, 'materials', 'own', 'a.glsl');
    await saveSketchFiles(files, 'materials', 'made', 'new.glsl');
    await loadSketchFiles(files, 'materials', 'made.glsl', 'default text');
    expect(await t.flush()).toEqual([]);
    write('a.glsl', 'theirs');
    await vi.waitFor(() => expect(t.seen()).toContain('changed a.glsl theirs'), { timeout: 8000 });
    // a load of the edited file by anyone takes the report from nobody
    await loadSketchFiles(files, 'materials', 'a.glsl');
    write('a.glsl', 'own');
    await vi.waitFor(() => expect(t.seen().at(-1)).toBe('changed a.glsl own'), { timeout: 8000 });
    rmSync(at('new.glsl'));
    await vi.waitFor(() => expect(t.seen().at(-1)).toBe('removed new.glsl'), { timeout: 8000 });
    await vi.waitFor(() => expect(other.seen().at(-1)).toBe('removed new.glsl'), { timeout: 8000 });
    expect(other.seen()).toEqual(t.seen());
  });

  it('saves in flight while the folder is scanned are not taken for outside edits', async () => {
    mkdirSync(at(''));
    const t = await start();
    const saves: Promise<void>[] = [];
    for (let i = 0; i < 30; i++) {
      saves.push(saveSketchFiles(files, 'materials', `v${i}`, 'a.glsl'));
      await list(t.w);
    }
    await Promise.all(saves);
    expect(await t.flush()).toEqual([]);
  });

  it('a link out of the project is refused (file and folder); one inside it is read', async () => {
    const outside = join(base, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.glsl'), 'secret');
    mkdirSync(at(''));
    mkdirSync(join(root, 'sdf'));
    writeFileSync(join(root, 'sdf', 'in.glsl'), 'inside');
    symlinkSync(join(outside, 'secret.glsl'), at('out.glsl'));
    symlinkSync(join(root, 'sdf', 'in.glsl'), at('in.glsl'));
    symlinkSync(outside, join(root, 'post'));
    const t = await start();
    expect(t.first).toEqual([{ file: 'in.glsl', text: 'inside' }]);
    expect((await start('post')).first).toEqual([]);
    expect(await t.flush()).toEqual([]);
  });

  it('a file over the size cap is not reported; a known one keeps its last text', async () => {
    mkdirSync(at(''));
    write('a.glsl', '1');
    const t = await start();
    write('a.glsl', 'x'.repeat(300 * 1024));
    write('big.glsl', 'x'.repeat(300 * 1024));
    expect(await t.flush()).toEqual([]);
    write('a.glsl', '2');
    await vi.waitFor(() => expect(t.seen().at(-1)).toBe('changed a.glsl 2'), { timeout: 8000 });
  });

  it('post/: 34 files, its own names; more than the bound are named once', async () => {
    mkdirSync(at('', 'post'));
    for (let i = 0; i < 17; i++) {
      write(`p${i}.post.json`, '{}', 'post');
      write(`p${i}.glsl`, 'g', 'post');
    }
    write('a.material.json', '{}', 'post');
    const t = await start('post');
    expect(t.first).toHaveLength(34);
    write('p0.post.json', '{"a":1}', 'post');
    await t.until(['changed p0.post.json {"a":1}']);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < MAX_FOLDER_FILES - 34 + 1; i++) write(`a${1000 + i}.glsl`, 'g', 'post');
    await vi.waitFor(() => expect(t.w.known.size).toBe(MAX_FOLDER_FILES), { timeout: 8000 });
    await list(t.w);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(t.seen().filter((s) => s.startsWith('removed'))).toEqual([]);
    warn.mockRestore();
  });

  it('only the allow-listed folders', () => {
    for (const ok of ['materials', 'post']) expect(() => assertWatchedFolder(ok)).not.toThrow();
    for (const bad of ['vfx', '..', '', 'toString', '__proto__', 3, null, ['post']])
      expect(() => assertWatchedFolder(bad)).toThrow(/cannot be watched/);
  });

  it('dispose: nothing is reported any more, a listing under way fails', async () => {
    mkdirSync(at(''));
    const t = await start();
    const other = await start();
    write('a.glsl', '1');
    const late = list(t.w);
    disposeFolderWatch(t.w);
    await expect(late).rejects.toThrow(/was closed/);
    await vi.waitFor(() => expect(other.seen()).toEqual(['added a.glsl 1']), { timeout: 8000 });
    expect(t.seen()).toEqual([]);
    expect(files.written.size).toBe(1);
  });
});
