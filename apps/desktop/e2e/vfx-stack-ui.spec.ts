// G3-8 (plan g3-vfx-stack-ui.md "受け入れ条件", decision 0043 #11 / #12): the VFX panel through the
// real app. The panel edits the effect file of the output window over `vfx.call` / `vfx.changed`,
// with the same `vfx.apply` ops (and the same one history) as an agent:
//
// 1. A panel edit (a typed param, Alt+↓ reorder, an added module) raises the output lane's revision
//    and the lane runs the edited effect; the panel's Mod+Z puts each one back.
// 2. A broken expression: the param row shows the error, the lane keeps its build (same revision,
//    same effect).
// 3. An agent's `vfx.apply` over the API shows in the panel within 1 s; the panel's Mod+Z undoes it.
// 4. A number drag previews through `vfx.preview` (the lane is not rebuilt: same revision); after
//    Esc every lane's live values equal the values before the drag.
// 5. A live value that differs from the file shows the dot; "Write live value to file" is one apply
//    (one Mod+Z puts the file back).
// 6. VX1b (second test): a named `Value` with a range, read by an expression and a bind; its number
//    moves the picture without a rebuild; turning it off, removing it or moving it below its readers
//    is refused, with the error on the params that read it.
// 7. VX3b2 (in the second test): the value table reads the selected entity's lane: the column of the
//    `Value` shows its number; Freeze stops the requests (the output closes the probe) and keeps the
//    rows; closing the table ends the probe. Neither is an edit: no undo step, nothing in the strip.
import { copyFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { legacyVfxLaneEntity } from '../../../packages/scene/src/vfx-instances';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import type { ParamsListResult } from '../src/shared/api/methods-params';
import type { VfxApplyApiResult, VfxGetResult } from '../src/shared/api/methods-vfx';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { decodePng } from './png-probe';
import { chooseOption, menuShowPanel, toLayout } from './ui';

const NAME = 'pointcloud';
const UNDO = 'ControlOrMeta+z';

type Module = {
  id: string;
  module: string;
  range?: [number, number];
  params?: Record<string, unknown>;
};
type Effect = Record<'emitter' | 'initialize' | 'update' | 'render', Module[]>;

const ids = (ms: Module[]) => ms.map((m) => m.id);
const sizeOf = (e: Effect) => e.initialize.find((m) => m.id === 'size')!.params!['size'];

test('G3-8: the VFX panel edits the effect through vfx.apply: lane revision, Mod+Z, broken expression, AI edits, drag preview + Esc, live dot', async () => {
  test.setTimeout(360_000);
  const { app, client, dir } = await launchApiApp();
  const { editor, page, sketchRoot } = app.hook;
  const file = join(sketchRoot, 'vfx', `${NAME}.vfx.json`);
  const fileEffect = () => JSON.parse(readFileSync(file, 'utf8')) as Effect;
  try {
    await toLayout(editor, 'production');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect
      .poll(async () => (await client.result<VfxGetResult>('vfx.get', { name: NAME })).lanes, {
        timeout: 30_000,
      })
      .not.toEqual([]);
    const lanes = (await client.result<VfxGetResult>('vfx.get', { name: NAME })).lanes;
    const lane = lanes[0]!;
    const revision = () => page.evaluate((id) => window.__renderRiffVfx!.revision(id), lane);
    const running = () =>
      page.evaluate((id) => window.__renderRiffVfx!.effect(id), lane) as Promise<Effect>;
    await expect.poll(revision, { timeout: 30_000 }).not.toBeNull();

    // the panel on the effect
    await menuShowPanel(app.hook, 'vfx-stack');
    const panel = editor.locator('[data-slot="vfx-stack"]');
    await expect(panel).toBeVisible();
    await expect(editor.getByTestId('vfx-stack-effect')).toBeEnabled({ timeout: 30_000 });
    await chooseOption(editor, 'vfx-stack-effect', NAME);
    await expect(editor.getByTestId('vfx-stack-stages')).toBeVisible({ timeout: 30_000 });
    const row = (id: string) => panel.locator(`[data-testid="vfx-module"][data-id="${id}"]`);
    const param = (id: string, name: string) =>
      row(id).locator(`.rr-vfx-param[data-param="${name}"]`);
    /** Mod+Z with the focus on a module row (the panel's keys, not the scene's). */
    const undo = async () => {
      await expect(panel).not.toHaveAttribute('aria-busy', 'true', { timeout: 20_000 });
      const at = row('life').getByTestId('vfx-module-open');
      await at.focus();
      await expect(at).toBeFocused();
      await editor.keyboard.press(UNDO);
    };
    const original = await running();
    const r0 = (await revision())!;
    expect(sizeOf(original)).toBe(0.004);

    // 1a. a typed param: one apply, the lane is rebuilt on it; Mod+Z puts it back
    await row('size').getByTestId('vfx-module-open').click();
    const size = param('size', 'size').getByTestId('vfx-param-number');
    await size.click();
    await expect(size).toHaveAttribute('data-typing', 'true');
    await editor.keyboard.press('ControlOrMeta+a');
    await editor.keyboard.type('0.01');
    await editor.keyboard.press('Enter');
    await expect.poll(async () => sizeOf(await running()), { timeout: 20_000 }).toBe(0.01);
    const r1 = (await revision())!;
    expect(r1).toBeGreaterThan(r0);
    expect(sizeOf(fileEffect())).toBe(0.01);
    await undo();
    await expect.poll(async () => sizeOf(await running()), { timeout: 20_000 }).toBe(0.004);
    expect((await revision())!).toBeGreaterThan(r1);
    expect(sizeOf(fileEffect())).toBe(0.004);

    // 1b. reorder (Alt+↓ on a row) and add (the stage's +): each one apply; Mod+Z twice restores
    await row('life').getByTestId('vfx-module-open').focus();
    await editor.keyboard.press('Alt+ArrowDown');
    await expect
      .poll(async () => ids((await running()).initialize), { timeout: 20_000 })
      .toEqual(['spawn', 'size', 'life', 'color']);
    const r2 = (await revision())!;
    await panel.getByTestId('vfx-stage-add-update').click();
    await editor.getByTestId('vfx-add-update').fill('Drag');
    await editor.getByTestId('vfx-add-update-option-Drag').click();
    await expect
      .poll(async () => (await running()).update.map((m) => m.module), { timeout: 20_000 })
      .toContain('Drag');
    expect((await revision())!).toBeGreaterThan(r2);
    await expect(panel.locator('[data-testid="vfx-module"][data-stage="update"]')).toHaveCount(3);
    await undo();
    await expect
      .poll(async () => (await running()).update.map((m) => m.module), { timeout: 20_000 })
      .not.toContain('Drag');
    await undo();
    await expect
      .poll(async () => ids((await running()).initialize), { timeout: 20_000 })
      .toEqual(ids(original.initialize));
    expect(fileEffect()).toEqual(original);

    // 2. a broken expression: the row shows the error; the lane keeps its build
    await param('size', 'size').getByTestId('vfx-param-mode').click();
    await editor.getByTestId('vfx-param-mode-expr').click();
    const expr = param('size', 'size').getByTestId('vfx-param-expr');
    await expect(expr).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(async () => (await running()).initialize.find((m) => m.id === 'size')!.params!['size'])
      .toEqual({ expr: '0.004' });
    const rExpr = (await revision())!;
    const exprLook = await running();
    await expr.fill('0.004 * (');
    await expr.press('Enter');
    await expect(param('size', 'size')).toHaveAttribute('data-invalid', 'true', {
      timeout: 20_000,
    });
    await expect(editor.getByTestId('vfx-stack-strip-error')).toBeVisible();
    expect(await revision()).toBe(rExpr);
    expect(await running()).toEqual(exprLook);
    await expr.press('Escape'); // drops the typed text; the apply's error stays until the next step
    await undo(); // the switch to an expression
    await expect.poll(async () => sizeOf(await running()), { timeout: 20_000 }).toBe(0.004);
    await expect(param('size', 'size')).not.toHaveAttribute('data-invalid', 'true');
    expect(fileEffect()).toEqual(original);

    // 3. an agent's vfx.apply shows in the panel within 1 s; the panel's Mod+Z undoes it
    const ai = await client.result<VfxApplyApiResult>('vfx.apply', {
      name: NAME,
      ops: [{ op: 'set', path: ['initialize', 'size', 'params', 'size'], value: 0.02 }],
      label: 'agent size',
    });
    expect(ai.status, JSON.stringify(ai)).toBe('applied');
    const shown = Date.now();
    await expect(size).toHaveAttribute('aria-valuenow', '0.02', { timeout: 1_000 });
    expect(Date.now() - shown).toBeLessThanOrEqual(1_000);
    await undo();
    await expect.poll(async () => sizeOf(await running()), { timeout: 20_000 }).toBe(0.004);
    await expect(size).toHaveAttribute('aria-valuenow', '0.004');
    expect(fileEffect()).toEqual(original);
    const after = await client.result<VfxGetResult>('vfx.get', { name: NAME });
    expect(after.canRedo).toBe(true);
    expect(after.redoLabel).toBe('agent size');

    // 4. a drag: previews live (no rebuild), Esc puts every lane's live values back
    const live = async () =>
      (await client.result<ParamsListResult>('params.list', {})).params
        .filter((p) => lanes.some((l) => p.id.startsWith(`vfx.${l}.`)))
        .map((p) => [p.id, p.value] as const);
    const before = await live();
    expect(before.map(([id]) => id)).toContain(`vfx.${lane}.size.size`);
    const rDrag = (await revision())!;
    const box = (await size.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await editor.mouse.move(x, y);
    await editor.mouse.down();
    for (let i = 1; i <= 10; i++) await editor.mouse.move(x + 6 * i, y);
    await expect.poll(live, { timeout: 10_000 }).not.toEqual(before);
    expect(await revision()).toBe(rDrag);
    await editor.keyboard.press('Escape');
    await editor.mouse.up();
    await expect.poll(live, { timeout: 10_000 }).toEqual(before);
    expect(await revision()).toBe(rDrag);
    expect(fileEffect()).toEqual(original);

    // 5. the live dot: a live write differs from the file; "Write live value to file" = one apply
    await panel.getByTestId('vfx-stack-users').click();
    await editor.getByTestId(`vfx-stack-users-menu-${lane}`).click();
    await menuShowPanel(app.hook, 'vfx-stack');
    await page.evaluate((id) => window.__renderRiffVfx!.setParam(id, 'size.size', 0.008), lane);
    const dot = param('size', 'size').getByTestId('vfx-param-live');
    await expect(dot).toBeVisible({ timeout: 10_000 });
    const rLive = (await revision())!;
    await dot.click();
    await editor.getByTestId('vfx-param-live-write').click();
    await expect.poll(async () => sizeOf(fileEffect()), { timeout: 20_000 }).toBe(0.008);
    await expect.poll(revision, { timeout: 20_000 }).toBeGreaterThan(rLive);
    await expect(dot).toHaveCount(0, { timeout: 10_000 });
    const wrote = await client.result<VfxGetResult>('vfx.get', { name: NAME });
    expect(wrote.canUndo).toBe(true);
    await undo(); // one step: the file is the original again
    await expect.poll(async () => sizeOf(fileEffect()), { timeout: 20_000 }).toBe(0.004);
    expect(fileEffect()).toEqual(original);
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('VX1b: a named Value drives an expression and a bind from the panel; its readers show the error when it would go', async () => {
  test.setTimeout(360_000);
  const { app, client, dir } = await launchApiApp();
  const { editor, page, sketchRoot } = app.hook;
  // a copy of the free particles: it draws without a capture
  const EFFECT = 'cloud';
  const LANE = 'e-cloud';
  const file = join(sketchRoot, 'vfx', `${EFFECT}.vfx.json`);
  const fileEffect = () => JSON.parse(readFileSync(file, 'utf8')) as Effect;
  const inFile = (id: string) => fileEffect().update.find((m) => m.id === id);
  try {
    await toLayout(editor, 'production');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const revision = () => page.evaluate((id) => window.__renderRiffVfx!.revision(id), LANE);
    await client.result('vfx.create', { name: EFFECT, from: 'freeParticles' });
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffStage3!.gameCamera() !== null))
      .toBe(true);
    const cam = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const cloud = legacyVfxLaneEntity(LANE, EFFECT, 'Cloud');
    Object.assign(cloud.components[0]!.data, { throttle: 0.5 });
    cloud.transform.t = [0, 1, 2].map((k) => cam[12 + k]! - 3 * cam[8 + k]!) as [
      number,
      number,
      number,
    ];
    cloud.transform.s = [0.2, 0.2, 0.2];
    await client.result('scene.apply', { ops: [{ op: 'add', entities: [cloud] }], label: 'cloud' });
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffVfx?.lanes() ?? []), { timeout: 30_000 })
      .toContain(LANE);

    await menuShowPanel(app.hook, 'vfx-stack');
    const panel = editor.locator('[data-slot="vfx-stack"]');
    await expect(editor.getByTestId('vfx-stack-effect')).toBeEnabled({ timeout: 30_000 });
    await chooseOption(editor, 'vfx-stack-effect', EFFECT);
    await expect(editor.getByTestId('vfx-stack-stages')).toBeVisible({ timeout: 30_000 });
    const original = fileEffect();
    const row = (id: string) => panel.locator(`[data-testid="vfx-module"][data-id="${id}"]`);
    const param = (id: string, name: string) =>
      row(id).locator(`.rr-vfx-param[data-param="${name}"]`);
    const idle = () => expect(panel).not.toHaveAttribute('aria-busy', 'true', { timeout: 20_000 });
    const undo = async () => {
      await idle();
      await row('acceleration').getByTestId('vfx-module-open').focus();
      await editor.keyboard.press(UNDO);
      await idle();
    };
    const typeNumber = async (testId: string, text: string) => {
      await panel.getByTestId(testId).click();
      await editor.keyboard.press('ControlOrMeta+a');
      await editor.keyboard.type(text);
      await editor.keyboard.press('Enter');
      await idle();
    };
    const add = async (module: string) => {
      await panel.getByTestId('vfx-stage-add-update').click();
      await editor.getByTestId('vfx-add-update').fill(module);
      await editor.getByTestId(`vfx-add-update-option-${module}`).click();
    };
    const shot = async (env: string) => {
      const path = test.info().outputPath(`${env}.png`);
      await panel.screenshot({ path });
      if (process.env[env]) copyFileSync(path, process.env[env]);
    };

    // add: the name is asked and checked in the dialog; the row says how it is read
    await add('Value');
    await editor.getByTestId('vfx-new-value-name').fill('spawn');
    await expect(editor.getByTestId('vfx-new-value-msg')).toHaveText(/already/);
    await expect(editor.getByTestId('vfx-new-value-ok')).toBeDisabled();
    await editor.getByTestId('vfx-new-value-name').fill('gain');
    await editor.keyboard.press('Enter');
    await expect(row('gain').getByTestId('vfx-module-local')).toHaveText('local.gain');
    await expect(editor.getByTestId('vfx-new-value')).toHaveCount(0);

    // an expression and a bind read it
    await add('Accelerate');
    await row('Accelerate').getByTestId('vfx-module-open').click();
    await param('Accelerate', 'accelY').getByTestId('vfx-param-mode').click();
    await editor.getByTestId('vfx-param-mode-expr').click();
    const expr = param('Accelerate', 'accelY').getByTestId('vfx-param-expr');
    await expect(expr).toBeVisible({ timeout: 20_000 });
    await idle();
    await expr.fill('2.0 * local.gain');
    await expr.press('Enter');
    await idle();
    await add('Drag');
    await row('Drag').getByTestId('vfx-module-open').click();
    await param('Drag', 'coefficient').getByTestId('vfx-param-mode').click();
    await editor.getByTestId('vfx-param-mode-bind').click();
    await idle();
    await param('Drag', 'coefficient').getByTestId('vfx-param-bind').click();
    await editor.getByTestId('vfx-param-bind-option-local.gain').click();
    await expect
      .poll(() => inFile('Drag')?.params, { timeout: 20_000 })
      .toEqual({ coefficient: { bind: 'local.gain' } });
    expect(inFile('Accelerate')?.params).toEqual({ accelY: { expr: '2.0 * local.gain' } });

    // the range: added, both ends edited, removed and undone; the rows keep their places
    await row('gain').getByTestId('vfx-module-open').click();
    /** How far the next row is under `gain`: the same in every state of its rows. */
    const below = async () => (await row('gain').boundingBox())!.height;
    const gap = await below();
    await panel.getByTestId('vfx-range-add').click();
    await expect.poll(() => inFile('gain')?.range, { timeout: 20_000 }).toEqual([0, 1]);
    await typeNumber('vfx-range-max', '4');
    await typeNumber('vfx-range-min', '-1');
    await expect.poll(() => inFile('gain')?.range, { timeout: 20_000 }).toEqual([-1, 4]);
    expect(await below()).toBe(gap);
    await panel.getByTestId('vfx-range-remove').click();
    await expect.poll(() => inFile('gain')?.range, { timeout: 20_000 }).toBeUndefined();
    await undo();
    await expect.poll(() => inFile('gain')?.range, { timeout: 20_000 }).toEqual([-1, 4]);
    await expect(param('gain', 'value').getByRole('spinbutton')).toHaveAttribute(
      'aria-valuemax',
      '4',
    );

    // a drag of its number moves the picture (the cloud goes up) on the same build
    const centre = async () => {
      const img = decodePng(
        (await client.result<CaptureResult>('capture', { target: 'game' })).path,
      );
      let n = 0;
      let sum = 0;
      for (let i = 0; i < img.rgba.length; i += 4) {
        if (img.rgba[i]! + img.rgba[i + 1]! + img.rgba[i + 2]! < 90) continue;
        n++;
        sum += Math.floor(i / 4 / img.width) / img.height;
      }
      return n === 0 ? 1 : sum / n;
    };
    const build = async () =>
      (await client.result<VfxGetResult>('vfx.get', { name: EFFECT })).build?.status;
    const undoLabel = async () =>
      (await client.result<VfxGetResult>('vfx.get', { name: EFFECT })).undoLabel;
    expect(await build()).toBe('applied');
    const still: number[] = [];
    for (let i = 0; i < 4; i++) {
      still.push(await centre());
      await app.hook.waitFrames(30);
    }
    const built = await revision();
    const newest = await undoLabel();
    const box = (await param('gain', 'value').getByRole('spinbutton').boundingBox())!;
    const y = box.y + box.height / 2;
    await editor.mouse.move(box.x + box.width * 0.4, y);
    await editor.mouse.down();
    for (let i = 1; i <= 10; i++) await editor.mouse.move(box.x + box.width * (0.4 + 0.055 * i), y);
    // well above where it was, and it stays there
    const high = Math.min(...still) - 0.05;
    await expect.poll(centre, { timeout: 20_000 }).toBeLessThan(high);
    await app.hook.waitFrames(60);
    const up = await centre();
    console.log(`[vx1b] centre ${still.map((v) => v.toFixed(3)).join(' ')} -> ${up.toFixed(3)}`);
    expect(up).toBeLessThan(high);
    // The newest edit first, it names the cause of an extra build: `Set gain.value` = the drag ended
    // with the button down (lost pointer capture / window blur: the value is kept, one apply);
    // `Changed outside the app` = the watcher; the same label = a rebuild without an edit.
    const label = await undoLabel();
    expect(label, `no edit while the button is down, newest: ${label}`).toBe(newest);
    expect(await revision()).toBe(built);
    await editor.mouse.up();
    await expect
      .poll(() => Number(inFile('gain')?.params?.['value']), { timeout: 20_000 })
      .toBeGreaterThan(1);
    await idle();
    expect(await build()).toBe('applied');
    await expect(panel.locator('[data-invalid]')).toHaveCount(0);
    await shot('RR_SHOT_VALUE');

    // the value table: closed until opened; it asks to select an entity, then reads its lane
    const probe = () => page.evaluate((id) => window.__renderRiffVfx!.probe(id)?.on ?? null, LANE);
    const tableRows = panel.locator('[data-testid="vfx-table-row"][data-state="alive"]');
    const tableStatus = panel.getByTestId('vfx-table-status');
    const lastEdit = await undoLabel();
    expect(await probe()).toBe(false);
    await panel.getByTestId('vfx-stack-users').click();
    await editor.getByTestId(`vfx-stack-users-menu-${LANE}`).click();
    await menuShowPanel(app.hook, 'vfx-stack');
    await row('gain').getByTestId('vfx-module-open').click(); // folded: room for the pictures
    await panel.getByTestId('vfx-table-open').click();
    const tableBox = async () => (await panel.getByTestId('vfx-table').boundingBox())!;
    const box0 = await tableBox();
    const reselectAt = async () => (await panel.getByTestId('vfx-table-reselect').boundingBox())!.x;
    const reselect0 = await reselectAt();
    await expect(tableRows.first()).toBeVisible({ timeout: 20_000 });
    expect(await probe()).toBe(true);
    const gain = Number(inFile('gain')!.params!['value']).toFixed(3);
    const column = tableRows.first().locator('[data-column="update.gain"]');
    await expect(column).toHaveText(gain, { timeout: 10_000 });
    const step = async () => Number(/Step (\d+)/.exec(await tableStatus.innerText())?.[1]);
    const step0 = await step();
    await expect.poll(step, { timeout: 10_000 }).toBeGreaterThan(step0);
    await shot('RR_SHOT_TABLE_ALL');
    // "Values" brings the column next to the slot, inside the panel's width
    await panel.getByTestId('vfx-table-show-values').click();
    await expect(tableRows.first().locator('td')).toHaveCount(1);
    await expect(column).toBeInViewport({ ratio: 1 });
    await shot('RR_SHOT_TABLE_VALUES');
    await panel.getByTestId('vfx-table-show-all').click();
    // Freeze: the output hears nothing more, so it closes the probe; the rows stay
    await panel.getByTestId('vfx-table-freeze').click();
    await expect(tableStatus).toContainText('Frozen');
    expect(await reselectAt()).toBe(reselect0);
    const frozen = await panel.getByTestId('vfx-table-scroll').innerText();
    await expect.poll(probe, { timeout: 20_000 }).toBe(false);
    expect(await panel.getByTestId('vfx-table-scroll').innerText()).toBe(frozen);
    await shot('RR_SHOT_FROZEN');
    await panel.getByTestId('vfx-table-freeze').click();
    await expect.poll(probe, { timeout: 20_000 }).toBe(true);
    await expect(tableStatus).toContainText('Step', { timeout: 20_000 });
    await panel.getByTestId('vfx-table-reselect').click();
    await expect(tableRows.first()).toBeVisible({ timeout: 20_000 });
    expect(await tableBox()).toEqual(box0);
    await panel.getByTestId('vfx-table-open').click();
    await expect.poll(probe, { timeout: 20_000 }).toBe(false);
    expect(await undoLabel()).toBe(lastEdit);
    await expect(panel.getByTestId('vfx-stack-strip')).toHaveAttribute('data-failing', 'false');
    await row('gain').getByTestId('vfx-module-open').click();

    // off / removed / below its readers: refused, the error is on both readers, nothing changes
    const refused = async (act: () => Promise<void>, bindToo = true) => {
      const bound = param('Drag', 'coefficient');
      const at = param('Accelerate', 'accelY');
      await idle();
      await expect(at).not.toHaveAttribute('data-invalid', 'true');
      const file0 = fileEffect();
      const running = await revision();
      await act();
      await expect(at).toHaveAttribute('data-invalid', 'true', { timeout: 20_000 });
      const why = await at.getAttribute('aria-describedby');
      await expect(editor.locator(`[id="${why}"]`)).toHaveText(
        /^column 7: reads local\.gain, but no earlier/,
      );
      if (bindToo) await expect(bound).toHaveAttribute('data-invalid', 'true');
      await expect(bound.getByTestId('vfx-param-bind')).toHaveAttribute('data-value', 'local.gain');
      await idle();
      expect(fileEffect()).toEqual(file0);
      expect(await revision()).toBe(running);
      expect(await below()).toBe(gap);
    };
    const moveDown = async () => {
      await row('gain').getByTestId('vfx-module-open').focus();
      await editor.keyboard.press('Alt+ArrowDown');
    };
    await refused(() => row('gain').getByTestId('vfx-module-toggle').click());
    await expect(row('gain')).toHaveAttribute('data-enabled', 'true');
    await shot('RR_SHOT_MISSING');
    await undo(); // the drag: an accepted step clears the error
    await refused(async () => {
      await row('gain').getByTestId('vfx-module-menu').click();
      await editor.getByRole('menuitem', { name: 'Remove', exact: true }).click();
    });
    await expect(panel.getByTestId('vfx-stack-strip-refused')).toHaveText('Edit not applied:');
    await expect(panel.getByTestId('vfx-stack-strip-error')).toContainText('reads local.gain');
    await shot('RR_SHOT_REFUSED');
    await moveDown(); // below `acceleration`, still above its readers
    await expect.poll(() => ids(fileEffect().update)[1], { timeout: 20_000 }).toBe('gain');
    await refused(moveDown, false); // below `Accelerate`, above `Drag`

    // every step undone, the addition last: the file is the original again
    for (let i = 0; i < 20; i++) {
      if (!(await client.result<VfxGetResult>('vfx.get', { name: EFFECT })).canUndo) break;
      await undo();
    }
    expect(fileEffect()).toEqual(original);
    await expect(row('gain')).toHaveCount(0);
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
