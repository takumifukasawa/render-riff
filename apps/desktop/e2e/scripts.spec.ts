// SA03 (decision 0022 B / E): component scripts run in the output window, in Play only.
//  - Edit runs nothing: a built-in test component (`testProbe`, test builds only) on an entity
//    has no hook calls while the editor is in Edit.
//  - Play: onEnable / start once, fixedUpdate / update / lateUpdate every frame with the host
//    clocks (fixedDt = the 1/120 s step, timeline.time = time).
//  - An instance that throws is turned off alone; the editor's Console shows an error line
//    naming the component type.
//  - Stop: onDisable / onDestroy once, then nothing runs.
// SA04 (decision 0022 C): script writes go to the output-local override patch.
//  - A built-in test component (`testMover`) moves a mesh in Play: the output renders the
//    effective pose (the mesh pass's packed instances) while the authored scene is unchanged; the
//    inspector shows "Driven by script"; a Play-time edit of the authored pose loses to the
//    script; Stop restores the authored pose.
import type { Page } from '@playwright/test';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import type { Entity } from '@render-riff/scene';
import type {} from '../src/renderer/src/play/play-boot';
import { expect, test, type Hook } from './fixtures';
import { activateTab, toLayout } from './ui';

test.describe.configure({ mode: 'serial' });
test.use({ app: 'scripts' });

const apply = (editor: Page, ops: unknown[]) =>
  editor.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o as never), ops);
const probe = (h: Hook) => h.page.evaluate(() => window.__renderRiffTest!.scripts!.probe());
const status = (h: Hook) => h.page.evaluate(() => window.__renderRiffTest!.scripts!.status());
const outputPlaying = (h: Hook) => h.page.evaluate(() => window.__renderRiffTest!.play!.playing());

const holder: Entity = {
  id: 'sa03-probe',
  name: 'Probe Holder',
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type: 'empty', data: {} },
  components: [
    { id: 'ok', type: 'testProbe', data: {} },
    { id: 'bad', type: 'testProbe', data: { throwIn: 'update' } },
  ],
};

test('a built-in test component runs in Play only; a throwing instance is off alone; Stop ends it', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor } = hook;
  await expect
    .poll(() => editor.evaluate(() => window.__renderRiffTest!.scene?.state()?.origin ?? null), {
      timeout: 30_000,
    })
    .toBeTruthy();
  await toLayout(editor, 'production'); // the Console is shown
  await apply(editor, [{ op: 'add', entities: [holder] }]);
  await expect
    .poll(
      () =>
        hook.page.evaluate(
          () =>
            window
              .__renderRiffTest!.scene!.state()
              ?.scene.entities.some((e) => e.id === 'sa03-probe') ?? false,
        ),
      { timeout: 10_000 },
    )
    .toBe(true);

  // Edit: nothing runs
  await hook.waitFrames(30);
  expect(await probe(hook)).toEqual({});
  expect((await status(hook)).instances).toEqual([]);

  // Play
  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  await expect
    .poll(async () => (await probe(hook))['sa03-probe/ok']?.update ?? 0, { timeout: 15_000 })
    .toBeGreaterThan(10);
  const ok = (await probe(hook))['sa03-probe/ok']!;
  expect(ok).toMatchObject({ onEnable: 1, start: 1, onDisable: 0, onDestroy: 0 });
  expect(ok.fixedUpdate).toBeGreaterThan(0);
  expect(ok.lateUpdate).toBeGreaterThan(0);
  expect(ok.fixedDt).toBeCloseTo(1 / 120, 9);
  expect(ok.timelineTime).toBe(ok.time);
  expect(ok.random).not.toBeNull();
  // the throwing one ran update once, then was turned off; the other keeps running
  const bad = (await probe(hook))['sa03-probe/bad']!;
  expect(bad).toMatchObject({ onEnable: 1, start: 1, update: 1, lateUpdate: 0 });
  expect((await status(hook)).instances).toEqual([
    { entity: 'sa03-probe', component: 'ok', type: 'testProbe', state: 'enabled' },
    { entity: 'sa03-probe', component: 'bad', type: 'testProbe', state: 'failed' },
  ]);
  const line = editor
    .getByTestId('console-line')
    .filter({ hasText: 'testProbe on Probe Holder: update threw' })
    .last();
  await expect(line).toBeVisible({ timeout: 10_000 });
  await expect(line).toHaveAttribute('data-level', 'error');
  await expect(line).toHaveAttribute('data-source', 'script');

  // Stop: onDisable / onDestroy once (not for the failed one), then nothing runs
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await expect.poll(async () => (await probe(hook))['sa03-probe/ok']?.onDestroy ?? 0).toBe(1);
  const stopped = await probe(hook);
  expect(stopped['sa03-probe/ok']).toMatchObject({ onDisable: 1, onDestroy: 1 });
  expect(stopped['sa03-probe/bad']).toMatchObject({ onDisable: 0, onDestroy: 0 });
  await hook.waitFrames(30);
  expect((await probe(hook))['sa03-probe/ok']!.update).toBe(stopped['sa03-probe/ok']!.update);
  expect((await status(hook)).instances).toEqual([]);
});

const cube: Entity = {
  id: 'sa04-cube',
  name: 'Mover Cube',
  parent: null,
  transform: { t: [0, 0.5, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type: 'mesh', sub: 'cube', data: { color: [0.8, 0.3, 0.2] } },
  components: [{ id: 'mv', type: 'testMover', data: { offset: [0, 1, 0], amplitude: 0 } }],
};

/** The centre of the mesh instances' world box as the output's mesh pass packed it. */
const meshCentre = (h: Hook) =>
  h.page.evaluate(() => {
    const b = window.__renderRiffStage3!.meshBounds();
    return b ? b.min.map((v, k) => +((v + b.max[k]!) / 2).toFixed(4) + 0) : null;
  });

test('a script moves a mesh in Play through the override patch; Stop restores the authored pose', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor } = hook;
  await expect
    .poll(() => editor.evaluate(() => window.__renderRiffTest!.scene?.state()?.origin ?? null), {
      timeout: 30_000,
    })
    .toBeTruthy();
  if (!(await hook.page.evaluate(() => window.__renderRiffStage3 !== undefined)))
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await hook.page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  await apply(editor, [{ op: 'add', entities: [cube] }]);
  await expect.poll(() => meshCentre(hook), { timeout: 10_000 }).toEqual([0, 0.5, 0]);
  await toLayout(editor, 'production');
  await activateTab(editor, 'Hierarchy');
  await editor.getByTestId('hierarchy-row-sa04-cube').click();
  await expect(editor.getByTestId('inspector-section-entity-transform')).toBeVisible();
  await expect(editor.getByTestId('inspector-script-driven')).toHaveCount(0);

  // Play: the mover writes start pose + offset; the mirror's authored pose is unchanged
  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  await expect.poll(() => meshCentre(hook), { timeout: 15_000 }).toEqual([0, 1.5, 0]);
  const authored = () =>
    hook.page.evaluate(
      () =>
        window.__renderRiffTest!.scene!.state()?.scene.entities.find((e) => e.id === 'sa04-cube')
          ?.transform.t ?? null,
    );
  expect(await authored()).toEqual([0, 0.5, 0]);
  const driven = editor.getByTestId('inspector-script-driven');
  await expect(driven).toHaveText('Driven by script: position', { timeout: 10_000 });

  // a Play-time edit of the authored pose (what a gizmo drag sends) loses to the script
  await apply(editor, [
    { op: 'set', id: 'sa04-cube', path: ['transform', 't'], value: [2, 0.5, 0] },
  ]);
  await expect.poll(authored).toEqual([2, 0.5, 0]);
  await hook.waitFrames(10);
  expect(await meshCentre(hook)).toEqual([0, 1.5, 0]);

  // Stop: the patch and the Play edit are gone, the authored pose renders again
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await expect.poll(() => meshCentre(hook), { timeout: 10_000 }).toEqual([0, 0.5, 0]);
  await expect(driven).toHaveCount(0);
});
