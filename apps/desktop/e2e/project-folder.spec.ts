// PJ01 (decision 0016): the app opens a project folder. A folder without project.json (here a
// temp copy of the tracked sample project with its project.json removed, pointed at with the
// RENDER_RIFF_SKETCH_ROOT override) gets one written on open, named after the folder, and works as
// before: the scene is created and autosaved under it, the shader files load from it. The seeded
// default root (fixtures) carries the sample project's project.json ("Sample") untouched.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity, SceneOp } from '@render-riff/scene';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);
const cube: Entity = testEntity({
  id: 'pj01',
  name: 'pj01',
  parent: null,
  transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'mesh',
  sub: 'cube',
  data: { color: [1, 0.5, 0] },
  components: [],
});
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

test('a project folder without project.json gets one on open and scenes save there', async () => {
  test.setTimeout(180_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-pj01-'));
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-pj01-project-')));
  rmSync(join(root, 'project.json'));
  try {
    const app = await launchApp({ userData, sketchRoot: root });
    try {
      const { editor } = app.hook;
      await expect.poll(() => existsSync(join(root, 'project.json'))).toBe(true);
      // F4R: and the mark that no old `scene.surface` is left to convert
      await expect
        .poll(() => readJson(join(root, 'project.json')))
        .toEqual({
          kind: 'render-riff.project',
          version: 1,
          project: { name: basename(root), settings: { surfaceMigrated: true } },
        });
      await expect.poll(async () => (await state(editor))?.origin).toBe('created');
      const scene = join(root, 'scenes', 'main.scene.json');
      expect(existsSync(scene)).toBe(true);
      await apply(editor, [{ op: 'add', entities: [cube] }]);
      await expect
        .poll(() =>
          (readJson(scene) as { scene: { entities: { id: string }[] } }).scene.entities.some(
            (e) => e.id === 'pj01',
          ),
        )
        .toBe(true);
      // the shader folders are read from the project (the tracked default sketch, unchanged)
      expect(existsSync(join(root, 'default', 'acceleration.glsl'))).toBe(true);
      // the recent list is not touched by the override
      expect(existsSync(join(userData, 'projects.json'))).toBe(false);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test('the seeded sample project keeps its project.json ("Sample")', async ({ hook }) => {
  const file = join(hook.sketchRoot, 'project.json');
  expect(readJson(file)).toEqual({
    kind: 'render-riff.project',
    version: 1,
    project: { name: 'Sample', settings: { surfaceMigrated: true } },
  });
});
