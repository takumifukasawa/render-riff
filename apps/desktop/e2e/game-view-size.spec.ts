// GV01 (decision 0020 + addendum 2026-12-05): the Game view tab's size menu and Scale slider are a
// preview only. The default (iPhone Camera) copies the output's frame (no second render); 16:9 /
// Free Aspect render the Main Camera a second time (graph view `game-tab`) at that aspect, while
// the output's own game view keeps its render size. 2x shows half the picture in each direction.
import type { Page } from '@playwright/test';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/game-view/game-tab-boot';
import { expect, launchApp, test } from './fixtures';
import { activateTab, toLayout } from './ui';

type ViewSize = { name: string; width: number; height: number };

const views = (page: Page): Promise<ViewSize[]> =>
  page.evaluate(() => {
    const j = window.__renderRiffTest!.graph.json() as unknown as {
      views: { name: string; renderSize: { width: number; height: number } }[];
    } | null;
    return (j?.views ?? []).map((v) => ({ name: v.name, ...v.renderSize }));
  });

const view = async (page: Page, name: string) => (await views(page)).find((v) => v.name === name);

/** The output page's own (attached) canvases: the preview's off-screen canvas is never attached. */
const outputCanvases = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('canvas')].map((c) => `${c.width}x${c.height}`),
  );

/** The shown picture's aspect and its rect relative to the tab. */
const picture = (editor: Page) =>
  editor.evaluate(() => {
    const cv = document.querySelector<HTMLCanvasElement>('[data-testid="game-view-canvas"]')!;
    const t = document.querySelector<HTMLElement>('[data-testid="game-view"]')!;
    const r = cv.getBoundingClientRect();
    const b = t.getBoundingClientRect();
    return {
      frame: { width: cv.width, height: cv.height },
      shown: r.width / r.height,
      rect: { left: r.left - b.left, top: r.top - b.top, width: r.width, height: r.height },
      tab: { width: b.width, height: b.height },
    };
  });

async function chooseSize(editor: Page, id: string) {
  await editor.getByTestId('game-view-size').click();
  await editor.getByTestId(`game-view-size-option-${id}`).click();
  await expect(editor.getByTestId('game-view')).toHaveAttribute('data-size', id);
}

test('GV01: Game view size menu renders a preview only; the output keeps its size; 2x = half the area', async () => {
  test.setTimeout(240_000);
  const app = await launchApp();
  try {
    const { editor, page } = app.hook;
    const outStats = () => page.evaluate(() => window.__renderRiffTest!.gameTab!.stats());
    const received = () => editor.evaluate(() => window.__renderRiffGameTab!.stats().received);
    await toLayout(editor, 'production');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await activateTab(editor, 'Game view');
    await expect(editor.getByTestId('game-view')).toHaveAttribute('data-status', 'live', {
      timeout: 30_000,
    });

    // default entry: no second render, the output's frame is copied
    await expect(editor.getByTestId('game-view')).toHaveAttribute('data-size', 'iphone');
    await expect.poll(async () => (await outStats()).open).toBe(true);
    expect(await outStats()).toMatchObject({ render: null, preview: false });
    await expect.poll(async () => (await view(page, 'game'))?.width ?? 0).toBeGreaterThan(1);
    expect(await view(page, 'game-tab')).toBeUndefined();
    const game = (await view(page, 'game'))!;
    const lit0 = await editor.evaluate(() => {
      const px = window.__renderRiffGameTab!.pixels(64, 36)!;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i]! + px[i + 1]! + px[i + 2]! > 30) n++;
      return n / (px.length / 4);
    });
    expect(lit0).toBeGreaterThan(0.005);
    const outCanvas = await outputCanvases(page);

    // 16:9: a second render at 16:9; the output's game view keeps its render size
    await chooseSize(editor, '16:9');
    await expect.poll(async () => (await outStats()).preview).toBe(true);
    await expect.poll(async () => (await view(page, 'game-tab')) !== undefined).toBe(true);
    const tab169 = (await view(page, 'game-tab'))!;
    expect(tab169.width / tab169.height).toBeCloseTo(16 / 9, 1);
    expect(await view(page, 'game')).toEqual(game);
    const r0 = await received();
    await expect.poll(received).toBeGreaterThan(r0 + 5);
    await expect
      .poll(async () => (await picture(editor)).frame.width / (await picture(editor)).frame.height)
      .toBeCloseTo(16 / 9, 1);
    expect((await picture(editor)).shown).toBeCloseTo(16 / 9, 1);

    // the preview draws the scene like the output's frame does (not black: the stage-3 scene is
    // dark; compare with the default entry's copy)
    const lit = await editor.evaluate(() => {
      const px = window.__renderRiffGameTab!.pixels(64, 36)!;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i]! + px[i + 1]! + px[i + 2]! > 30) n++;
      return n / (px.length / 4);
    });
    expect(lit).toBeGreaterThan(lit0 / 2);

    // Free Aspect: the tab's own aspect
    await chooseSize(editor, 'free');
    await expect
      .poll(
        async () => {
          const p = await picture(editor);
          return Math.abs(p.frame.width / p.frame.height - p.tab.width / p.tab.height);
        },
        { timeout: 15_000 },
      )
      .toBeLessThan(0.05);
    const pf = await picture(editor);
    expect(Math.abs(pf.shown - pf.tab.width / pf.tab.height)).toBeLessThan(0.05);
    expect(await view(page, 'game')).toEqual(game);
    // the output window's canvas is untouched
    expect(await outputCanvases(page)).toEqual(outCanvas);

    // Scale 2x: the picture is twice the fitted size, centred: half the area in each direction
    const fit = (await picture(editor)).rect;
    const slider = editor.getByTestId('game-view-scale').getByRole('spinbutton');
    await slider.focus();
    await slider.press('ArrowUp'); // 1x
    await slider.press('ArrowUp'); // 2x
    await expect(editor.getByTestId('game-view')).toHaveAttribute('data-scale', '2');
    const z = (await picture(editor)).rect;
    expect(z.width).toBeCloseTo(fit.width * 2, 0);
    expect(z.height).toBeCloseTo(fit.height * 2, 0);
    const visW = Math.min(z.left + z.width, pf.tab.width) - Math.max(z.left, 0);
    expect(visW / z.width).toBeCloseTo(0.5, 1);

    // back to the default entry: the second render goes away
    await slider.press('ArrowDown');
    await slider.press('ArrowDown');
    await chooseSize(editor, 'iphone');
    await expect.poll(async () => (await outStats()).preview).toBe(false);
    await expect.poll(async () => (await view(page, 'game-tab')) === undefined).toBe(true);
    // hidden while on another entry: released, and back when shown again
    await chooseSize(editor, '16:9');
    await expect.poll(async () => (await outStats()).preview).toBe(true);
    await activateTab(editor, 'Code');
    await expect.poll(async () => (await outStats()).preview).toBe(false);
    await expect.poll(async () => (await view(page, 'game-tab')) === undefined).toBe(true);
    await activateTab(editor, 'Game view');
    await expect.poll(async () => (await outStats()).preview).toBe(true);
    await chooseSize(editor, 'iphone');
  } finally {
    await app.close();
  }
});
