// F303: the VFX HUD controls the lanes. Toggle the PointCloud lane from the HUD (real clicks)
// while a fake iPhone streams frames: its alive count rises; the slider and the MIDI-driven
// param are the same value. The stage-3 view is opened with the stage-3 toggle key and closed again.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, connect as netConnect } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import { expect, test } from './fixtures';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => res(port));
    });
  });
}

async function startSender(): Promise<{ port: number; proc: ChildProcess }> {
  const port = await freePort();
  const proc = spawn(
    process.execPath,
    [join(repoRoot, 'scripts/fake-sender.mjs'), '--port', String(port), '--no-bonjour', '--quiet'],
    { cwd: repoRoot, stdio: 'ignore' },
  );
  const deadline = Date.now() + 40_000;
  for (;;) {
    const ok = await new Promise<boolean>((res) => {
      const c = netConnect(port, '127.0.0.1');
      c.once('connect', () => (c.destroy(), res(true)));
      c.once('error', () => res(false));
    });
    if (ok) return { port, proc };
    if (Date.now() > deadline) throw new Error('fake sender did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
}

type LaneStat = { id: string; throttle: number; alive: number | null };
const stats = (page: import('@playwright/test').Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { __renderRiffVfx: { stats(): LaneStat[] } }
      ).__renderRiffVfx.stats() as LaneStat[],
  );

test('toggle a lane from the HUD: alive count rises; slider = the shared throttle param', async ({
  hook,
}) => {
  const { page, editor } = hook;
  const sender = await startSender();
  const layout = () => editor.locator('[data-layout]').getAttribute('data-layout');
  try {
    await page.evaluate(
      (p) => window.api!.capture.connect({ kind: 'tcp', host: '127.0.0.1', port: p }),
      sender.port,
    );
    // T315: the HUD sits above the editor, so it is clickable in the OVERLAY layout (Playwright
    // clicks fail when another element covers the target). Cmd/Ctrl+Shift+L switches layouts.
    if ((await layout()) !== 'overlay') await editor.keyboard.press('Control+Shift+L');
    await expect.poll(layout).toBe('overlay');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    const hud = editor.getByTestId('vfx-hud');
    await expect(hud).toBeVisible({ timeout: 30_000 });
    // One row per lane, the free-particles lane and the field.
    for (const id of [
      'pointcloud',
      'voxels',
      'trails',
      'pointcloudAvoid',
      'free-particles',
      'field',
    ])
      await expect(editor.getByTestId(`vfx-row-${id}`)).toBeVisible();

    // T319: the free-particles row has an explicit re-anchor action; the cloud sits 1.5 m in front
    // of the phone (or the free camera), never at a non-finite place.
    const reanchor = editor.getByTestId('free-reanchor');
    await expect(reanchor).toBeVisible();
    await reanchor.click();
    const off = await page.evaluate(() => window.__renderRiffStage3!.freeOffset());
    expect(off.every((v) => Number.isFinite(v))).toBe(true);
    expect(Math.hypot(...off)).toBeGreaterThan(0.1);

    // The status block is above the editor too; its hint folds away.
    const hint = editor.getByTestId('stage3-hint');
    await expect(hint).toHaveCount(0);
    await editor.getByTestId('stage3-hint-toggle').click();
    await expect(hint).toBeVisible();
    await editor.getByTestId('stage3-hint-toggle').click();
    await expect(hint).toHaveCount(0);

    const toggle = editor.getByTestId('lane-toggle-pointcloud');
    const slider = editor.getByTestId('lane-throttle-pointcloud');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect((await stats(page)).find((s) => s.id === 'pointcloud')?.alive ?? 0).toBe(0);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => (await stats(page)).find((s) => s.id === 'pointcloud')?.alive ?? 0, {
        timeout: 45_000,
      })
      .toBeGreaterThan(0);
    await expect(slider).toHaveValue('1');

    // The slider writes the same param (a MIDI knob would write it too: last writer wins).
    await slider.fill('0.5');
    await expect
      .poll(async () => (await stats(page)).find((s) => s.id === 'pointcloud')?.throttle)
      .toBe(0.5);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect
      .poll(async () => (await stats(page)).find((s) => s.id === 'pointcloud')?.throttle)
      .toBe(0);
  } finally {
    await page.evaluate(() => window.api!.capture.disconnect().catch(() => undefined));
    sender.proc.kill();
    if ((await layout()) !== 'overlay') await editor.keyboard.press('Control+Shift+L');
    if ((await editor.locator('[data-slot="stage3"]').count()) > 0)
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await expect(editor.locator('[data-slot="stage3"]')).toHaveCount(0);
  }
});
