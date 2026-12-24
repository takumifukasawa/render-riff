import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultScene, serializeSceneFile, type Scene } from '@render-riff/scene';
import {
  createSceneSaves,
  loadScene,
  saveScene,
  scenesSettled,
  type SceneSaves,
} from './scene-save';
import { createWriteGate, holdWrites, type WriteGate } from './write-gate';

/** SV1: a scene file changed outside the app is not overwritten by a save. */
let root: string;
let gate: WriteGate;
let saves: SceneSaves;
const FILE = 'scenes/main.scene.json';
const at = (p: string) => join(root, ...p.split('/'));
const read = (p: string) => readFileSync(at(p), 'utf8');
/** The default scene with its first entity renamed. */
const scene = (name: string): Scene => {
  const s = defaultScene();
  return { ...s, entities: s.entities.map((e, i) => (i === 0 ? { ...e, name } : e)) };
};
const text = (name: string) => serializeSceneFile(scene(name));
const load = () => loadScene(saves, 'main', async () => null);
const save = (name: string, mode?: 'save' | 'overwrite' | 'leave') =>
  saveScene(saves, 'main', scene(name), mode);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-sv1-'));
  mkdirSync(join(root, 'scenes'));
  gate = createWriteGate((p) => existsSync(at(p)));
  saves = createSceneSaves(() => root, gate);
  writeFileSync(at(FILE), text('loaded'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('a scene save compares the file first (SV1, H1)', () => {
  it('writes nothing over an outside change, however often it is asked', async () => {
    await load();
    writeFileSync(at(FILE), text('outside'));
    for (const n of ['a', 'b'])
      expect(await save(n)).toEqual({ conflict: { file: FILE, problem: null } });
    expect(read(FILE)).toBe(text('outside'));
  });

  it('a touch, an identical rewrite and the same text as the save are no conflict', async () => {
    await load();
    utimesSync(at(FILE), new Date(), new Date(Date.now() + 5000));
    expect(await save('a')).toEqual({});
    writeFileSync(at(FILE), text('a'));
    expect(await save('b')).toEqual({});
    writeFileSync(at(FILE), text('c'));
    expect(await save('c')).toEqual({});
    expect(read(FILE)).toBe(text('c'));
  });

  it("the app's own saves never count as outside, also when several are on their way", async () => {
    await load();
    expect(await Promise.all([save('a'), save('b'), save('c')])).toEqual([{}, {}, {}]);
    expect(read(FILE)).toBe(text('c'));
  });

  it('a deleted file is written again', async () => {
    await load();
    rmSync(at(FILE));
    expect(await save('a')).toEqual({});
    expect(read(FILE)).toBe(text('a'));
  });

  it('Keep mine writes over the version that was asked about, not over a newer one', async () => {
    await load();
    writeFileSync(at(FILE), text('outside'));
    await save('mine');
    writeFileSync(at(FILE), text('newer'));
    expect((await save('mine', 'overwrite')).conflict).toBeDefined();
    expect(read(FILE)).toBe(text('newer'));
    expect(await save('mine', 'overwrite')).toEqual({});
    expect(read(FILE)).toBe(text('mine'));
    expect(readdirSync(at('scenes'))).toEqual(['main.scene.json']);
    expect(await save('next')).toEqual({});
  });

  it('an outside text that is no scene says why, and Keep mine keeps it next to the scene', async () => {
    await load();
    writeFileSync(at(FILE), '<<<<<<< HEAD');
    const c = (await save('mine')).conflict;
    expect(c?.problem).toMatch(/not JSON/);
    expect(await save('mine', 'overwrite')).toEqual({ kept: `${FILE}.bad` });
    expect(read(`${FILE}.bad`)).toBe('<<<<<<< HEAD');
    expect(read(FILE)).toBe(text('mine'));
  });

  it('a load takes the outside version as the known one', async () => {
    await load();
    writeFileSync(at(FILE), text('outside'));
    await save('mine');
    expect((await load()).scene).toEqual(scene('outside'));
    expect(await save('next')).toEqual({});
  });

  it('a file replaced after a bad load or a migration is saved over as before', async () => {
    writeFileSync(at(FILE), 'broken');
    expect((await load()).origin).toBe('default');
    expect(await save('a')).toEqual({});
  });
});

describe('the copy of the editor version (SV1)', () => {
  it('never replaces an older copy; the same text is kept once', async () => {
    await load();
    writeFileSync(at(FILE), text('outside'));
    const conflict = { file: FILE, problem: null };
    expect(await save('a', 'leave')).toEqual({ conflict, kept: `${FILE}.mine1` });
    expect(await save('a', 'leave')).toEqual({ conflict, kept: `${FILE}.mine1` });
    expect(await save('b', 'leave')).toEqual({ conflict, kept: `${FILE}.mine2` });
    expect([read(`${FILE}.mine1`), read(`${FILE}.mine2`)]).toEqual([text('a'), text('b')]);
    expect(read(FILE)).toBe(text('outside'));
  });

  it('is not made when the file was not changed outside', async () => {
    await load();
    expect(await save('a', 'leave')).toEqual({});
    expect(readdirSync(at('scenes'))).toEqual(['main.scene.json']);
    expect(read(FILE)).toBe(text('a'));
  });
});

describe('the saves main waits for on quit (SV1, M3)', () => {
  it('includes one that waits for a rename', async () => {
    let release = () => {};
    const op = holdWrites(
      gate,
      () => true,
      () => new Promise<void>((r) => (release = r)),
    );
    for (let i = 0; i < 20 && !gate.hold; i++) await Promise.resolve();
    void save('last');
    let settled = false;
    const wait = scenesSettled(saves).then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    release();
    await Promise.all([op, wait]);
    expect(read(FILE)).toBe(text('last'));
  });
});
