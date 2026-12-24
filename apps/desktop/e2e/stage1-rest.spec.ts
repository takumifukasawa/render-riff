// S1H: the stage-1 view rests while the stage-3 view covers it. Its run count stands still; on
// closing, the first frame anyone can see is a new picture: not the one from before the opening,
// not black after a resize, not the old feedback of a pass that reads `prev`.
import type { Page } from '@playwright/test';
import { expect, test, type Hook } from './fixtures';
import { postWgsl } from './post-wgsl';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';

/** One animation frame of the output page, read after the host drew it and before it is painted. */
type Sample = {
  /** The stage-3 container is over the stage-1 canvas. */
  covered: boolean;
  /** Runs of the stage-1 view so far. */
  runs: number;
  /** RGB at the middle of the stage-1 canvas (only while it is visible). */
  rgb: number[] | null;
};

const viewFrames = (page: Page) =>
  page.evaluate(() => {
    const v = window.__renderRiffTest!.graph.stats().viewFrames;
    return { stage1: v['stage1'] ?? 0, game: v['game'] ?? 0 };
  });

/**
 * Sample every animation frame until `stop`. The host asked for its next frame before this did, so
 * it runs first in each one; it starts its loop anew after a device loss: start sampling after that.
 */
const startSampling = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.querySelector('canvas')!; // the stage-1 canvas comes first
    const c2 = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
    const samples: Sample[] = [];
    const w = window as unknown as { __rest: { samples: Sample[]; on: boolean } };
    w.__rest = { samples, on: true };
    const frame = () => {
      if (!w.__rest.on) return;
      requestAnimationFrame(frame);
      const covered = document.querySelector('[data-slot="stage3-output"]') !== null;
      let rgb: number[] | null = null;
      if (!covered) {
        c2.clearRect(0, 0, 1, 1);
        c2.drawImage(canvas, canvas.width >> 1, canvas.height >> 1, 1, 1, 0, 0, 1, 1);
        rgb = [...c2.getImageData(0, 0, 1, 1).data].slice(0, 3);
      }
      const runs = window.__renderRiffTest!.graph.stats().viewFrames['stage1'] ?? 0;
      samples.push({ covered, runs, rgb });
    };
    requestAnimationFrame(frame);
  });
const stopSampling = (page: Page): Promise<Sample[]> =>
  page.evaluate(() => {
    const { __rest } = window as unknown as { __rest: { samples: Sample[]; on: boolean } };
    __rest.on = false;
    return __rest.samples;
  });

const resizeOutput = (hook: Hook, by: number) =>
  hook.app.evaluate(({ BrowserWindow }, d) => {
    const win = BrowserWindow.getAllWindows().find(
      (w) => !w.webContents.getURL().includes('role=editor'),
    )!;
    const [w, h] = win.getContentSize() as [number, number];
    win.setContentSize(w + d, h + d);
  }, by);

const CONSTANT = postWgsl('r = vec3f(p(0u), p(1u), p(2u));');
const HOLD = postWgsl('r = prev(uv);');
const add = (page: Page, id: string, priority: number, wgsl: string, params?: number[]) =>
  page.evaluate((s) => window.__renderRiffTest!.graph.addPostPass(s), {
    id,
    point: 'final' as const,
    priority,
    wgsl,
    ...(params ? { params } : { prev: true }),
  });
const RED = [255, 0, 0];
const GREEN = [0, 255, 0];

for (const loss of [false, true])
  test(`stage 3 open: the stage-1 view does not run; closed, its first visible frame is new${loss ? ' (device lost meanwhile)' : ''}`, async ({
    hook,
  }) => {
    const { page, editor } = hook;
    const toggle = () => editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    let resized = 0;
    let open = false;
    try {
      // red, and a pass that shows its first input for as long as its history lives
      await add(page, 'red', 0, CONSTANT, [1, 0, 0]);
      await add(page, 'hold', 2, HOLD);
      await hook.waitFrames(5);
      await startSampling(page);
      await hook.waitFrames(5);
      await toggle();
      open = true;
      await expect
        .poll(async () => (await viewFrames(page)).game, { timeout: 30_000 })
        .toBeGreaterThan(5);
      // opening: the old picture until it is covered
      const opening = await stopSampling(page);
      const covered = opening.findIndex((x) => x.covered);
      expect(covered).toBeGreaterThan(0);
      for (const x of opening.slice(0, covered)) expect(x.rgb).toEqual(RED);
      expect(opening.slice(covered).every((x) => x.covered)).toBe(true);

      const a = await viewFrames(page);
      const frames = (await hook.stats()).frames;
      await expect
        .poll(async () => (await viewFrames(page)).game, { timeout: 30_000 })
        .toBeGreaterThan(a.game + 30);
      expect((await viewFrames(page)).stage1).toBe(a.stage1);
      expect((await hook.stats()).frames).toBeGreaterThan(frames); // the HUD's count goes on

      // what stage 1 shows changes meanwhile, and so does the window
      await add(page, 'green', 1, CONSTANT, [0, 1, 0]);
      await resizeOutput(hook, 40);
      resized = 40;
      if (loss) {
        const count = () =>
          page.evaluate(() => window.__renderRiffTest!.graph.stats().recovery.count);
        const was = await count();
        await page.evaluate(() => window.__renderRiffTest!.graph.failure.loseDevice());
        await expect.poll(count, { timeout: 30_000 }).toBe(was + 1);
      }
      const b = await viewFrames(page);
      await expect
        .poll(async () => (await viewFrames(page)).game, { timeout: 30_000 })
        .toBeGreaterThan(b.game + 10);
      expect((await viewFrames(page)).stage1).toBe(a.stage1);

      await startSampling(page);
      await hook.waitFrames(5);
      await toggle();
      open = false;
      await expect
        .poll(async () => (await viewFrames(page)).stage1, { timeout: 30_000 })
        .toBeGreaterThan(a.stage1 + 10);
      // closing: the new picture from the first frame on
      const s = await stopSampling(page);
      const last = s.map((x) => x.covered).lastIndexOf(true);
      expect(last).toBeGreaterThanOrEqual(0);
      expect(s.length).toBeGreaterThan(last + 5);
      console.log(`[rest] loss=${loss} ${JSON.stringify(s.slice(last, last + 3))}`);
      for (const x of s.slice(last + 1)) expect(x.rgb).toEqual(GREEN);
      expect(s[last + 1]!.runs).toBeGreaterThan(a.stage1);
      const sizes = await page.evaluate(() => {
        const c = document.querySelector('canvas')!;
        return [c.width, Math.floor(c.clientWidth * devicePixelRatio)];
      });
      expect(sizes[0]).toBe(sizes[1]);
    } finally {
      // the app is shared: leave it as it was
      if (open) await toggle();
      if (resized) await resizeOutput(hook, -resized);
      await page.evaluate(() => window.__renderRiffTest!.graph.removePostPasses());
      await expect
        .poll(() =>
          page.evaluate(() => window.__renderRiffTest!.graph.json()!.views.map((v) => v.name)),
        )
        .toEqual(['stage1']);
    }
  });
