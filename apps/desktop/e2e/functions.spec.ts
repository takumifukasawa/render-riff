// T309: the editor switches between editable functions (stage-1 acceleration = the free-particles
// lane, and the PointCloud lane's `update`). Real keyboard / tab input (U05: function tabs above the
// code editor, the ones that do not fit in a "More" menu) against the built app;
// each function applies on its own and keeps its unsaved edits across switches. The stage-3 view is
// opened (STAGE3_TOGGLE key) so the lane has a GPU; sketch files (in the temp root) are reset afterwards.
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BASE_GLSL, FAST_GLSL, expect, test } from './fixtures';
import {
  DEFAULT_FULL_PASS_GLSL,
  DEFAULT_GRADE_GLSL,
  DEFAULT_SURFACE_GLSL,
} from '@render-riff/render-graph/standard';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type { Page } from '@playwright/test';

const FREE = 'free-particles.acceleration';
const LANE = 'vfx.pointcloud.update';
const FIELD = 'field.fieldUpdate';
// Files under the e2e temp sketch root (hook.sketchRoot), set per test.
let freeFile = '';
let laneFile = '';
let fieldFile = '';

const LANE_EDIT = `// e2e lane edit
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    return vec3(0.0, 1.0, 0.0);
}
`;
const LANE_BROKEN = LANE_EDIT.replace('vec3(0.0, 1.0, 0.0)', 'nope');

test.describe.configure({ mode: 'serial' });

/** The More menu of the function tabs (null when every tab fits). */
async function openMore(page: Page) {
  const more = page.locator('[data-slot="function-tabs-more"]');
  if ((await more.count()) === 0) return null;
  await more.click();
  const menu = page.getByRole('menu', { name: 'More functions' });
  await expect(menu).toBeVisible();
  return menu;
}

/** Labels of every function tab, including those in the More menu. */
async function functionLabels(page: Page): Promise<string[]> {
  const tabs = page.getByRole('tablist', { name: 'Editable functions' }).getByRole('tab');
  const labels = await tabs.allTextContents();
  const menu = await openMore(page);
  if (menu) {
    labels.push(...(await menu.getByRole('menuitem').allTextContents()));
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  }
  return labels;
}

/** Click a function's tab (or its More menu item when the tab does not fit). */
async function selectFunctionTab(page: Page, id: string): Promise<void> {
  const tab = page.locator(`[role="tab"][data-function-id="${id}"]`);
  if ((await tab.count()) > 0) await tab.click();
  else await (await openMore(page))!.locator(`[data-function-id="${id}"]`).click();
  await expect(page.locator(`[role="tab"][data-function-id="${id}"]`)).toHaveAttribute(
    'aria-selected',
    'true',
  );
}

let freeOriginal = '';
let laneOriginal: string | null = null;
let fieldOriginal: string | null = null;
test.beforeEach(async ({ hook }) => {
  freeFile = join(hook.sketchRoot, 'default/acceleration.glsl');
  laneFile = join(hook.sketchRoot, 'vfx-pointcloud/update.glsl');
  fieldFile = join(hook.sketchRoot, 'field/fieldUpdate.glsl');
  freeOriginal = await readFile(freeFile, 'utf8');
  laneOriginal = await readFile(laneFile, 'utf8').catch(() => null);
  fieldOriginal = await readFile(fieldFile, 'utf8').catch(() => null);
  expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
  await hook.waitFrames(5);
});
test.afterEach(async ({ hook }) => {
  await hook.editor.evaluate((id) => window.__renderRiffTest!.functions!.select(id), FREE);
  // Leave the stage-3 view closed whatever happened (it would load the GPU for later specs).
  const stage3 = hook.editor.locator('[data-slot="stage3"]');
  if ((await stage3.count()) > 0) await hook.editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await expect(stage3).toHaveCount(0);
  await writeFile(freeFile, freeOriginal);
  if (laneOriginal === null) await rm(laneFile, { force: true });
  else await writeFile(laneFile, laneOriginal);
  if (fieldOriginal === null) await rm(fieldFile, { force: true });
  else await writeFile(fieldFile, fieldOriginal);
});

test('the function tabs list the stage-1 function and every lane update', async ({ hook }) => {
  const list = await hook.editor.evaluate(() => window.__renderRiffTest!.functions!.list());
  expect(list.map((f) => f.id)).toEqual(expect.arrayContaining([FREE, LANE]));
  const options = await functionLabels(hook.editor);
  expect(options.join('|')).toContain('Free particles');
  expect(options.join('|')).toContain('update');
});

test('switch between the free-particles acceleration and a lane update; both apply, edits are kept', async ({
  hook,
}) => {
  const { page: output, editor: page } = hook;
  const fns = () => ({
    active: () => page.evaluate(() => window.__renderRiffTest!.functions!.active()),
    dirty: () => page.evaluate(() => window.__renderRiffTest!.functions!.dirty()),
    diags: (id: string) =>
      page.evaluate((i) => window.__renderRiffTest!.functions!.diagnostics(i).length, id),
  });
  const f = fns();
  const editor = page.locator('.cm-content');
  // Focus the code on its first line: the stage-3 HUD lies over the lower part of the code, and the
  // centre of a short text lands on it when the error strip (V01: also naming other failing
  // functions) takes a row from the stage.
  const focusEditor = () => editor.locator('.cm-line').first().click();
  // Dev hook of the VFX layer (stage3/vfx/dev.ts), installed with the test hooks.
  // G2a: the lanes have no update pipeline any more; "ready" = the first lane has its GPU state.
  const laneRev = () =>
    output.evaluate(
      () =>
        (
          window as unknown as {
            __renderRiffVfx: { stats(): { alive: number | null }[] };
          }
        ).__renderRiffVfx.stats()[0]?.alive ?? null,
    );

  // Open the stage-3 view: the PointCloud lane needs its GPU to build a pipeline.
  await page.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await expect.poll(laneRev, { timeout: 30_000 }).not.toBeNull();

  // Unsaved edit in the stage-1 function (not applied, not saved).
  await focusEditor();
  await page.keyboard.press('Meta+a');
  await page.keyboard.insertText(FAST_GLSL);
  await expect.poll(f.dirty).toEqual([FREE]);

  // Switch to the lane: its own file text, the stage-1 edit stays parked.
  await selectFunctionTab(page, LANE);
  await expect.poll(f.active).toBe(LANE);
  await expect(editor).toContainText('vec3 update(', { timeout: 10_000 });
  await expect(editor).not.toContainText('* 4.0');
  expect(await f.dirty()).toEqual([FREE]);

  // Apply an edit to the lane: G2a: the lane update no longer runs (custom module files replace
  // it; G2a-2 lists them here): the apply answers with a diagnostic, the text stays.
  await focusEditor();
  await page.keyboard.press('Meta+a');
  await page.keyboard.insertText(LANE_EDIT);
  await page.keyboard.press('Meta+Enter');
  await expect.poll(() => f.diags(LANE), { timeout: 20_000 }).toBeGreaterThan(0);
  expect(await f.dirty()).toEqual([FREE, LANE]);

  // A broken lane edit: diagnostics belong to the lane, the last good pipeline keeps running.
  await page.keyboard.press('Meta+a');
  await page.keyboard.insertText(LANE_BROKEN);
  await page.keyboard.press('Meta+Enter');
  await expect.poll(() => f.diags(LANE), { timeout: 20_000 }).toBeGreaterThan(0);
  // U08: the error is on the fixed error line; its details open on demand
  await expect(page.getByTestId('error-strip')).toBeVisible();
  await page.getByTestId('error-strip-details').click();
  await expect(page.getByRole('list', { name: 'Diagnostics' })).toBeVisible();
  await page.getByTestId('error-strip-details').click();

  // Back to the stage-1 function: unsaved edit restored, no lane diagnostics shown, apply works.
  await selectFunctionTab(page, FREE);
  await expect(editor).toContainText('* 4.0', { timeout: 10_000 });
  await expect(page.getByRole('list', { name: 'Diagnostics' })).toHaveCount(0);
  await expect(page.getByTestId('error-strip')).toHaveCount(0);
  const revBefore = (await hook.stats()).computeRevision;
  await focusEditor();
  await page.keyboard.press('Meta+Enter');
  await expect
    .poll(async () => (await hook.stats()).computeRevision, { timeout: 20_000 })
    .not.toBe(revBefore);
  expect(await f.diags(FREE)).toBe(0);

  // The lane's error is still there when switching back to it, with its text.
  await selectFunctionTab(page, LANE);
  await expect(editor).toContainText('nope', { timeout: 10_000 });
  // U08: the lane's error is back on the error line (details on demand)
  await expect(page.getByTestId('error-strip')).toBeVisible();
  await page.getByTestId('error-strip-details').click();
  await expect(page.getByRole('list', { name: 'Diagnostics' })).toBeVisible();
  await page.getByTestId('error-strip-details').click();

  // Cmd/Ctrl+Shift+F cycles back to the next function (wraps to the first).
  const order = await page.evaluate(() =>
    window.__renderRiffTest!.functions!.list().map((x) => x.id),
  );
  await page.keyboard.press('Meta+Shift+F');
  await expect.poll(f.active).toBe(order[(order.indexOf(LANE) + 1) % order.length]);
  // V02: Ctrl+Tab / Ctrl+Shift+Tab (decision 0013's proposed keys) do the same
  await page.keyboard.press('Control+Tab');
  await expect.poll(f.active).toBe(order[(order.indexOf(LANE) + 2) % order.length]);
  await page.keyboard.press('Control+Shift+Tab');
  await expect.poll(f.active).toBe(order[(order.indexOf(LANE) + 1) % order.length]);

  await page.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT); // close the stage-3 view again
});

// Every registered function lists in the function tabs and applies by itself (log evidence: one line per
// function with its status), the stage-1 acceleration, each lane's update and the field's update.
test('every editable function applies: free-particles, each lane update, field fieldUpdate', async ({
  hook,
}) => {
  const { page: output, editor: page } = hook;
  await page.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  const hasField = () =>
    output.evaluate(() =>
      Boolean((window as unknown as { __renderRiffField?: unknown }).__renderRiffField),
    );
  await expect.poll(hasField, { timeout: 30_000 }).toBe(true);
  const list = await page.evaluate(() => window.__renderRiffTest!.functions!.list());
  const ids = list.map((f) => f.id);
  expect(ids).toEqual(expect.arrayContaining([FREE, FIELD]));
  expect(ids.filter((i) => i.startsWith('vfx.') && i.endsWith('.update')).length).toBeGreaterThan(
    0,
  );
  const options = await functionLabels(hook.editor);
  expect(options.join('|')).toContain('fieldUpdate');

  const fieldRev = () =>
    output.evaluate(
      () =>
        (
          window as unknown as {
            __renderRiffField: { stats(): { updateRevision: number | null } };
          }
        ).__renderRiffField.stats().updateRevision,
    );
  await expect.poll(fieldRev, { timeout: 30_000 }).not.toBeNull();
  const fieldBefore = await fieldRev();

  // A known-valid text per function kind (the sessions of earlier tests may hold broken drafts).
  const fieldText = await readFile(fieldFile, 'utf8');
  const textFor = (id: string) =>
    id === FREE
      ? BASE_GLSL
      : id === FIELD
        ? fieldText
        : id === 'post.grade'
          ? DEFAULT_GRADE_GLSL
          : id === 'post.fullpass'
            ? DEFAULT_FULL_PASS_GLSL
            : id === 'scene.surface'
              ? DEFAULT_SURFACE_GLSL
              : LANE_EDIT;
  for (const id of ids) {
    // Lanes / field attach their GPU asynchronously: `queued` = not running yet, retry.
    let r = { status: '', diagnostics: null as number | null };
    await expect
      .poll(
        async () => {
          r = await page.evaluate(
            async ([i, t]) => window.__renderRiffTest!.functions!.apply(i!, t!),
            [id, textFor(id)] as const,
          );
          return r.status === 'queued' ? 'queued' : 'done';
        },
        { timeout: 30_000, intervals: [500] },
      )
      .toBe('done');
    console.info(`[e2e-functions] ${id}: ${r.status} diagnostics=${r.diagnostics}`);
    // G2a: a lane update no longer runs (its apply says so); G2a-2 replaces it with module files
    const lane = id.startsWith('vfx.') && id.endsWith('.update');
    expect(r.status).toBe(lane ? 'compile-failed' : 'applied');
  }
  expect(await fieldRev()).not.toBe(fieldBefore);

  await page.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
});
