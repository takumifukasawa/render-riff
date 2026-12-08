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
//    effective pose (the mesh pass's packed instances) while the authored scene is unchanged;
//    Stop restores the authored pose.
//  - SA04b (decision 0023): in Play the driven field is read-only: the inspector shows "Driven by
//    script" (value "position") and the effective position, read-only, the rotation editable;
//    the Scene view draws no ghost, its gizmo sits on the effective pose and the Move tool is
//    locked ("Driven by script: position") in both windows.
// SA05c: a script drives another component's prop (`testDriver` -> the Orbit's distance): the
//    Orbit section shows "Driven by script" and the effective distance read-only; Stop restores
//    the authored value; Keep after Stop bakes the effective one.
import type { Page } from '@playwright/test';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import type { Entity } from '@render-riff/scene';
import type {} from '../src/renderer/src/play/play-boot';
import { expect, test, type Hook } from './fixtures';
import { activateTab, toLayout } from './ui';
import {
  primaryAnd,
  roleDataOf,
  rolePathOf,
  roleTypeOf,
  rot,
  testEntity,
} from '../../../packages/scene/src/test-builders';

test.describe.configure({ mode: 'serial' });
test.use({ app: 'scripts' });

const apply = (editor: Page, ops: unknown[]) =>
  editor.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o as never), ops);
const probe = (h: Hook) => h.page.evaluate(() => window.__renderRiffTest!.scripts!.probe());
const status = (h: Hook) => h.page.evaluate(() => window.__renderRiffTest!.scripts!.status());
const outputPlaying = (h: Hook) => h.page.evaluate(() => window.__renderRiffTest!.play!.playing());

const holder: Entity = testEntity({
  id: 'sa03-probe',
  name: 'Probe Holder',
  parent: null,
  transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'empty',
  data: {},
  components: [
    { id: 'ok', type: 'testProbe', data: {} },
    { id: 'bad', type: 'testProbe', data: { throwIn: 'update' } },
  ],
});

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
  // (SA06: the default Main Camera's Orbit is an instance of the core module too)
  expect((await status(hook)).instances).toEqual([
    { entity: 'main-camera', component: 'c-orbit', type: 'orbit', state: 'enabled' },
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

const cube: Entity = testEntity({
  id: 'sa04-cube',
  name: 'Mover Cube',
  parent: null,
  transform: { t: [0, 0.5, 0], r: rot(), s: [1, 1, 1] },
  role: 'mesh',
  sub: 'cube',
  data: { color: [0.8, 0.3, 0.2] },
  components: [{ id: 'mv', type: 'testMover', data: { offset: [0, 1, 0], amplitude: 0 } }],
});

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
  await activateTab(editor, 'Scene view');
  await expect
    .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), { timeout: 30_000 })
    .toBe('live');
  const gizmo = () => editor.evaluate(() => window.__renderRiffSceneTab!.gizmo());
  const outputGizmo = async () =>
    (await hook.page.evaluate(() => window.__renderRiffTest!.sceneTab!.stats().parts))?.gizmo ??
    null;
  await expect.poll(async () => (await gizmo()).target).toBe('sa04-cube');
  expect((await gizmo()).locked).toBeNull();
  const posY = editor.getByTestId('inspector-transform-position-y');
  await expect(posY).not.toHaveAttribute('aria-disabled', 'true');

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
  // the inspector: "Driven by script" once, the effective position read-only, rotation editable
  const driven = editor.getByTestId('inspector-script-driven');
  await expect(driven).toHaveText('position', { timeout: 10_000 });
  await expect(posY).toHaveAttribute('aria-disabled', 'true');
  await expect(posY).toHaveAttribute('aria-valuenow', '1.5', { timeout: 10_000 });
  await expect(editor.getByTestId('inspector-transform-rotation-y')).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  // the Scene view (Play brought the Game view to the front of its group): no ghost, the Move
  // tool locked, the gizmo on the effective pose (both windows)
  await activateTab(editor, 'Scene view');
  await expect
    .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), { timeout: 30_000 })
    .toBe('live');
  await expect.poll(async () => (await gizmo()).locked).toBe('Driven by script: position');
  expect((await gizmo()).ghost).toBe(false);
  // (SA06: the default Main Camera's Orbit is a script too: no ghost anywhere)
  expect(
    Object.keys(await editor.evaluate(() => window.__renderRiffSceneTab!.ghostIcons())),
  ).toEqual([]);
  await expect
    .poll(async () => (await outputGizmo())?.locked ?? null)
    .toBe('Driven by script: position');
  const og = (await outputGizmo())!;
  expect(og.ghost).toBe(false);
  expect(og.origin.map((v) => +v.toFixed(4) + 0)).toEqual([0, 1.5, 0]);
  expect(
    (await hook.page.evaluate(() => window.__renderRiffTest!.sceneTab!.stats().parts))!.ghosts,
  ).not.toContain('sa04-cube');
  await hook.waitFrames(10);
  expect(await meshCentre(hook)).toEqual([0, 1.5, 0]);
  expect(await authored()).toEqual([0, 0.5, 0]);

  // Stop: the patch is gone, the authored pose renders again and is editable
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await expect.poll(() => meshCentre(hook), { timeout: 10_000 }).toEqual([0, 0.5, 0]);
  await expect(driven).toHaveCount(0);
  await expect(posY).not.toHaveAttribute('aria-disabled', 'true');
  await expect(posY).toHaveAttribute('aria-valuenow', '0.5');
  await expect.poll(async () => (await gizmo()).locked).toBeNull();
  expect(await authored()).toEqual([0, 0.5, 0]);
});

// SA05b (decision 0022 B): the component's enabled toggle in the inspector.
const swinger: Entity = {
  ...cube,
  id: 'sa05b-cube',
  name: 'Swinger',
  transform: { t: [0, 0.5, 4], r: rot(), s: [1, 1, 1] },
  components: primaryAnd(cube, [
    { id: 'sw', type: 'testMover', data: { offset: [0, 0, 0], amplitude: 2 } },
  ]),
};

test('the inspector toggle switches a component in Play: disabled freezes its last writes, enabled resumes; Stop drops the edit', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor } = hook;
  if (!(await hook.page.evaluate(() => window.__renderRiffStage3 !== undefined)))
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await hook.page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  await apply(editor, [{ op: 'add', entities: [swinger] }]);
  await toLayout(editor, 'production');
  await activateTab(editor, 'Hierarchy');
  await editor.getByTestId('hierarchy-row-sa05b-cube').click();
  const toggle = editor.getByTestId('inspector-component-enabled-sw');
  await expect(toggle).toBeVisible({ timeout: 10_000 });
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  // the swinger's world-box centre along x (the other cubes sit elsewhere in z)
  const swingX = () =>
    hook.page.evaluate(() => {
      const b = window.__renderRiffStage3!.meshBounds();
      return b ? (b.min[0]! + b.max[0]!) / 2 : null;
    });
  const authoredEnabled = () =>
    hook.page.evaluate(
      () =>
        window
          .__renderRiffTest!.scene!.state()
          ?.scene.entities.find((e) => e.id === 'sa05b-cube')
          ?.components.at(-1)?.data['enabled'] ?? null,
    );

  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  // it swings: the box centre keeps changing
  const a = await swingX();
  await expect.poll(async () => (await swingX()) !== a, { timeout: 15_000 }).toBe(true);
  // disable: frozen at its last write
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await hook.waitFrames(5);
  const frozen = await swingX();
  await hook.waitFrames(40);
  expect(await swingX()).toBe(frozen);
  // enable: resumes
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await swingX()) !== frozen, { timeout: 15_000 }).toBe(true);
  // disable again, then Stop: the Play edit is dropped (the authored component is enabled again)
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
  expect(await authoredEnabled()).toBeNull();

  // Edit: a normal undoable scene edit
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(await authoredEnabled()).toBe(false);
  await editor.keyboard.press('ControlOrMeta+z');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
});

// SA07 (decision 0022 C "Keep this value", 0023): values chosen in Play are written to the
// authored scene on Stop as one undo step; the others are dropped as before.
const keeper: Entity = {
  ...cube,
  id: 'sa07-cube',
  name: 'Keeper',
  transform: { t: [0, 0.5, -4], r: rot(), s: [1, 1, 1] },
  components: primaryAnd(cube, [
    { id: 'mv', type: 'testMover', data: { offset: [0, 1, 0], amplitude: 0 } },
  ]),
};

test('Keep after Stop: a script-driven position and an edited colour are written on Stop (one undo step); an unmarked edit is dropped', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor } = hook;
  await apply(editor, [{ op: 'add', entities: [keeper] }]);
  await toLayout(editor, 'production');
  await activateTab(editor, 'Hierarchy');
  await editor.getByTestId('hierarchy-row-sa07-cube').click();
  const keepPos = editor.getByTestId('inspector-keep-transform-position');
  const keepColor = editor.getByTestId('inspector-keep-mesh-color');
  const authored = async () => {
    const e = await hook.page.evaluate(
      () =>
        window.__renderRiffTest!.scene!.state()?.scene.entities.find((x) => x.id === 'sa07-cube') ??
        null,
    );
    return e ? { t: e.transform.t, s: e.transform.s, color: roleDataOf(e)['color'] } : null;
  };
  const start = { t: [0, 0.5, -4], s: [1, 1, 1], color: [0.8, 0.3, 0.2] };
  await expect.poll(authored).toEqual(start);

  // Edit: nothing to keep
  await expect(editor.getByTestId('inspector-section-entity-transform')).toBeVisible();
  await expect(keepPos).toHaveCount(0);

  // Play: the mover drives the position (read-only); Keep is there all the same
  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  const posY = editor.getByTestId('inspector-transform-position-y');
  await expect(posY).toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });
  await expect(posY).toHaveAttribute('aria-valuenow', '1.5', { timeout: 10_000 });
  await expect(keepPos).toHaveAttribute('aria-pressed', 'false');
  await expect(editor.getByTestId('inspector-keep-transform-scale')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  // Play-time edits: the colour (kept) and the scale (not kept)
  await apply(editor, [
    { op: 'set', id: 'sa07-cube', path: rolePathOf('mesh', 'color'), value: [0, 1, 0] },
    { op: 'set', id: 'sa07-cube', path: ['transform', 's'], value: [2, 2, 2] },
  ]);
  await keepPos.click();
  await keepColor.click();
  await expect(keepPos).toHaveAttribute('aria-pressed', 'true');
  await expect(keepColor).toHaveAttribute('aria-pressed', 'true');
  // a mark can be taken back
  await keepColor.click();
  await expect(keepColor).toHaveAttribute('aria-pressed', 'false');
  await keepColor.click();
  await expect(keepColor).toHaveAttribute('aria-pressed', 'true');

  // Stop: kept values are in the authored scene, the unmarked scale edit is not
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await expect
    .poll(authored, { timeout: 10_000 })
    .toEqual({ t: [0, 1.5, -4], s: [1, 1, 1], color: [0, 1, 0] });
  await expect(editor.getByTestId('inspector-keep-transform-position')).toHaveCount(0);
  await expect(posY).toHaveAttribute('aria-valuenow', '1.5');

  // one undo step brings both back
  await editor.keyboard.press('ControlOrMeta+z');
  await expect.poll(authored, { timeout: 10_000 }).toEqual(start);
});

// SA05c (decision 0022 C, 0023): a script drives ANOTHER component's prop through the override
// patch. `testDriver` writes its `distance` into the Orbit on its entity (getComponent(e, Orbit)
// .props.distance); the Orbit reads it in the same frame. In Play the Orbit's distance row is
// "Driven by script", read-only with the effective value; Stop restores the authored value;
// Keep after Stop bakes the effective value (one undo step).
const orbited: Entity = {
  ...cube,
  id: 'sa05c-cube',
  name: 'Orbited',
  transform: { t: [0, 0.5, -8], r: rot(), s: [1, 1, 1] },
  components: primaryAnd(cube, [
    { id: 'dr', type: 'testDriver', data: { distance: 10 } },
    { id: 'ob', type: 'orbit', data: { target: null, distance: 4, yaw: 0, pitch: 0, lag: 0 } },
  ]),
};

test("a script drives another component's prop in Play (read-only, effective value); Stop restores it; Keep after Stop bakes it", async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor } = hook;
  if (!(await hook.page.evaluate(() => window.__renderRiffStage3 !== undefined)))
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await hook.page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  await apply(editor, [{ op: 'add', entities: [orbited] }]);
  await toLayout(editor, 'production');
  await activateTab(editor, 'Hierarchy');
  await editor.getByTestId('hierarchy-row-sa05c-cube').click();
  // the far end (+z) of the packed mesh box: the orbited cube sits at z = distance in Play
  // (yaw 0, pitch 0 around the origin); every other cube of this file stays within z < 5
  const maxZ = () =>
    hook.page.evaluate(() => {
      const b = window.__renderRiffStage3!.meshBounds();
      return b ? +b.max[2]!.toFixed(3) + 0 : null;
    });
  const authoredDistance = () =>
    hook.page.evaluate(
      () =>
        window
          .__renderRiffTest!.scene!.state()
          ?.scene.entities.find((e) => e.id === 'sa05c-cube')
          ?.components.find((c) => c.id === 'ob')?.data['distance'] ?? null,
    );
  const section = editor.getByTestId('inspector-section-entity-c-orbit');
  const distance = section.getByTestId('inspector-orbit-distance');
  const driven = section.getByTestId('inspector-script-driven');
  await expect(distance).toHaveAttribute('aria-valuenow', '4', { timeout: 10_000 });
  await expect(distance).not.toHaveAttribute('aria-disabled', 'true');
  await expect(driven).toHaveCount(0);
  expect(await maxZ()).toBeLessThan(10);

  // Play: the driver writes 10 into the Orbit; the cube orbits at 10 m; the authored value stays 4
  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  await expect.poll(maxZ, { timeout: 15_000 }).toBe(10.5);
  await expect(driven).toHaveText('distance', { timeout: 10_000 });
  await expect(distance).toHaveAttribute('aria-disabled', 'true');
  await expect(distance).toHaveAttribute('aria-valuenow', '10', { timeout: 10_000 });
  await expect(section.getByTestId('inspector-orbit-yaw')).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  expect(await authoredDistance()).toBe(4);

  // Stop: the patch is gone, the authored distance is back and editable
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await expect(driven).toHaveCount(0, { timeout: 10_000 });
  await expect(distance).toHaveAttribute('aria-valuenow', '4');
  await expect(distance).not.toHaveAttribute('aria-disabled', 'true');
  expect(await authoredDistance()).toBe(4);
  await expect.poll(maxZ, { timeout: 10_000 }).toBeLessThan(10);

  // Play again, Keep after Stop on the driven distance: Stop writes the effective 10
  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  await expect(distance).toHaveAttribute('aria-valuenow', '10', { timeout: 15_000 });
  const keep = section.getByTestId('inspector-keep-orbit-distance');
  await keep.click();
  await expect(keep).toHaveAttribute('aria-pressed', 'true');
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await expect.poll(authoredDistance, { timeout: 10_000 }).toBe(10);
  await expect(distance).toHaveAttribute('aria-valuenow', '10');
  await expect(distance).not.toHaveAttribute('aria-disabled', 'true');
  // one undo step brings it back
  await editor.keyboard.press('ControlOrMeta+z');
  await expect.poll(authoredDistance, { timeout: 10_000 }).toBe(4);
});

// SB07 (decision 0022 C, 0023): a script writes a NESTED data field. `testPostWriter` on the Post
// Process Volume writes its `intensity` into the volume's `bloom.intensity` through the untyped
// view of its primary component (`ctx.getComponent(self.entity, 'postProcess').props.bloom`). In Play the output's live bloom intensity is the
// written value (the volume sync reads the effective scene), the volume's Bloom intensity row is
// "Driven by script" (value `bloom.intensity`), read-only with the effective value, its siblings
// editable; Stop restores the authored value (live and inspector); RB02: a field bound to its
// param gets the live value from before the write back when the writer goes (removed in Play;
// Stop starts the output over: the param's default); Keep after Stop bakes it.
test('a script writes a nested Post Process Volume field (bloom.intensity): live post, driven row, Stop restores, Keep after Stop bakes', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor } = hook;
  if (!(await hook.page.evaluate(() => window.__renderRiffStage3 !== undefined)))
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await hook.page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  const volumeId =
    (
      await editor.evaluate(() => window.__renderRiffTest!.scene!.state()?.scene.entities ?? [])
    ).find((e) => roleTypeOf(e) === 'postProcess')?.id ?? null;
  expect(volumeId).not.toBeNull();
  const vid = volumeId!;
  const authoredIntensity = async () => {
    const e = await editor.evaluate(
      (id) => window.__renderRiffTest!.scene!.state()?.scene.entities.find((x) => x.id === id),
      vid,
    );
    return (roleDataOf(e)['bloom'] as Record<string, unknown> | undefined)?.['intensity'] ?? null;
  };
  const live = () =>
    hook.page.evaluate(
      () => window.__renderRiffTest!.graph.failure.postValues()['bloom.intensity'],
    );
  // a known authored value, then the writer component on the volume
  await apply(editor, [
    { op: 'set', id: vid, path: rolePathOf('postProcess', 'bloom', 'intensity'), value: 1.5 },
    {
      op: 'set',
      id: vid,
      path: ['components', 'sb07-writer'],
      value: { id: 'sb07-writer', type: 'testPostWriter', data: { intensity: 7 } },
    },
  ]);
  await toLayout(editor, 'production');
  await activateTab(editor, 'Hierarchy');
  await editor.getByTestId(`hierarchy-row-${vid}`).click();
  const section = editor.getByTestId('inspector-section-entity-a-postProcess');
  const intensity = section.getByTestId('inspector-post-bloom-intensity');
  const threshold = section.getByTestId('inspector-post-bloom-threshold');
  const driven = section.getByTestId('inspector-script-driven');
  await expect(intensity).toHaveAttribute('aria-valuenow', '1.5', { timeout: 10_000 });
  await expect(intensity).not.toHaveAttribute('aria-disabled', 'true');
  await expect(driven).toHaveCount(0);
  await expect.poll(live, { timeout: 10_000 }).toBe(1.5);

  // Play: the writer drives bloom.intensity = 7 (live post); the row is driven, read-only
  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  await expect.poll(live, { timeout: 15_000 }).toBe(7);
  await expect(driven).toHaveText('bloom.intensity', { timeout: 10_000 });
  await expect(intensity).toHaveAttribute('aria-disabled', 'true');
  await expect(intensity).toHaveAttribute('aria-valuenow', '7', { timeout: 10_000 });
  await expect(threshold).not.toHaveAttribute('aria-disabled', 'true');
  expect(await authoredIntensity()).toBe(1.5);

  // Stop: the patch is gone; the authored value is back (inspector and live post)
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await expect(driven).toHaveCount(0, { timeout: 10_000 });
  await expect(intensity).toHaveAttribute('aria-valuenow', '1.5');
  await expect(intensity).not.toHaveAttribute('aria-disabled', 'true');
  await expect.poll(live, { timeout: 10_000 }).toBe(1.5);
  expect(await authoredIntensity()).toBe(1.5);

  // RB02: the field bound to its param ({param}): the live value (a MIDI move, say) is its only
  // value. In Play the live value moves (2.5), then a writer starts (7): when the writer goes
  // (removed in Play) the live value from before its first write comes back. Stop then starts
  // the output over from the authored state (P402: the params at their defaults).
  const writer = {
    op: 'set' as const,
    id: vid,
    path: ['components', 'sb07-writer'],
    value: { id: 'sb07-writer', type: 'testPostWriter', data: { intensity: 7 } },
  };
  const noWriter = { op: 'set' as const, id: vid, path: ['components', 'sb07-writer'] };
  const bound = {
    op: 'set' as const,
    id: vid,
    path: rolePathOf('postProcess', 'bloom', 'intensity'),
    value: { param: 'bloom.intensity' },
  };
  await apply(editor, [noWriter, bound]);
  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  await hook.page.evaluate(() =>
    window.__renderRiffTest!.graph.setPost({ 'bloom.intensity': 2.5 }),
  );
  await expect.poll(live, { timeout: 10_000 }).toBe(2.5);
  await apply(editor, [writer]);
  await expect.poll(live, { timeout: 15_000 }).toBe(7);
  await apply(editor, [noWriter]);
  await expect.poll(live, { timeout: 10_000 }).toBe(2.5);
  // a writer again, then Stop: the live param is the value the Play started from
  await apply(editor, [writer]);
  await expect.poll(live, { timeout: 15_000 }).toBe(7);
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await expect.poll(live, { timeout: 10_000 }).toBe(1);
  expect(await authoredIntensity()).toEqual({ param: 'bloom.intensity' });
  // back to the literal 1.5 with the writer (authored changes: pushed)
  await apply(editor, [
    { op: 'set', id: vid, path: rolePathOf('postProcess', 'bloom', 'intensity'), value: 1.5 },
    writer,
  ]);
  await expect.poll(live, { timeout: 10_000 }).toBe(1.5);

  // Play again, Keep after Stop on the driven nested field: Stop writes the effective 7
  await editor.getByTestId('header-play').click();
  await expect.poll(() => outputPlaying(hook)).toBe(true);
  await expect(intensity).toHaveAttribute('aria-valuenow', '7', { timeout: 15_000 });
  const keep = section.getByTestId('inspector-keep-post-bloom-intensity');
  await keep.click();
  await expect(keep).toHaveAttribute('aria-pressed', 'true');
  await editor.getByTestId('header-stop').click();
  await expect.poll(() => outputPlaying(hook)).toBe(false);
  await expect.poll(authoredIntensity, { timeout: 10_000 }).toBe(7);
  await expect(intensity).toHaveAttribute('aria-valuenow', '7');
  await expect(intensity).not.toHaveAttribute('aria-disabled', 'true');
  // one undo step brings it back
  await editor.keyboard.press('ControlOrMeta+z');
  await expect.poll(authoredIntensity, { timeout: 10_000 }).toBe(1.5);
  // leave the volume as it was for later files: the writer goes
  await apply(editor, [{ op: 'set', id: vid, path: ['components', 'sb07-writer'] }]);
});
