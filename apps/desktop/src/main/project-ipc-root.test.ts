import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { defaultScene } from '@render-riff/scene';
import { CHANNELS } from '../shared/channels';
import { registerSenderRole } from './ipc-guard';
import { createWriteGate } from './write-gate';

/**
 * PJ01: every project-file IPC is rooted at the one `projectRoot()`, and no payload makes any of
 * them read or write outside it. Registers the real handlers against a fake `ipcMain`, the project
 * at `<tmp>/project` (via the RENDER_RIFF_SKETCH_ROOT override) and userData at `<tmp>/user`; after
 * every hostile call nothing exists in `<tmp>` but those two folders, and the project holds only
 * what the legitimate calls wrote.
 */
const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
const base = mkdtempSync(join(tmpdir(), 'rr-pj01-ipc-'));
const userData = join(base, 'user');
const project = join(base, 'project');

vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn),
  },
  app: {
    isPackaged: false,
    getPath: () => userData,
    getAppPath: () => join(base, 'app'),
    on: () => {},
  },
}));

const PAGE = 'http://localhost:5173/?role=editor';
const editor = {};
const call = async (ch: string, ...args: unknown[]) =>
  handlers.get(ch)!({ sender: editor, senderFrame: { url: PAGE } }, ...args);

/** Every file under `dir`, relative, forward slashes. */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) out.push(relative(dir, join(e.parentPath, e.name)).split('\\').join('/'));
  }
  return out.sort();
}

beforeAll(async () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  process.env['RENDER_RIFF_SKETCH_ROOT'] = project;
  registerSenderRole(editor, 'editor');
  const { projectRoot, openProjectAtStart } = await import('./project');
  const { registerSketchIpc } = await import('./sketch-files-ipc');
  const { registerSceneIpc } = await import('./scene-ipc');
  const { registerUiLayoutIpc } = await import('./ui-layout-ipc');
  expect(projectRoot()).toBe(project);
  await openProjectAtStart();
  registerSketchIpc(createWriteGate());
  registerSceneIpc(projectRoot, createWriteGate());
  registerUiLayoutIpc(projectRoot);
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('project-file IPC stays inside projectRoot() (PJ01)', () => {
  it('the legitimate calls write under the project folder', async () => {
    expect(await call(CHANNELS.sketchLoad, 'default')).toMatch(/vec3 acceleration/);
    await call(CHANNELS.sketchSave, 'sdf', 'float map(vec3 p) { return 1.0; }', 'ring.glsl');
    await call(CHANNELS.sceneSave, 'main', defaultScene());
    expect(walk(project)).toEqual([
      'default/acceleration.glsl',
      'project.json',
      'scenes/main.scene.json',
      'sdf/ring.glsl',
    ]);
    expect(JSON.parse(readFileSync(join(project, 'project.json'), 'utf8')).project.name).toBe(
      'project',
    );
  });

  it('hostile names are refused and write nothing anywhere', async () => {
    const before = walk(project);
    const names = ['..', '../user', '../../x', '/abs', 'a/b', 'a\\b', '.', '', 'C:\\x', '%2e%2e'];
    const files = ['../x.glsl', '/x.glsl', 'a/b.glsl', 'x.sh', '..', 'x.glsl/..', 'x.cube\0'];
    for (const n of names) {
      await expect(call(CHANNELS.sketchSave, n, 'x'), n).rejects.toThrow();
      await expect(call(CHANNELS.sketchLoad, n, undefined, 'x'), n).rejects.toThrow();
      await expect(call(CHANNELS.sceneSave, n, defaultScene()), n).rejects.toThrow();
      await expect(call(CHANNELS.sceneLoad, n), n).rejects.toThrow();
    }
    for (const f of files) {
      await expect(call(CHANNELS.sketchSave, 'default', 'x', f), f).rejects.toThrow();
      await expect(call(CHANNELS.sketchLoad, 'default', f, 'x'), f).rejects.toThrow();
      const image = f.replace(/glsl|cube|sh/, 'png');
      await expect(call(CHANNELS.texturesRead, image), image).rejects.toThrow();
    }
    expect(walk(project)).toEqual(before);
    expect(readdirSync(base).filter((n) => n !== 'user')).toEqual(['project']);
  });
});

describe('one projectRoot(): no other main module resolves a project folder', () => {
  it('only project.ts / project-root.ts know the override variable or the sketches/ fallback', () => {
    const dir = import.meta.dirname;
    const offenders: string[] = [];
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.ts') || f.endsWith('.test.ts')) continue;
      if (f === 'project.ts' || f === 'project-root.ts') continue;
      const text = readFileSync(join(dir, f), 'utf8');
      if (/RENDER_RIFF_SKETCH_ROOT|['"]sketches['"]|resolveProjectRoot/.test(text))
        offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });
});
