// R415: a scene edit the op applier refuses is visible, not only a devtools warning. With the
// scene's 16 distinct SDF map files in use (R411 cap), Hierarchy Add > SDF Object and a 17th file
// typed in the inspector's Map file field are refused: one Console line each (source `scene`, the
// reason in plain words), the field reverts and the entity's SDF Object section shows a note until
// its next edit that goes through. Own app (its scene is left with 17 SDF objects).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity, SceneOp } from '@render-riff/scene';
import { MAX_SDF_MAP_FILES } from '../../../packages/scene/src/types';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, toLayout } from './ui';
import { roleDataOf, rot, testEntity } from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);

const sdfEntity = (id: string, map: string, x: number): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [x, 0, -4], r: rot(), s: [0.2, 0.2, 0.2] },
    role: 'sdf',
    data: { map, size: [0.5, 0.5, 0.5], color: [0.9, 0.5, 0.2] },
    components: [],
  });

const CAP_REASON =
  `the scene already uses ${MAX_SDF_MAP_FILES} different SDF map files, the most it can have; ` +
  'reuse one of those files or remove an SDF object that uses another one';

test('R415: refused SDF edits (map file cap) show a Console line and an inspector note', async () => {
  test.setTimeout(240_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-r415-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-r415-sketches-')));
  try {
    const app = await launchApp({ userData, sketchRoot });
    try {
      const { editor } = app.hook;
      await expect.poll(async () => (await state(editor))?.origin).toBe('created');
      await toLayout(editor, 'production');
      // 16 SDF objects, each its own file (the default sphere is not one of them)
      await apply(editor, [
        {
          op: 'add',
          entities: Array.from({ length: MAX_SDF_MAP_FILES }, (_, i) =>
            sdfEntity(`r415-${i}`, `r415-m${i}.glsl`, i * 0.3 - 2),
          ),
        },
      ]);
      const count = async () => (await state(editor))!.scene.entities.length;
      const before = await count();

      // 1) Add > SDF Object (the sphere would be a 17th file): refused, one Console line
      await activateTab(editor, 'Hierarchy');
      await editor.getByTestId('hierarchy-add').click();
      await editor.getByTestId('hierarchy-add-sdf').click();
      await activateTab(editor, 'Console');
      const lines = editor.getByTestId('console-line').filter({ hasText: 'was not applied' });
      await expect(lines).toHaveCount(1);
      await expect(lines.first()).toHaveAttribute('data-source', 'scene');
      await expect(lines.first()).toHaveAttribute('data-level', 'warn');
      await expect(lines.first()).toContainText(`Add SDF Object was not applied: ${CAP_REASON}`);
      expect(await count()).toBe(before);

      // 2) one more object sharing a file is fine; a new file typed for it is refused
      await apply(editor, [{ op: 'add', entities: [sdfEntity('r415-x', 'r415-m0.glsl', 2)] }]);
      await activateTab(editor, 'Hierarchy');
      await editor.getByTestId('hierarchy-row-r415-x').click();
      await expect(editor.getByTestId('inspector-section-entity-a-sdf')).toBeVisible();
      const mapField = editor.getByTestId('inspector-sdf-map');
      await expect(mapField).toHaveValue('r415-m0.glsl');
      const note = editor.getByTestId('inspector-sdf-refused');
      await expect(note).toHaveCount(0);
      await mapField.fill('r415-new.glsl');
      await mapField.press('Enter');
      await expect(mapField).toHaveValue('r415-m0.glsl');
      await expect(note).toBeVisible();
      await expect(note).toHaveText(`Set SDF map was not applied: ${CAP_REASON}.`);
      const x = async () => (await state(editor))!.scene.entities.find((e) => e.id === 'r415-x');
      expect(roleDataOf((await x())!)['map']).toBe('r415-m0.glsl');
      await activateTab(editor, 'Console');
      await expect(lines).toHaveCount(2);
      await expect(lines.last()).toContainText(`Set SDF map was not applied: ${CAP_REASON}`);

      // 3) a file already in use goes through and clears the note
      await mapField.fill('r415-m1.glsl');
      await mapField.press('Enter');
      await expect.poll(async () => roleDataOf((await x())!)['map']).toBe('r415-m1.glsl');
      await expect(note).toHaveCount(0);
      await expect(lines).toHaveCount(2);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
