// SA03 (decision 0022 B / E): component scripts run in the output window, in Play only.
//  - Edit runs nothing: a built-in test component (`testProbe`, test builds only) on an entity
//    has no hook calls while the editor is in Edit.
//  - Play: onEnable / start once, fixedUpdate / update / lateUpdate every frame with the host
//    clocks (fixedDt = the 1/120 s step, timeline.time = time).
//  - An instance that throws is turned off alone; the editor's Console shows an error line
//    naming the component type.
//  - Stop: onDisable / onDestroy once, then nothing runs.
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import type {} from '../src/renderer/src/play/play-boot';
import { expect, test, type Hook } from './fixtures';
import { toLayout } from './ui';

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
