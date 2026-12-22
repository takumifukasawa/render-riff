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
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ParamsListResult } from '../src/shared/api/methods-params';
import type { VfxApplyApiResult, VfxGetResult } from '../src/shared/api/methods-vfx';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { chooseOption, menuShowPanel, toLayout } from './ui';

const NAME = 'pointcloud';
const UNDO = 'ControlOrMeta+z';

type Module = { id: string; module: string; params?: Record<string, unknown> };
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
