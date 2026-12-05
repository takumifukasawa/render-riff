// RS01: the Scene view picture keeps its frame's aspect while the tab is resized. The client
// debounces the size it reports to the output (120 ms), so for a few frames the shown frame has the
// old size; the canvas is placed at that frame's aspect (letterboxed, never stretched) and input
// reads the same rect. Sampled on every animation frame across a window resize, then after it
// settles (the frame has the tab's new aspect).
import type { Page } from '@playwright/test';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import { expect, launchApp, test, type Hook } from './fixtures';
import { activateTab, toLayout, waitDockForWidth } from './ui';

declare global {
  interface Window {
    __rs01Fit?: { maxErr: number; samples: number; stop: boolean };
  }
}

const editorStats = (p: Page) => p.evaluate(() => window.__renderRiffSceneTab!.stats());

/** |shown aspect - frame aspect| / frame aspect for the scene view canvas now. */
const aspectErr = (p: Page) =>
  p.evaluate(() => {
    const cv = document.querySelector<HTMLCanvasElement>('[data-testid="scene-view-canvas"]')!;
    const r = cv.getBoundingClientRect();
    const frame = cv.width / cv.height;
    return Math.abs(r.width / r.height - frame) / frame;
  });

async function setEditorSize(hook: Hook, size: { width: number; height: number }) {
  return hook.app.evaluate(({ BrowserWindow }, s) => {
    const win = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('role=editor'),
    )!;
    const [width, height] = win.getContentSize() as [number, number];
    win.setContentSize(s.width, s.height);
    return { width, height };
  }, size);
}

test('RS01: the scene view picture is not stretched while its tab is resized', async () => {
  test.setTimeout(180_000);
  const app = await launchApp();
  try {
    const h = app.hook;
    const { editor, page } = h;
    await toLayout(editor, 'production');
    await activateTab(editor, 'Scene view');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect
      .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), {
        timeout: 30_000,
      })
      .toBe('live');
    await expect.poll(async () => (await editorStats(editor)).received).toBeGreaterThan(5);
    expect(await aspectErr(editor)).toBeLessThan(0.01);
    const before = (await editorStats(editor)).size!;

    // sample every animation frame from just before the resize until it has settled
    await editor.evaluate(() => {
      const s = { maxErr: 0, samples: 0, stop: false };
      window.__rs01Fit = s;
      const cv = document.querySelector<HTMLCanvasElement>('[data-testid="scene-view-canvas"]')!;
      const tick = () => {
        if (s.stop) return;
        const r = cv.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          const frame = cv.width / cv.height;
          s.maxErr = Math.max(s.maxErr, Math.abs(r.width / r.height - frame) / frame);
          s.samples++;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const was = await setEditorSize(h, { width: 1500, height: 700 });
    await expect.poll(() => editor.evaluate(() => window.innerWidth)).toBe(1500);
    // right after the resize (inside the debounce): the old frame is shown at its own aspect
    expect(await aspectErr(editor)).toBeLessThan(0.01);
    await waitDockForWidth(editor);
    // settled: a frame of the new size arrives and fills the tab at its aspect
    await expect
      .poll(async () => (await editorStats(editor)).size, { timeout: 15_000 })
      .not.toEqual(before);
    await expect.poll(() => aspectErr(editor)).toBeLessThan(0.01);
    const fit = await editor.evaluate(() => {
      window.__rs01Fit!.stop = true;
      return window.__rs01Fit!;
    });
    console.log(`[rs01] samples ${fit.samples} max aspect error ${fit.maxErr.toFixed(4)}`);
    expect(fit.samples).toBeGreaterThan(5);
    expect(fit.maxErr).toBeLessThan(0.01);
    // after it settles the picture fills the tab in at least one direction (letterbox ends)
    const fill = await editor.evaluate(() => {
      const cv = document.querySelector<HTMLCanvasElement>('[data-testid="scene-view-canvas"]')!;
      const t = document.querySelector<HTMLElement>('[data-testid="scene-view"]')!;
      const r = cv.getBoundingClientRect();
      return Math.max(r.width / t.clientWidth, r.height / t.clientHeight);
    });
    expect(fill).toBeGreaterThan(0.98);
    await setEditorSize(h, was);
  } finally {
    await app.close();
  }
});
