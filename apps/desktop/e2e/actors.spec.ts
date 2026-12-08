// A401 (decision 0015 "Actor types" / "Unknown types"): a version-1 scene file on disk migrates
// on load (rows show the actor type icons and labels, the file is rewritten as the current envelope version (3) with the
// old one kept as `.v1`, and a restart loads the rewritten file as it is); a scene with an actor type /
// component this build does not know shows them greyed as Missing, renders nothing for them, and
// an edit elsewhere saves the unknown data back unchanged.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { defaultScene } from '../../../packages/scene/src/defaults';
import { legacyDefaultScene } from '../../../packages/scene/src/fixtures-v1';
import { DEFAULT_SCENE_V1 } from '../../../packages/scene/src/fixtures-v1';
import { expect, launchApp, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, toLayout } from './ui';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import {
  roleDataOf,
  rolePathOf,
  roleSpec,
  roleSpecOf,
  rot,
  testEntity,
} from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const row = (p: Page, id: string) => p.getByTestId(`hierarchy-row-${id}`);
const icon = (p: Page, id: string) => p.getByTestId(`hierarchy-icon-${id}`);

const sketchWithScene = (prefix: string): { root: string; path: string } => {
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), prefix)));
  mkdirSync(join(root, 'scenes'), { recursive: true });
  return { root, path: join(root, 'scenes', 'main.scene.json') };
};

test('a version-1 scene file migrates: icons / labels, rewritten as the current envelope (3; old kept as .v1), restart loads it', async () => {
  test.setTimeout(240_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-a401-v1-'));
  const v1Cube = {
    id: 'old-cube',
    name: 'Old Cube',
    parent: null,
    transform: { t: [0, 0.5, 0], r: rot(), s: [1, 1, 1] },
    components: { mesh: { primitive: 'cube', color: [1, 0, 0] } },
  };
  const v1 = {
    kind: 'render-riff.scene',
    version: 1,
    scene: { ...DEFAULT_SCENE_V1, entities: [...DEFAULT_SCENE_V1.entities, v1Cube] },
  };
  const v1Text = `${JSON.stringify(v1, null, 2)}\n`;
  const { root: sketchRoot, path: file } = sketchWithScene('rr-e2e-a401-v1-sk-');
  await writeFile(file, v1Text);
  let migrated: unknown;
  try {
    const app = await launchApp({ userData, sketchRoot });
    try {
      const { editor, page: output } = app.hook;
      await expect.poll(async () => (await state(editor))?.origin).toBe('file');
      const s = (await state(editor))!;
      // S401: an old file keeps its iPhone: it migrates to the pre-S401 default
      expect(s.scene.entities.slice(0, 4)).toEqual(legacyDefaultScene().entities.slice(0, 4));
      // C401: the v2 -> v3 step appends the default cameras after the file's entities
      expect(s.scene.entities.slice(5)).toEqual(legacyDefaultScene().entities.slice(4));
      expect(s.scene.entities[4]).toMatchObject({ id: 'old-cube' });
      expect(roleSpecOf(s.scene.entities[4])).toEqual(
        roleSpec('mesh', 'cube', { color: [1, 0, 0] }),
      );
      // the output renders the migrated cube (stage-3 mesh instances)
      await expect
        .poll(async () => (await state(output))?.scene.entities.length)
        .toBe(s.scene.entities.length);
      // rows: the actor type's icon and label
      await toLayout(editor, 'production');
      await activateTab(editor, 'Hierarchy');
      for (const [id, ic, label] of [
        ['particles', 'particles', 'Particles'],
        ['grid', 'grid', 'Grid'],
        ['capture-source', 'iphone', 'iPhone Source'],
        ['sun', 'light-directional', 'Directional Light'],
        ['old-cube', 'cube', 'Cube Mesh'],
      ] as const) {
        await expect(icon(editor, id)).toHaveAttribute('data-icon', ic);
        await expect(row(editor, id)).toHaveAttribute('data-tip', new RegExp(`\\(${label}\\)$`));
      }
      // the inspector header shows the type
      await row(editor, 'sun').click();
      await expect(editor.getByTestId('inspector-actor-type')).toHaveText('Light');
      await expect(editor.getByTestId('inspector-actor-icon')).toHaveAttribute(
        'data-icon',
        'light-directional',
      );
      // the file is saved back as envelope version 3 at once (AI06); the v1 file is kept beside it
      await expect
        .poll(async () => (JSON.parse(await readFile(file, 'utf8')) as { version: number }).version)
        .toBe(3);
      migrated = (JSON.parse(await readFile(file, 'utf8')) as { scene: unknown }).scene;
      expect(migrated).toEqual(s.scene);
      expect(await readFile(`${file}.v1`, 'utf8')).toBe(v1Text);
    } finally {
      await app.close();
    }
    // restart: the envelope-3 file loads as it is (no migration)
    const again = await launchApp({ userData, sketchRoot });
    try {
      await expect.poll(async () => (await state(again.hook.editor))?.origin).toBe('file');
      expect((await state(again.hook.editor))!.scene).toEqual(migrated);
    } finally {
      await again.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});

test('an unknown actor type / component shows Missing, renders nothing and survives a save', async () => {
  test.setTimeout(240_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-a401-missing-'));
  const holo: Entity = testEntity({
    id: 'holo',
    name: 'Hologram',
    parent: null,
    transform: { t: [0, 1, 0], r: rot(), s: [1, 1, 1] },
    role: 'hologram',
    sub: 'v3',
    data: { beams: [1, 2, 3], mode: { glow: null } },
    components: [{ id: 'c-wobble', type: 'wobble', data: { amount: 0.5 } }],
  });
  const cube: Entity = testEntity({
    id: 'cube',
    name: 'Cube',
    parent: null,
    transform: { t: [0, 0.5, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [0, 1, 0] },
    components: [{ id: 'c-sparkle', type: 'sparkle', data: { rate: 3 } }],
  });
  const scene = { version: 7, entities: [...defaultScene().entities, holo, cube] };
  const { root: sketchRoot, path: file } = sketchWithScene('rr-e2e-a401-missing-sk-');
  await writeFile(
    file,
    `${JSON.stringify({ kind: 'render-riff.scene', version: 2, scene }, null, 2)}\n`,
  );
  try {
    const app = await launchApp({ userData, sketchRoot });
    try {
      const { editor, page: output } = app.hook;
      await expect.poll(async () => (await state(editor))?.origin).toBe('file');
      // the stage-3 view draws the scene's meshes
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
      await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
        timeout: 30_000,
      });
      await toLayout(editor, 'production');
      await activateTab(editor, 'Hierarchy');
      await expect(row(editor, 'holo')).toHaveAttribute('data-missing', 'true');
      await expect(icon(editor, 'holo')).toHaveAttribute('data-icon', 'missing');
      await expect(editor.getByTestId('hierarchy-missing-holo')).toHaveText(
        'Missing: hologram (type not loaded)',
      );
      // inspector: Missing header; V604: a Missing role locks nothing but its own data (the
      // Missing component is listed like any other: titled Missing, a read-only summary)
      await row(editor, 'holo').click();
      await expect(editor.getByTestId('inspector-actor-type')).toHaveText(
        'Missing: hologram (type not loaded)',
      );
      await expect(editor.getByTestId('inspector-section-entity-c-hologram')).toContainText(
        'Missing: hologram (type not loaded)',
      );
      await expect(editor.getByTestId('inspector-transform-position-x')).not.toBeDisabled();
      await expect(editor.getByTestId('inspector-section-entity-c-wobble')).toContainText(
        'Missing: wobble (type not loaded)',
      );
      // the cube with an unknown component: still drawn (one mesh instance), the Missing one is not
      await expect
        .poll(async () => (await output.evaluate(() => window.__renderRiffStage3!.meshes())).count)
        .toBe(1);
      // rename the Missing entity (allowed), edit the cube: the file keeps the unknown data
      await editor.getByTestId('inspector-entity-name').fill('Hologram 2');
      await editor.getByTestId('inspector-entity-name').press('Enter');
      await editor.evaluate(
        (path) =>
          window.__renderRiffTest!.scene!.apply!([
            { op: 'set', id: 'cube', path, value: [0, 0, 1] },
          ]),
        rolePathOf('mesh', 'color'),
      );
      await editor.evaluate(() => window.__renderRiffTest!.scene!.flush!());
      const saved = JSON.parse(await readFile(file, 'utf8')) as { scene: { entities: Entity[] } };
      const by = new Map(saved.scene.entities.map((e) => [e.id, e]));
      expect(by.get('holo')).toEqual({ ...holo, name: 'Hologram 2' });
      expect(by.get('cube')!.components.slice(1)).toEqual(cube.components.slice(1));
      expect(roleDataOf(by.get('cube')!)['color']).toEqual([0, 0, 1]);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
