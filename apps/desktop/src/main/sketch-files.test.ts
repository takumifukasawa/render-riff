import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ACCELERATION,
  MAX_CUBE_BYTES,
  SketchFiles,
  type SketchChange,
  type SketchWatch,
  checkSketchFiles,
  createSketchFiles,
  disposeSketchFiles,
  listSketchFiles,
  loadSketchFiles,
  replaceSketchFiles,
  watchSketchFiles,
  saveSketchFiles,
} from './sketch-files';

let root: string;
let files: SketchFiles;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sketches-'));
  files = createSketchFiles(root, 20);
});
afterEach(async () => {
  disposeSketchFiles(files);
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
    const text = await loadSketchFiles(files, 'default');
    expect(text).toBe(DEFAULT_ACCELERATION);
    expect(text).toContain('vec3 acceleration(vec3 position, vec3 velocity, float time)');
    expect(await readFile(join(root, 'default', 'acceleration.glsl'), 'utf8')).toBe(text);
  });

  it('the created default is the committed sketch and the engine default (U09)', async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const repo = resolve(here, '../../../..');
    const sketch = await readFile(join(repo, 'sketches/default/acceleration.glsl'), 'utf8');
    const engine = await readFile(
      join(here, '../renderer/src/fixtures/acceleration-default.glsl'),
      'utf8',
    );
    expect(DEFAULT_ACCELERATION).toBe(sketch);
    expect(DEFAULT_ACCELERATION).toBe(engine);
  });

  it('rejects path traversal names', async () => {
    await expect(loadSketchFiles(files, '../x')).rejects.toThrow(/invalid sketch name/);
  });

  it('save round-trips and does not report its own write', async () => {
    await loadSketchFiles(files, 'default');
    const seen: SketchChange[] = [];
    await watchSketchFiles(files, 'default', (c) => seen.push(c));
    await saveSketchFiles(
      files,
      'default',
      '// 日本語\nvec3 acceleration(vec3 p, vec3 v, float t) { return p; }\n',
    );
    await sleep(200);
    expect(seen).toEqual([]);
    expect(await loadSketchFiles(files, 'default')).toContain('日本語');
  });

  it('reports an external save once, with the new text', async () => {
    // A wide debounce window and two SYNCHRONOUS writes (no event-loop turn between them), so a
    // loaded host cannot stretch the gap between the two fs events past the window and split
    // them into two reports (the shared 20 ms `files` made this flaky).
    const slow = createSketchFiles(root, 400);
    try {
      await loadSketchFiles(slow, 'default');
      const seen: SketchChange[] = [];
      await watchSketchFiles(slow, 'default', (c) => seen.push(c));
      const p = join(root, 'default', 'acceleration.glsl');
      writeFileSync(p, 'external 1', 'utf8');
      writeFileSync(p, 'external 2', 'utf8');
      await waitFor(() => seen.length > 0);
      await sleep(600);
      expect(seen).toEqual([{ name: 'default', text: 'external 2' }]);
    } finally {
      disposeSketchFiles(slow);
    }
  });

  it('works for a sketch directory that did not exist', async () => {
    const seen: SketchChange[] = [];
    await watchSketchFiles(files, 'new', (c) => seen.push(c));
    await mkdir(join(root, 'new'), { recursive: true });
    await writeFile(join(root, 'new', 'acceleration.glsl'), 'x', 'utf8');
    await waitFor(() => seen.length > 0);
    expect(seen[0]).toEqual({ name: 'new', text: 'x' });
  });

  it('serializes concurrent saves: last one wins, no leftover tmp files, no errors', async () => {
    await loadSketchFiles(files, 'default');
    const texts = Array.from({ length: 20 }, (_, i) => `// save ${i}\n`.repeat(200));
    await Promise.all(texts.map((t) => saveSketchFiles(files, 'default', t)));
    expect(await readFile(join(root, 'default', 'acceleration.glsl'), 'utf8')).toBe(texts[19]);
    expect((await readdir(join(root, 'default'))).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('does not record lastKnown when the write fails (external change still reported)', async () => {
    await loadSketchFiles(files, 'default');
    // Make the target a directory so rename fails.
    await rm(join(root, 'default', 'acceleration.glsl'));
    await mkdir(join(root, 'default', 'acceleration.glsl'));
    await expect(saveSketchFiles(files, 'default', 'never written')).rejects.toThrow();
    await rm(join(root, 'default', 'acceleration.glsl'), { recursive: true });
    const seen: SketchChange[] = [];
    await watchSketchFiles(files, 'default', (c) => seen.push(c));
    // Under full-check load the fs watcher can miss a write that lands right after it is armed
    // (tech-debt 2026-12-07), so the same external text is written again until it is reported.
    // A recorded lastKnown would suppress every one of these writes, so the assertion still holds.
    const target = join(root, 'default', 'acceleration.glsl');
    const end = Date.now() + 5000;
    while (seen.length === 0) {
      if (Date.now() > end) throw new Error('timeout: no change reported for an external write');
      await writeFile(target, 'never written', 'utf8');
      await waitFor(() => seen.length > 0, 500).catch(() => undefined);
    }
    expect(seen[0]?.text).toBe('never written');
    expect((await readdir(join(root, 'default'))).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('shares one watcher per sketch: a second listener does not close the first', async () => {
    await loadSketchFiles(files, 'default');
    const a: SketchChange[] = [];
    const b: SketchChange[] = [];
    const disposeA = await watchSketchFiles(files, 'default', (c) => a.push(c));
    const disposeB = await watchSketchFiles(files, 'default', (c) => b.push(c));
    const p = join(root, 'default', 'acceleration.glsl');
    await writeFile(p, 'one', 'utf8');
    await waitFor(() => a.length > 0 && b.length > 0);
    disposeB();
    await writeFile(p, 'two', 'utf8');
    await waitFor(() => a.length > 1);
    expect(a.map((c) => c.text)).toEqual(['one', 'two']);
    expect(b.map((c) => c.text)).toEqual(['one']);
    disposeA();
  });

  describe('one file per editable function (T309)', () => {
    const FN = 'vfx-pointcloud';

    it('creates a non-default file from the fallback and leaves acceleration.glsl alone', async () => {
      await loadSketchFiles(files, 'default');
      const text = await loadSketchFiles(files, FN, 'update.glsl', '// default update\n');
      expect(text).toBe('// default update\n');
      expect(await readFile(join(root, FN, 'update.glsl'), 'utf8')).toBe(text);
      // Later loads read the file, not the fallback.
      await saveSketchFiles(files, FN, '// mine\n', 'update.glsl');
      expect(await loadSketchFiles(files, FN, 'update.glsl', '// default update\n')).toBe(
        '// mine\n',
      );
      expect(await loadSketchFiles(files, 'default')).toBe(DEFAULT_ACCELERATION);
    });

    it('G0d: vfx/<id>.vfx.json is copied from the built-in once and never overwritten', async () => {
      // the output side passes the shipped text (packages/vfx builtinEffectFile; main does not import vfx, C3)
      const builtin = { file: 'trails.vfx.json', text: '{"id": "trails"}\n' };
      const text = await loadSketchFiles(files, 'vfx', builtin.file, builtin.text);
      expect(text).toBe(builtin.text);
      const path = join(root, 'vfx', 'trails.vfx.json');
      expect(await readFile(path, 'utf8')).toBe(builtin.text);
      // the project's copy is its own: edited, it is read back, never replaced by the built-in
      await writeFile(path, '{"edited": true}\n');
      expect(await loadSketchFiles(files, 'vfx', builtin.file, builtin.text)).toBe(
        '{"edited": true}\n',
      );
      expect(await readFile(path, 'utf8')).toBe('{"edited": true}\n');
      expect(await readdir(join(root, 'vfx'))).toEqual(['trails.vfx.json']);
    });

    it('M2b: a material file is listed, loaded and watched; a missing one is not created', async () => {
      const file = 'stripes.material.json';
      await expect(loadSketchFiles(files, 'materials', file)).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await mkdir(join(root, 'materials'), { recursive: true });
      await writeFile(join(root, 'materials', file), '{"v": 1}');
      expect(await listSketchFiles(files, 'materials')).toEqual([file]);
      expect(await loadSketchFiles(files, 'materials', file)).toBe('{"v": 1}');
      const got: SketchChange[] = [];
      const dispose = await watchSketchFiles(files, 'materials', (c) => got.push(c), file);
      await writeFile(join(root, 'materials', file), '{"v": 2}');
      await waitFor(() => got.length > 0);
      expect(got.at(-1)).toEqual({ name: 'materials', file, text: '{"v": 2}' });
      dispose();
    });

    it('G5P3: a post file is saved, listed and loaded; a missing one is not created', async () => {
      const file = 'scan.post.json';
      await expect(loadSketchFiles(files, 'post', file)).rejects.toMatchObject({ code: 'ENOENT' });
      await saveSketchFiles(files, 'post', '{"v": 1}', file);
      expect(await listSketchFiles(files, 'post')).toEqual([file]);
      expect(await loadSketchFiles(files, 'post', file)).toBe('{"v": 1}');
    });

    it('throws ENOENT for a missing non-default file without a fallback', async () => {
      await expect(loadSketchFiles(files, FN, 'update.glsl')).rejects.toMatchObject({
        code: 'ENOENT',
      });
    });

    it('refuses to load a .glsl above the 256 KB cap, with a clear error; a .cube may be larger', async () => {
      await mkdir(join(root, FN), { recursive: true });
      await writeFile(join(root, FN, 'big.glsl'), 'a'.repeat(256 * 1024 + 1));
      await expect(loadSketchFiles(files, FN, 'big.glsl')).rejects.toThrow(/too large.*262144/);
      await writeFile(join(root, FN, 'ok.glsl'), 'a'.repeat(256 * 1024));
      expect((await loadSketchFiles(files, FN, 'ok.glsl')).length).toBe(256 * 1024);
      await writeFile(join(root, FN, 'lut.cube'), 'a'.repeat(1024 * 1024));
      expect((await loadSketchFiles(files, FN, 'lut.cube')).length).toBe(1024 * 1024);
      await writeFile(join(root, FN, 'huge.cube'), 'a'.repeat(MAX_CUBE_BYTES + 1));
      await expect(loadSketchFiles(files, FN, 'huge.cube')).rejects.toThrow(/too large/);
    });

    it('rejects file names that are not <name>.glsl', async () => {
      await expect(loadSketchFiles(files, FN, '../x.glsl', 'x')).rejects.toThrow(
        /invalid sketch file/,
      );
      await expect(saveSketchFiles(files, FN, 'x', 'update.txt')).rejects.toThrow(
        /invalid sketch file/,
      );
    });

    it('reports external edits per file with the file name; the default file stays unchanged', async () => {
      await loadSketchFiles(files, FN, 'update.glsl', 'a');
      await loadSketchFiles(files, 'default');
      const seen: SketchChange[] = [];
      const seenDefault: SketchChange[] = [];
      await watchSketchFiles(files, FN, (c) => seen.push(c), 'update.glsl');
      await watchSketchFiles(files, 'default', (c) => seenDefault.push(c));
      await saveSketchFiles(files, FN, 'own save', 'update.glsl'); // echo is suppressed
      await writeFile(join(root, FN, 'update.glsl'), 'external', 'utf8');
      await waitFor(() => seen.length > 0);
      await sleep(100);
      expect(seen).toEqual([{ name: FN, file: 'update.glsl', text: 'external' }]);
      expect(seenDefault).toEqual([]);
    });

    it('G3-8: a check that overlaps an own write is not reported (the echo raced lastKnown)', async () => {
      await loadSketchFiles(files, FN, 'update.glsl', 'a');
      const seen: SketchChange[] = [];
      await watchSketchFiles(files, FN, (c) => seen.push(c), 'update.glsl');
      // the disk already holds the new text while lastKnown is still the old one: what a watcher
      // check sees when its read lands between the rename and the lastKnown update of the save
      await writeFile(join(root, FN, 'update.glsl'), 'own save', 'utf8');
      let open = () => {};
      files.writeQueue.set(`${FN}/update.glsl`, new Promise<void>((r) => (open = r))); // an earlier write still running
      const saving = saveSketchFiles(files, FN, 'own save', 'update.glsl');
      await checkSketchFiles(files, FN, 'update.glsl');
      open();
      await saving;
      await sleep(100);
      expect(seen).toEqual([]);
      // an edit after the write is still reported
      await writeFile(join(root, FN, 'update.glsl'), 'external', 'utf8');
      await waitFor(() => seen.length > 0);
      expect(seen).toEqual([{ name: FN, file: 'update.glsl', text: 'external' }]);
    });

    describe('RX1: a load does not swallow an outside edit', () => {
      const path = () => join(root, FN, 'update.glsl');
      const edit = { name: FN, file: 'update.glsl', text: 'external' };

      it('a load between the edit and its check: every listener still hears of it, once', async () => {
        await loadSketchFiles(files, FN, 'update.glsl', 'a');
        const a: SketchChange[] = [];
        const b: SketchChange[] = [];
        // a listener that loads the file again on each change (as the output window does)
        await watchSketchFiles(
          files,
          FN,
          (c) => {
            a.push(c);
            void loadSketchFiles(files, FN, 'update.glsl');
          },
          'update.glsl',
        );
        await watchSketchFiles(files, FN, (c) => b.push(c), 'update.glsl');
        writeFileSync(path(), 'external', 'utf8');
        expect(await loadSketchFiles(files, FN, 'update.glsl')).toBe('external');
        await checkSketchFiles(files, FN, 'update.glsl');
        expect(a).toEqual([edit]);
        expect(b).toEqual([edit]);
        await sleep(200);
        expect(a).toHaveLength(1);
        expect(b).toHaveLength(1);
      });

      it('an edit between the first load and the watch is reported', async () => {
        await loadSketchFiles(files, FN, 'update.glsl', 'a');
        writeFileSync(path(), 'external', 'utf8');
        await sleep(100); // its file event is over before the watcher exists
        const seen: SketchChange[] = [];
        await watchSketchFiles(files, FN, (c) => seen.push(c), 'update.glsl');
        await waitFor(() => seen.length > 0);
        await sleep(100);
        expect(seen).toEqual([edit]);
      });

      it('a load that reads an own save before it is recorded does not report it', async () => {
        await loadSketchFiles(files, FN, 'update.glsl', 'a');
        const seen: SketchChange[] = [];
        await watchSketchFiles(files, FN, (c) => seen.push(c), 'update.glsl');
        // the disk holds the own text while the save has not recorded it yet
        writeFileSync(path(), 'own save', 'utf8');
        let open = () => {};
        files.writeQueue.set(`${FN}/update.glsl`, new Promise<void>((r) => (open = r)));
        const saving = saveSketchFiles(files, FN, 'own save', 'update.glsl');
        expect(await loadSketchFiles(files, FN, 'update.glsl')).toBe('own save');
        await sleep(100);
        open();
        await saving;
        await sleep(200);
        expect(seen).toEqual([]);
      });
    });
  });
});

describe('LUT loading (V03)', () => {
  it('loading a LUT refuses a symlinked file or sketch folder (V03)', async () => {
    const { symlink } = await import('node:fs/promises');
    const outside = await mkdtemp(join(tmpdir(), 'outside-'));
    try {
      await writeFile(join(outside, 'secret.cube'), 'x');
      await mkdir(join(root, 'a'));
      await writeFile(join(root, 'a', 'plain.cube'), 'ok');
      await symlink(join(outside, 'secret.cube'), join(root, 'a', 'link.cube'));
      await symlink(outside, join(root, 'linked'));
      expect(await loadSketchFiles(files, 'a', 'plain.cube')).toBe('ok');
      await expect(loadSketchFiles(files, 'a', 'link.cube')).rejects.toThrow(/symbolic link/);
      await expect(loadSketchFiles(files, 'linked', 'secret.cube')).rejects.toThrow(
        /symbolic link/,
      );
      // Refused, not treated as missing: nothing is written over the link.
      await expect(loadSketchFiles(files, 'a', 'link.cube', 'fallback')).rejects.toThrow(
        /symbolic link/,
      );
      expect(await readFile(join(outside, 'secret.cube'), 'utf8')).toBe('x');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe('symlinks out of the project folder (RV01, review try-out L)', () => {
  it.runIf(process.platform !== 'win32')(
    'a linked sketch folder pointing outside: shader reads and writes are refused',
    async () => {
      const { symlink } = await import('node:fs/promises');
      const outside = await mkdtemp(join(tmpdir(), 'outside-'));
      try {
        await writeFile(join(outside, 'update.glsl'), 'theirs');
        await symlink(outside, join(root, 'vfx-x'));
        await expect(loadSketchFiles(files, 'vfx-x', 'update.glsl')).rejects.toThrow(/outside/);
        await expect(saveSketchFiles(files, 'vfx-x', 'mine', 'update.glsl')).rejects.toThrow(
          /outside/,
        );
        await expect(
          loadSketchFiles(files, 'vfx-x', 'new.glsl', 'fallback'), // not even a fallback file
        ).rejects.toThrow(/outside/);
        expect(await readFile(join(outside, 'update.glsl'), 'utf8')).toBe('theirs');
        expect((await readdir(outside)).sort()).toEqual(['update.glsl']);
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    },
  );
});

describe('G1c listSketchFiles', () => {
  it('lists the sketch files of a folder, sorted; [] when the folder is absent', async () => {
    expect(await listSketchFiles(files, 'vfx')).toEqual([]);
    await mkdir(join(root, 'vfx'), { recursive: true });
    await writeFile(join(root, 'vfx', 'b.vfx.json'), '{}');
    await writeFile(join(root, 'vfx', 'a.vfx.json'), '{}');
    await writeFile(join(root, 'vfx', 'notes.txt'), 'x');
    expect(await listSketchFiles(files, 'vfx')).toEqual(['a.vfx.json', 'b.vfx.json']);
    await expect(listSketchFiles(files, '../x')).rejects.toThrow(/invalid sketch name/);
  });

  it('a watched effect file reports an outside change, not its own save', async () => {
    const seen: SketchChange[] = [];
    await loadSketchFiles(files, 'vfx', 'a.vfx.json', '{"v":1}\n');
    const off = await watchSketchFiles(files, 'vfx', (c) => seen.push(c), 'a.vfx.json');
    await saveSketchFiles(files, 'vfx', '{"v":2}\n', 'a.vfx.json');
    await new Promise((r) => setTimeout(r, 150));
    expect(seen).toEqual([]);
    await writeFile(join(root, 'vfx', 'a.vfx.json'), '{"v":3}\n');
    await expect.poll(() => seen.length, { timeout: 3000 }).toBe(1);
    expect(seen[0]).toEqual({ name: 'vfx', file: 'a.vfx.json', text: '{"v":3}\n' });
    off();
  });
});

describe('replaceSketchFiles (G5P4)', () => {
  const text = () => readFile(join(root, 'post', 'a.post.json'), 'utf8');
  const replace = (next: string, expected: string | null) =>
    replaceSketchFiles(files, 'post', 'a.post.json', next, expected);

  it('writes over the text it expects, and nothing over another one', async () => {
    expect(await replace('one', null)).toEqual({ ok: true });
    expect(await replace('two', 'one')).toEqual({ ok: true });
    await writeFile(join(root, 'post', 'a.post.json'), 'outside');
    expect(await replace('three', 'two')).toEqual({ ok: false, current: 'outside' });
    expect(await text()).toBe('outside');
    expect(await readdir(join(root, 'post'))).toEqual(['a.post.json']); // no temp file
  });

  it('a new file never replaces one; a file that went away is a conflict', async () => {
    expect(await replace('new', 'was here')).toEqual({ ok: false, current: null });
    await mkdir(join(root, 'post'), { recursive: true });
    await writeFile(join(root, 'post', 'a.post.json'), 'theirs');
    expect(await replace('mine', null)).toEqual({ ok: false, current: 'theirs' });
    expect(await text()).toBe('theirs');
  });

  it('two calls from the same text: one writes, the other is told', async () => {
    await replace('base', null);
    const r = await Promise.all([replace('x', 'base'), replace('y', 'base')]);
    expect(r).toEqual([{ ok: true }, { ok: false, current: 'x' }]);
  });

  it('a refused write does not hide the outside edit from the file watch', async () => {
    await replace('base', null);
    const seen: SketchChange[] = [];
    await watchSketchFiles(files, 'post', (c) => void seen.push(c), 'a.post.json');
    await sleep(60);
    await writeFile(join(root, 'post', 'a.post.json'), 'outside');
    expect((await replace('mine', 'base')).ok).toBe(false);
    await waitFor(() => seen.some((c) => c.text === 'outside'));
  });
});

describe('an OS watch that fails (DA1)', () => {
  type Fake = EventEmitter & { close: () => void };
  const setup = (rearmMs: number, open: (n: number) => void = () => {}) => {
    const made: Fake[] = [];
    let tries = 0;
    const watch = () => {
      open(++tries);
      const w = Object.assign(new EventEmitter(), { close: vi.fn() });
      made.push(w);
      return w as unknown as ReturnType<SketchWatch>;
    };
    files = createSketchFiles(root, 5, undefined, { watch, rearmMs });
    return { made, tries: () => tries };
  };
  const path = () => join(root, 'vfx', 'a.glsl');
  const start = async (seen: SketchChange[]) => {
    await saveSketchFiles(files, 'vfx', 'one', 'a.glsl');
    return watchSketchFiles(files, 'vfx', (c) => void seen.push(c), 'a.glsl');
  };

  it('is closed and opened again later; an edit made meanwhile is reported', async () => {
    const { made } = setup(20);
    const seen: SketchChange[] = [];
    await start(seen);
    await sleep(30);
    made[0]!.emit('error', new Error('EPERM'));
    expect(made[0]!.close).toHaveBeenCalled();
    writeFileSync(path(), 'two');
    expect(made).toHaveLength(1); // not at once
    await waitFor(() => seen.length > 0);
    expect(made).toHaveLength(2);
    expect(seen.map((c) => c.text)).toEqual(['two']);
  });

  it('while the folder is gone it is tried once per interval, and the folder is not made again', async () => {
    const { made, tries } = setup(20, (n) => {
      if (n > 1 && n < 4) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });
    const seen: SketchChange[] = [];
    await start(seen);
    await rm(join(root, 'vfx'), { recursive: true });
    made[0]!.emit('error', new Error('EPERM'));
    await waitFor(() => made.length === 2);
    expect(tries()).toBe(4);
    expect(await readdir(root)).toEqual([]);
  });

  it('nothing is opened after the last listener went or the service was closed', async () => {
    const { made } = setup(10);
    const stop = await start([]);
    made[0]!.emit('error', new Error('EPERM'));
    stop();
    await start([]);
    expect(made).toHaveLength(2);
    made[1]!.emit('error', new Error('EPERM'));
    disposeSketchFiles(files);
    await sleep(50);
    expect(made).toHaveLength(2);
  });
});
