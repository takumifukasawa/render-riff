import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_POST_GLSL,
  DEFAULT_SDF_MAP_GLSL,
  DEFAULT_SURFACE_GLSL,
} from '@render-riff/features';
import { CHANNELS } from '../shared/channels';
import { registerSenderRole } from './ipc-guard';

/**
 * PB02 file-operation IPC: editor-only (the output window is refused at the channel), validated
 * payloads, rooted at projectRoot(); the OS side goes through electron's shell / clipboard (mocked).
 */
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
const userData = mkdtempSync(join(tmpdir(), 'rr-pb02-ipc-'));
const root = join(userData, 'sketches');
const shell = { trashItem: vi.fn(async () => {}), showItemInFolder: vi.fn() };
const clipboard = { writeText: vi.fn() };

vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
  },
  app: {
    isPackaged: false,
    getPath: () => userData,
    getAppPath: () => userData,
    on: () => {},
  },
  shell,
  clipboard,
}));

const PAGE = 'http://localhost:5173/?role=editor';
const editor = {};
const output = {};
const call = (ch: string, sender: object, ...args: unknown[]) =>
  handlers.get(ch)!({ sender, senderFrame: { url: PAGE } }, ...args);

const FILE_CHANNELS = [
  CHANNELS.projectFilesNewFolder,
  CHANNELS.projectFilesNewShader,
  CHANNELS.projectFilesRename,
  CHANNELS.projectFilesTrash,
  CHANNELS.projectFilesReveal,
  CHANNELS.projectFilesCopyPath,
  CHANNELS.projectFilesReferences,
];

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  process.env['RENDER_RIFF_SKETCH_ROOT'] = root;
  delete process.env['RENDER_RIFF_E2E'];
  mkdirSync(join(root, 'sdf'), { recursive: true });
  writeFileSync(join(root, 'sdf', 'sphere.glsl'), 'x');
  mkdirSync(join(root, 'scenes'), { recursive: true });
  writeFileSync(join(root, 'scenes', 'main.scene.json'), '{}');
  registerSenderRole(editor, 'editor');
  registerSenderRole(output, 'output');
  const { registerProjectFilesIpc } = await import('./project-files-ipc');
  const { registerSceneIpc } = await import('./scene-ipc');
  // PB04 / PF01: the open scene comes from the real scene IPC, as in main/index.ts
  const sceneIpc = registerSceneIpc(() => root);
  registerProjectFilesIpc(
    () => join(userData, 'recordings'),
    (fn) => sceneIpc.sceneGuard(fn),
    () => {},
  );
});
afterAll(() => rmSync(userData, { recursive: true, force: true }));

describe('project file channels (PB02)', () => {
  for (const ch of FILE_CHANNELS)
    it(`${ch} rejects the output window`, () => {
      expect(() => call(ch, output, 'sdf')).toThrow(/not available to this window/);
    });

  it('rejects an untrusted page', () => {
    expect(() =>
      handlers.get(CHANNELS.projectFilesTrash)!(
        { sender: editor, senderFrame: { url: 'https://evil.example/' } },
        ['sdf'],
      ),
    ).toThrow(/untrusted sender/);
  });

  it('creates in the project root, the shader from the SDF map template', async () => {
    expect(await call(CHANNELS.projectFilesNewShader, editor, 'sdf')).toEqual({
      ok: true,
      path: 'sdf/new-shader.glsl',
    });
    expect(existsSync(join(root, 'sdf', 'new-shader.glsl'))).toBe(true);
    expect(readFileSync(join(root, 'sdf', 'new-shader.glsl'), 'utf8')).toBe(DEFAULT_SDF_MAP_GLSL);
    // G5R S4: in post/ a post shader (post.test.ts compiles it)
    mkdirSync(join(root, 'post'), { recursive: true });
    await call(CHANNELS.projectFilesNewShader, editor, 'post');
    expect(readFileSync(join(root, 'post', 'new-shader.glsl'), 'utf8')).toBe(DEFAULT_POST_GLSL);
    // M2F: in materials/ a material shader (host/material-template.test.ts compiles it)
    mkdirSync(join(root, 'materials'), { recursive: true });
    await call(CHANNELS.projectFilesNewShader, editor, 'materials');
    expect(readFileSync(join(root, 'materials', 'new-shader.glsl'), 'utf8')).toBe(
      DEFAULT_SURFACE_GLSL,
    );
    expect(await call(CHANNELS.projectFilesNewFolder, editor, '')).toEqual({
      ok: true,
      path: 'new-folder',
    });
  });

  it('rename / trash / reveal / copy go through the guards and electron', async () => {
    expect(await call(CHANNELS.projectFilesRename, editor, 'new-folder', 'shots')).toMatchObject({
      ok: true,
      path: 'shots',
    });
    await expect(call(CHANNELS.projectFilesRename, editor, '../x', 'y')).rejects.toThrow(/invalid/);
    expect(await call(CHANNELS.projectFilesTrash, editor, ['shots'])).toEqual({
      ok: true,
      paths: ['shots'],
    });
    expect(shell.trashItem).toHaveBeenCalledWith(join(root, 'shots'));
    await call(CHANNELS.projectFilesReveal, editor, { scope: 'project', path: 'sdf/sphere.glsl' });
    expect(shell.showItemInFolder).toHaveBeenCalledWith(join(root, 'sdf', 'sphere.glsl'));
    await call(CHANNELS.projectFilesCopyPath, editor, { scope: 'project', path: 'sdf' }, true);
    expect(clipboard.writeText).toHaveBeenCalledWith(join(root, 'sdf'));
    await expect(
      call(CHANNELS.projectFilesReveal, editor, { scope: 'project', path: '/etc' }),
    ).rejects.toThrow(/invalid/);
    await expect(
      call(CHANNELS.projectFilesCopyPath, editor, { scope: 'project', path: 'sdf' }, 'yes'),
    ).rejects.toThrow(/invalid/);
  });

  it('PB04: the open scene (and the folder holding it) is refused in main', async () => {
    expect(
      await call(CHANNELS.projectFilesRename, editor, 'scenes/main.scene.json', 'x.scene.json'),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/open in the editor/) });
    expect(await call(CHANNELS.projectFilesTrash, editor, ['scenes'])).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/open in the editor/),
    });
    expect(existsSync(join(root, 'scenes', 'main.scene.json'))).toBe(true);
  });

  it('PF01: references come from every saved scene of the project', async () => {
    expect(await call(CHANNELS.projectFilesReferences, editor)).toMatchObject({ refs: [] });
  });

  it('PF01: the scene main served stays refused whatever scene:remember claims (authz F5)', async () => {
    writeFileSync(join(root, 'scenes', 'other.scene.json'), '{}');
    await call(CHANNELS.sceneLoad, editor, 'main');
    await call(CHANNELS.sceneRemember, editor, 'other');
    expect(
      await call(CHANNELS.projectFilesTrash, editor, ['scenes/main.scene.json']),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/open in the editor/) });
    expect(existsSync(join(root, 'scenes', 'main.scene.json'))).toBe(true);
  });

  it('PF01: a Rename asked while a scene load is in flight waits and refuses that scene (C7)', async () => {
    writeFileSync(join(root, 'scenes', 'b.scene.json'), '{}');
    const load = call(CHANNELS.sceneLoad, editor, 'b') as Promise<unknown>;
    const rename = call(CHANNELS.projectFilesRename, editor, 'scenes/b.scene.json', 'c.scene.json');
    await load;
    expect(await rename).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/open in the editor/),
    });
    expect(existsSync(join(root, 'scenes', 'b.scene.json'))).toBe(true);
  });
});
