import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHANNELS } from '../shared/channels';
import type { FolderChange } from '../shared/preload-api';
import { MAX_WATCHED_PAIRS_PER_RENDERER } from './sketch-watch-limits';
import { createWriteGate } from './write-gate';

/** G5P3a: the folder watch over the real handlers (fake `ipcMain`, a real project folder). */
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
const base = mkdtempSync(join(tmpdir(), 'rr-folder-ipc-'));
const project = join(base, 'project');
let quit = () => {};

vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
  },
  app: {
    isPackaged: false,
    getPath: () => join(base, 'user'),
    getAppPath: () => join(base, 'app'),
    on: (ev: string, fn: () => void) => {
      if (ev === 'will-quit') quit = fn;
    },
  },
}));

const PAGE = 'http://localhost:5173/?role=output';
function createWindow() {
  const sent: [string, unknown][] = [];
  let destroyed = false;
  const sender = Object.assign(new EventEmitter(), {
    isDestroyed: () => destroyed,
    send: (ch: string, v: unknown) => sent.push([ch, v]),
  });
  return {
    sent,
    changes: () =>
      sent
        .filter(([ch]) => ch === CHANNELS.sketchFolderChange)
        .map(([, v]) => v as { seq: number; change: FolderChange }),
    call: async (ch: string, ...args: unknown[]) =>
      handlers.get(ch)!({ sender, senderFrame: { url: PAGE } }, ...args),
    destroy: () => {
      destroyed = true;
      sender.emit('destroyed');
    },
  };
}
const put = (path: string, text: string) => writeFileSync(join(project, path), text);
const soon = (fn: () => void) => vi.waitFor(fn, { timeout: 8000, interval: 20 });

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  process.env['RENDER_RIFF_SKETCH_ROOT'] = project;
  for (const d of ['materials', 'post', 'vfx']) mkdirSync(join(project, d), { recursive: true });
  const { registerSketchIpc } = await import('./sketch-files-ipc');
  registerSketchIpc(createWriteGate());
});
afterAll(() => {
  quit();
  rmSync(base, { recursive: true, force: true });
});

it('sketch:load reads the 17th SDF map of a window too, and reports its changes (MS1)', async () => {
  const w = createWindow();
  mkdirSync(join(project, 'sdf'), { recursive: true });
  for (let i = 0; i < 17; i++) {
    put(`sdf/m${i}.glsl`, `// ${i}`);
    expect(await w.call(CHANNELS.sketchLoad, 'sdf', `m${i}.glsl`)).toBe(`// ${i}`);
  }
  const change = { name: 'sdf', file: 'm16.glsl', text: '// edited' };
  // written again until it is reported: a write right after a watch opened may be missed
  await vi.waitFor(
    () => {
      if (w.sent.length === 0) put('sdf/m16.glsl', '// edited');
      expect(w.sent.at(-1)).toEqual([CHANNELS.sketchExternalChange, change]);
    },
    { timeout: 8000, interval: 500 },
  );
  w.destroy();
});

describe('sketch:watch-folder (G5P3a)', () => {
  it('answers the files, sends the changes in order, and answers again with the files of now', async () => {
    const w = createWindow();
    put('materials/a.glsl', '1');
    const first = (await w.call(CHANNELS.sketchWatchFolder, 'materials')) as { seq: number };
    expect(first).toMatchObject({ files: [{ file: 'a.glsl', text: '1' }], misnamed: [] });
    put('materials/b.glsl', '1');
    await soon(() => expect(w.changes()).toHaveLength(1));
    expect(w.changes()[0]!.seq).toBeGreaterThan(first.seq);
    const again = (await w.call(CHANNELS.sketchWatchFolder, 'materials')) as { seq: number };
    expect(again).toMatchObject({ files: [{ file: 'a.glsl' }, { file: 'b.glsl' }] });
    expect(again.seq).toBe(w.changes()[0]!.seq);
    await w.call(CHANNELS.sketchUnwatchFolder, 'materials');
    const other = createWindow();
    await other.call(CHANNELS.sketchWatchFolder, 'materials');
    put('materials/b.glsl', '2');
    await soon(() => expect(other.changes()).toHaveLength(1));
    expect(w.changes()).toHaveLength(1);
    w.destroy();
    other.destroy();
  });

  it('G5R S3: the misnamed files go with the answer, a new list as a message', async () => {
    const w = createWindow();
    put('post/a b.glsl', '1');
    expect(await w.call(CHANNELS.sketchWatchFolder, 'post')).toMatchObject({
      misnamed: ['a b.glsl'],
    });
    rmSync(join(project, 'post/a b.glsl'));
    await soon(() => expect(w.changes()).toMatchObject([{ folder: 'post', misnamed: [] }]));
    w.destroy();
  });

  it('refuses any other folder', async () => {
    const w = createWindow();
    for (const bad of ['vfx', '../user', undefined])
      await expect(w.call(CHANNELS.sketchWatchFolder, bad)).rejects.toThrow(/cannot be watched/);
  });

  it('the files of a watched folder are free and heard of once; without it they are watched one by one', async () => {
    const w = createWindow();
    const plain = createWindow();
    put('materials/c.glsl', '1');
    await w.call(CHANNELS.sketchLoad, 'materials', 'c.glsl'); // a watch of its own, given up below
    await plain.call(CHANNELS.sketchLoad, 'materials', 'c.glsl');
    await w.call(CHANNELS.sketchWatchFolder, 'materials');
    await w.call(CHANNELS.sketchWatchFolder, 'post');
    for (let i = 0; i < 34; i++)
      for (const dir of ['materials', 'post']) {
        put(`${dir}/m${i}.glsl`, 'x');
        await w.call(CHANNELS.sketchLoad, dir, `m${i}.glsl`);
      }
    for (let i = 0; i < MAX_WATCHED_PAIRS_PER_RENDERER - 2; i++) {
      put(`vfx/v${i}.glsl`, 'x');
      await w.call(CHANNELS.sketchLoad, 'vfx', `v${i}.glsl`);
    }
    put('vfx/more.glsl', 'x');
    await expect(w.call(CHANNELS.sketchLoad, 'vfx', 'more.glsl')).rejects.toThrow(/too many/);
    put('materials/c.glsl', '2');
    await soon(() =>
      expect(w.changes().map((c) => c.change)).toContainEqual({
        folder: 'materials',
        file: 'c.glsl',
        kind: 'changed',
        text: '2',
      }),
    );
    // (the per-file watch may have missed the first edit: it came right after 62 watches were opened)
    put('materials/c.glsl', '3');
    const change = { name: 'materials', file: 'c.glsl', text: '3' };
    await soon(() => expect(plain.sent.at(-1)).toEqual([CHANNELS.sketchExternalChange, change]));
    expect(w.sent.filter(([ch]) => ch === CHANNELS.sketchExternalChange)).toEqual([]);
    w.destroy();
    plain.destroy();
  });

  it('a closed window frees its watches', async () => {
    const w = createWindow();
    const other = createWindow();
    await w.call(CHANNELS.sketchWatchFolder, 'post');
    await other.call(CHANNELS.sketchWatchFolder, 'post');
    w.destroy();
    put('post/z.post.json', '{}');
    await soon(() => expect(other.changes()).toHaveLength(1));
    expect(w.changes()).toEqual([]);
    other.destroy();
  });
});
