import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  copyItemPath,
  newFolder,
  newShader,
  renameItem,
  revealItem,
  trashItems,
  type FileOpsHost,
} from './project-files';
import { createWriteGate } from './write-gate';

/** PB02: the Project panel's file operations against a temp project (the OS side recorded). */
let tmp: string;
let root: string;
let outside: string;
let host: FileOpsHost & { trashed: string[]; revealed: string[]; copied: string[] };

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'rr-pb02-'));
  root = join(tmp, 'proj');
  outside = join(tmp, 'outside');
  mkdirSync(join(root, 'scenes'), { recursive: true });
  mkdirSync(join(root, 'sdf'));
  mkdirSync(outside);
  writeFileSync(join(root, 'project.json'), '{}');
  writeFileSync(join(root, 'sdf', 'sphere.glsl'), 'float map(vec3 p) { return length(p) - 1.0; }');
  writeFileSync(join(root, 'scenes', 'main.scene.json'), '{}');
  writeFileSync(join(outside, 'secret.txt'), 'x');
  const trashed: string[] = [];
  const revealed: string[] = [];
  const copied: string[] = [];
  host = {
    root,
    recordingsDir: join(tmp, 'recordings'),
    shaderTemplate: '// template\n',
    trash: async (abs) => {
      trashed.push(abs);
      rmSync(abs, { recursive: true }); // the "trash" of the test
    },
    reveal: (abs) => void revealed.push(abs),
    copy: (t) => void copied.push(t),
    sceneGuard: (fn) => fn([]),
    gate: createWriteGate(),
    trashed,
    revealed,
    copied,
  };
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('New Folder / New Shader', () => {
  it('creates a folder under a free default name, in the root or a folder', async () => {
    expect(await newFolder(host, '')).toEqual({ ok: true, path: 'new-folder' });
    expect(await newFolder(host, '')).toEqual({ ok: true, path: 'new-folder-2' });
    expect(await newFolder(host, 'sdf')).toEqual({ ok: true, path: 'sdf/new-folder' });
    expect(existsSync(join(root, 'new-folder-2'))).toBe(true);
  });

  it('creates a shader from the template, never over an existing file (case-insensitive)', async () => {
    writeFileSync(join(root, 'sdf', 'New-Shader.glsl'), 'mine');
    expect(await newShader(host, 'sdf')).toEqual({ ok: true, path: 'sdf/new-shader-2.glsl' });
    expect(readFileSync(join(root, 'sdf', 'new-shader-2.glsl'), 'utf8')).toBe('// template\n');
    expect(readFileSync(join(root, 'sdf', 'New-Shader.glsl'), 'utf8')).toBe('mine');
  });

  it('G5R S4: a folder with shaders of another kind has its own template', async () => {
    mkdirSync(join(root, 'post'));
    const h = { ...host, shaderTemplates: new Map([['post', '// post\n']]) };
    expect(await newShader(h, 'post')).toEqual({ ok: true, path: 'post/new-shader.glsl' });
    expect(readFileSync(join(root, 'post', 'new-shader.glsl'), 'utf8')).toBe('// post\n');
    expect(await newShader(h, 'sdf')).toMatchObject({ ok: true });
    expect(readFileSync(join(root, 'sdf', 'new-shader.glsl'), 'utf8')).toBe('// template\n');
  });

  it('refuses a parent that is missing, a file, outside or a link out', async () => {
    expect(await newFolder(host, 'gone')).toEqual({
      ok: false,
      reason: 'gone does not exist any more',
    });
    expect(await newShader(host, 'project.json')).toMatchObject({ ok: false });
    await expect(newFolder(host, '../outside')).rejects.toThrow(/invalid/);
    await expect(newFolder(host, '/etc')).rejects.toThrow(/invalid/);
    await expect(newFolder(host, 'a\\..\\..')).rejects.toThrow(/invalid/);
    await expect(newFolder(host, 3)).rejects.toThrow(/invalid/);
    symlinkSync(outside, join(root, 'link'));
    await expect(newFolder(host, 'link')).rejects.toThrow(/outside the project folder/);
    expect(existsSync(join(outside, 'new-folder'))).toBe(false);
  });

  it('refuses a folder deeper than the panel lists', async () => {
    mkdirSync(join(root, 'a/b/c/d/e/f'), { recursive: true });
    expect(await newFolder(host, 'a/b/c/d/e')).toEqual({ ok: true, path: 'a/b/c/d/e/new-folder' });
    expect(await newFolder(host, 'a/b/c/d/e/f')).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/too deep/),
    });
  });
});

describe('Rename', () => {
  it('renames a file and a folder in place', async () => {
    expect(await renameItem(host, 'sdf/sphere.glsl', 'ball.glsl')).toMatchObject({
      ok: true,
      path: 'sdf/ball.glsl',
    });
    expect(existsSync(join(root, 'sdf', 'ball.glsl'))).toBe(true);
    expect(await renameItem(host, 'sdf', 'maps')).toMatchObject({ ok: true, path: 'maps' });
    expect(existsSync(join(root, 'maps', 'ball.glsl'))).toBe(true);
  });

  it('a case-only rename is not an overwrite', async () => {
    expect(await renameItem(host, 'sdf/sphere.glsl', 'Sphere.glsl')).toMatchObject({
      ok: true,
      path: 'sdf/Sphere.glsl',
    });
  });

  it('never overwrites an existing item', async () => {
    writeFileSync(join(root, 'sdf', 'box.glsl'), 'box');
    expect(await renameItem(host, 'sdf/sphere.glsl', 'box.glsl')).toMatchObject({
      ok: false,
      reason: '"box.glsl" already exists in sdf',
    });
    expect(readFileSync(join(root, 'sdf', 'box.glsl'), 'utf8')).toBe('box');
    expect(await renameItem(host, 'sdf', 'scenes')).toMatchObject({ ok: false });
  });

  it('validates the new name: separators, reserved names, dots, empty', async () => {
    for (const bad of ['a/b', 'a\\b', '..', '.hidden', 'CON', 'nul.txt', '', ' x', 'a:b', 'end.'])
      expect(await renameItem(host, 'sdf/sphere.glsl', bad)).toMatchObject({ ok: false });
    expect(existsSync(join(root, 'sdf', 'sphere.glsl'))).toBe(true);
    expect(existsSync(join(outside, 'sphere.glsl'))).toBe(false);
  });

  it('refuses project.json (either way) and paths outside the project', async () => {
    expect(await renameItem(host, 'project.json', 'p.json')).toMatchObject({
      ok: false,
      reason: 'the project file cannot be renamed',
    });
    expect(await renameItem(host, 'sdf', 'project.json')).toMatchObject({ ok: false });
    await expect(renameItem(host, '../outside/secret.txt', 'x.txt')).rejects.toThrow(/invalid/);
    await expect(renameItem(host, '', 'x')).rejects.toThrow(/invalid/);
    symlinkSync(join(outside, 'secret.txt'), join(root, 'secret-link.txt'));
    await expect(renameItem(host, 'secret-link.txt', 'x.txt')).rejects.toThrow(/a link leads out/);
    symlinkSync(join(root, 'project.json'), join(root, 'inner-link.json'));
    expect(await renameItem(host, 'inner-link.json', 'x.json')).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/is a link/),
    });
    symlinkSync(outside, join(root, 'out'));
    await expect(renameItem(host, 'out/secret.txt', 'y.txt')).rejects.toThrow(
      /outside the project folder/,
    );
    expect(existsSync(join(outside, 'secret.txt'))).toBe(true);
  });

  it('PF01: project.json is refused under any case and as a Windows alias', async () => {
    for (const p of ['Project.json', 'PROJECT.JSON'])
      expect(await renameItem(host, p, 'p.json')).toMatchObject({
        ok: false,
        reason: 'the project file cannot be renamed',
      });
    for (const p of ['project.json.', 'project.json ', 'project.json:s'])
      await expect(renameItem(host, p, 'p.json')).rejects.toThrow(/invalid/);
    expect(existsSync(join(root, 'project.json'))).toBe(true);
    expect(existsSync(join(root, 'p.json'))).toBe(false);
  });

  it('PF01: a hard link to project.json is the project file too', async () => {
    linkSync(join(root, 'project.json'), join(root, 'other.json'));
    expect(await renameItem(host, 'other.json', 'p.json')).toMatchObject({
      ok: false,
      reason: 'the project file cannot be renamed',
    });
    expect(await trashItems(host, ['other.json'])).toMatchObject({ ok: false });
  });

  it('a missing source is a reason, not a throw', async () => {
    expect(await renameItem(host, 'sdf/gone.glsl', 'x.glsl')).toMatchObject({
      ok: false,
      reason: 'sdf/gone.glsl does not exist any more',
    });
  });
});

describe('Delete (to the trash)', () => {
  it('moves the items through the trash (never unlink), a folder with its contents', async () => {
    expect(await trashItems(host, ['sdf/sphere.glsl', 'sdf'])).toEqual({
      ok: true,
      paths: ['sdf'],
    });
    expect(host.trashed).toEqual([join(root, 'sdf')]);
    expect(existsSync(join(root, 'sdf'))).toBe(false);
  });

  it('refuses project.json, paths outside, links out and bad payloads', async () => {
    expect(await trashItems(host, ['project.json'])).toMatchObject({ ok: false });
    await expect(trashItems(host, ['../outside'])).rejects.toThrow(/invalid/);
    await expect(trashItems(host, [''])).rejects.toThrow(/invalid/);
    await expect(trashItems(host, [])).rejects.toThrow(/invalid/);
    await expect(trashItems(host, 'sdf')).rejects.toThrow(/invalid/);
    symlinkSync(outside, join(root, 'out'));
    await expect(trashItems(host, ['out/secret.txt'])).rejects.toThrow(/outside the project/);
    expect(host.trashed).toEqual([]);
  });

  it('PF01: project.json is refused under any case and as a Windows alias', async () => {
    expect(await trashItems(host, ['PROJECT.JSON'])).toEqual({
      ok: false,
      reason: 'the project file cannot be moved to the trash',
    });
    expect(await trashItems(host, ['sdf', 'Project.json'])).toMatchObject({ ok: false });
    await expect(trashItems(host, ['project.json.'])).rejects.toThrow(/invalid/);
    await expect(trashItems(host, ['project.json '])).rejects.toThrow(/invalid/);
    expect(host.trashed).toEqual([]);
  });

  it('reports a failed trash with what was already moved', async () => {
    host.trash = async (abs) => {
      if (abs.endsWith('scenes')) throw new Error('no trash here');
      host.trashed.push(abs);
    };
    const r = await trashItems(host, ['sdf', 'scenes']);
    expect(r).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/scenes.*moved to the trash: sdf/),
    });
  });
});

describe('the open scene (PB04: refused in main too, not only in the renderer)', () => {
  beforeEach(() => {
    writeFileSync(join(root, 'scenes', 'other.scene.json'), '{}');
    host.sceneGuard = (fn) => fn(['main']);
  });

  it('the open scene file and the folders holding it cannot be renamed', async () => {
    expect(await renameItem(host, 'scenes/main.scene.json', 'x.scene.json')).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/open in the editor/),
    });
    expect(await renameItem(host, 'scenes', 'stages')).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/holds the scene open in the editor/),
    });
    // another case of the same path (a case-insensitive disk) is the same file
    expect(await renameItem(host, 'Scenes/Main.scene.json', 'x.scene.json')).toMatchObject({
      ok: false,
    });
    expect(existsSync(join(root, 'scenes', 'main.scene.json'))).toBe(true);
    // another scene is renamed
    expect(await renameItem(host, 'scenes/other.scene.json', 'b.scene.json')).toMatchObject({
      ok: true,
      path: 'scenes/b.scene.json',
    });
  });

  it('the open scene file and the folders holding it cannot be moved to the trash', async () => {
    expect(await trashItems(host, ['scenes/main.scene.json'])).toEqual({
      ok: false,
      reason: expect.stringMatching(/open in the editor/),
    });
    expect(await trashItems(host, ['sdf', 'scenes'])).toMatchObject({ ok: false });
    expect(host.trashed).toEqual([]);
    expect(await trashItems(host, ['scenes/other.scene.json'])).toEqual({
      ok: true,
      paths: ['scenes/other.scene.json'],
    });
  });

  it('PF01: every scene the guard names is protected (served and confirmed)', async () => {
    host.sceneGuard = (fn) => fn(['main', 'other']);
    expect(await renameItem(host, 'scenes/other.scene.json', 'b.scene.json')).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/open in the editor/),
    });
    expect(await trashItems(host, ['scenes/other.scene.json'])).toMatchObject({ ok: false });
  });

  it('no open scene known: nothing is protected by it', async () => {
    host.sceneGuard = (fn) => fn([]);
    expect(await renameItem(host, 'scenes/main.scene.json', 'x.scene.json')).toMatchObject({
      ok: true,
    });
  });
});

describe('Reveal / Copy Path', () => {
  it('reveals a project item, the root, a recording', async () => {
    mkdirSync(host.recordingsDir);
    writeFileSync(join(host.recordingsDir, 'take.rrclip'), '');
    await revealItem(host, { scope: 'project', path: 'sdf/sphere.glsl' });
    await revealItem(host, { scope: 'project', path: '' });
    await revealItem(host, { scope: 'recordings', file: 'take.rrclip' });
    expect(host.revealed).toEqual([
      join(root, 'sdf', 'sphere.glsl'),
      root,
      join(host.recordingsDir, 'take.rrclip'),
    ]);
    expect(await revealItem(host, { scope: 'project', path: 'gone' })).toMatchObject({ ok: false });
    await expect(revealItem(host, { scope: 'project', path: '../outside' })).rejects.toThrow();
  });

  it('PF01: a recording that is a link (or leads out of the recordings folder) is refused', async () => {
    mkdirSync(host.recordingsDir);
    symlinkSync(join(outside, 'secret.txt'), join(host.recordingsDir, 'link.rrclip'));
    const target = { scope: 'recordings' as const, file: 'link.rrclip' };
    expect(await revealItem(host, target)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/link/),
    });
    expect(await copyItemPath(host, target, true)).toMatchObject({ ok: false });
    expect(await copyItemPath(host, target, false)).toMatchObject({ ok: false });
    expect(host.revealed).toEqual([]);
    expect(host.copied).toEqual([]);
    // an ordinary recording still works
    writeFileSync(join(host.recordingsDir, 'take.rrclip'), '');
    expect(await revealItem(host, { scope: 'recordings', file: 'take.rrclip' })).toMatchObject({
      ok: true,
    });
  });

  it('copies the project-relative or the absolute path', async () => {
    await copyItemPath(host, { scope: 'project', path: 'sdf/sphere.glsl' }, false);
    await copyItemPath(host, { scope: 'project', path: 'sdf/sphere.glsl' }, true);
    await copyItemPath(host, { scope: 'recordings', file: 'take.rrclip' }, false);
    await copyItemPath(host, { scope: 'recordings', file: 'take.rrclip' }, true);
    expect(host.copied).toEqual([
      'sdf/sphere.glsl',
      join(root, 'sdf', 'sphere.glsl'),
      'take.rrclip',
      join(host.recordingsDir, 'take.rrclip'),
    ]);
    expect(await copyItemPath(host, { scope: 'project', path: '' }, false)).toMatchObject({
      ok: false,
    });
  });
});
