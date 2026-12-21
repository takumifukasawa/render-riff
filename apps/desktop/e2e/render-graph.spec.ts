// F3-4 (f3-render-graph-view.md): the Render Graph panel shows the OUTPUT window's graph in the
// editor (`graph.describe` over the MessagePort, timings from `hud.tick`): Window > Panels >
// Render Graph opens it as a centre tab; its rows are the output graph's passes, its view bands the
// output's registered views, a pass the game view ran has a cell; clicking a pass shows its
// details. Describe runs only while the tab is shown: behind another tab the request count stops.
import { expect, test } from './fixtures';
import { activateTab, dockTab, menuShowPanel, toLayout } from './ui';

test('F3-4: Render Graph panel shows the output graph, describe stops when hidden', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor, page } = hook;
  const outputPasses = async () =>
    (await page.evaluate(() => window.__renderRiffTest!.graph.json()))?.passes.map((p) => p.name) ??
    [];
  await expect
    .poll(async () => (await outputPasses()).length, { timeout: 30_000 })
    .toBeGreaterThan(0);

  await toLayout(editor, 'production');
  await menuShowPanel(hook, 'render-graph');
  await expect(dockTab(editor, 'Render Graph')).toHaveClass(/dv-active-tab/);
  const panel = editor.locator('[data-slot="render-graph"]');
  await expect(panel).toBeVisible();
  const status = panel.getByTestId('render-graph-status');
  await expect(status).toHaveAttribute('data-status', 'ready', { timeout: 15_000 });

  // the rows are the output's passes, in graph order
  const rows = () =>
    panel
      .getByTestId('render-graph-pass')
      .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.pass ?? ''));
  await expect.poll(async () => (await rows()).join(',')).toBe((await outputPasses()).join(','));

  // the bands name the output's views; the game view ran some pass (a cell with state ran)
  const outViews = await page.evaluate(
    () => window.__renderRiffTest!.graph.json()?.views.map((v) => v.name) ?? [],
  );
  const bands = await panel
    .getByTestId('render-graph-view')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.view ?? ''));
  for (const v of outViews) expect(bands).toContain(v);
  await expect(
    panel.locator('[data-testid="render-graph-cell"][data-state="ran"]').first(),
  ).toBeVisible();

  // UIF1: the table's columns keep their widths while the GPU times update (a number, a dash and an
  // empty cell are one width): the header cells' widths are the same over 3 s of hud ticks
  const widths = () =>
    panel
      .locator('[data-testid="render-graph-table"] thead th')
      .evaluateAll((els) =>
        els.map((e) => Math.round(e.getBoundingClientRect().width * 100) / 100),
      );
  const w0 = await widths();
  expect(w0.length).toBeGreaterThan(3);
  for (let i = 0; i < 6; i++) {
    await editor.waitForTimeout(500);
    expect(await widths()).toEqual(w0);
  }

  // details of the first pass
  const first = (await rows())[0]!;
  await panel
    .locator(`[data-testid="render-graph-pass"][data-pass="${first}"] button.font-mono`)
    .click();
  await expect(panel.getByTestId('render-graph-details')).toHaveAttribute('data-pass', first);

  // 2 Hz while shown
  const describes = async () => Number(await status.getAttribute('data-describes'));
  const d0 = await describes();
  await expect.poll(describes, { timeout: 5_000 }).toBeGreaterThan(d0 + 1);

  // behind another tab of its group: no more requests. The hidden tab's DOM is detached, so the
  // count is read again right after showing it (+1 on show, at most +1 from a tick: <= 2; a 2 Hz
  // describe leaking while hidden would add 6 in the 3 s)
  const d1 = await describes();
  await activateTab(editor, 'Code');
  await editor.waitForTimeout(3_000);
  await activateTab(editor, 'Render Graph');
  expect(await describes()).toBeLessThanOrEqual(d1 + 2);

  // F3-5: "Frame Debugger" on a game view pass captures a frame and selects that pass there
  const link = panel.locator('[data-testid="render-graph-open-fd"]:not([disabled])').first();
  const linked = await link.getAttribute('data-pass');
  await link.click();
  const fd = editor.locator('[data-slot="frame-debugger"]');
  await expect(
    fd.locator(`[data-testid="frame-debugger-pass"][data-pass="${linked}"]`),
  ).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
});
