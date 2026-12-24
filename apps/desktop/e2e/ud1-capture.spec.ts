// UD1 (proposal branch, not for merging): pictures of the header, the Inspector, the dock and the
// whole editor with the current look and with each variant's CSS (e2e/ud1/<place>-<a|b>.css) added to
// the page. One app, one temp copy of the bundled sample, one window size per picture, scale 2.
// Output: $UD1_OUT/<shot>-<current|a|b>.png and measures.json.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { legacyVfxLaneEntity } from '../../../packages/scene/src/vfx-instances';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import type { Hook } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { menuShowPanel, toLayout, waitDockForWidth } from './ui';

const OUT = process.env['UD1_OUT'] ?? join(tmpdir(), 'ud1');
const css = (name: string) => readFileSync(join(import.meta.dirname, 'ud1', `${name}.css`), 'utf8');
const LOOKS = ['current', 'a', 'b'] as const;
type Look = (typeof LOOKS)[number];
const FREEZE =
  '*, *::before, *::after { transition: none !important; animation: none !important; }';

/** Replaces the variant CSS of the page (`names` empty = the current look). */
async function setCss(p: Page, names: string[]): Promise<void> {
  await p.evaluate(
    (text) => {
      let el = document.getElementById('ud1') as HTMLStyleElement | null;
      if (!el)
        document.head.append((el = Object.assign(document.createElement('style'), { id: 'ud1' })));
      el.textContent = text;
    },
    [FREEZE, ...names.map(css)].join('\n'),
  );
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function setSize(hook: Hook, w: number, h: number): Promise<void> {
  await hook.app.evaluate(
    ({ BrowserWindow }, s) => {
      BrowserWindow.getAllWindows()
        .find((x) => x.webContents.getURL().includes('role=editor'))!
        .setContentSize(s.w, s.h);
    },
    { w, h },
  );
  await expect.poll(() => hook.editor.evaluate(() => [innerWidth, innerHeight])).toEqual([w, h]);
  await waitDockForWidth(hook.editor);
}

const measure = (p: Page) =>
  p.evaluate(() => {
    const h = (sel: string) => document.querySelector(sel)?.getBoundingClientRect().height ?? null;
    const box = (e: Element) => {
      const r = e.getBoundingClientRect();
      return { w: Math.round(r.width * 10) / 10, h: r.height, y: r.y };
    };
    const header = document.querySelector('[data-testid="header"]')!;
    const cut = [...header.querySelectorAll<HTMLElement>('.rr-truncate, .rr-tab, .rr-chip')]
      .filter((e) => !e.closest('[aria-hidden="true"]') && e.scrollWidth > e.clientWidth)
      .map((e) => `${e.textContent} ${e.clientWidth}/${e.scrollWidth}`);
    const insp = document.querySelector('[data-slot="inspector"]');
    const host = insp?.closest('[data-panel]');
    const hb = host?.getBoundingClientRect();
    const rows = insp ? [...insp.querySelectorAll('.rr-field')] : [];
    const visible = rows.filter((r) => {
      const b = r.getBoundingClientRect();
      return hb && b.height > 0 && b.top >= hb.top && b.bottom <= hb.bottom + 0.5;
    });
    return {
      header: h('[data-testid="header"]'),
      headerOverflow: header.scrollWidth > header.clientWidth,
      cut,
      dockTabs: h('.dv-tabs-and-actions-container'),
      dockTab: h('.dv-tab'),
      code: h('[data-panel="code"]'),
      inspectorHost: hb?.height ?? null,
      inspectorContent: insp
        ? [...insp.children].reduce((a, c) => a + c.getBoundingClientRect().height, 0)
        : null,
      rowsVisible: visible.length,
      rowsTotal: rows.filter((r) => r.getBoundingClientRect().height > 0).length,
      rowBoxes: visible.slice(0, 12).map(box),
    };
  });

test('UD1 captures', async () => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-ud1-')));
  const { app, client, dir } = await launchApiApp({ sketchRoot });
  const all: Record<string, unknown> = {};
  try {
    const { hook } = app;
    const { editor, page } = hook;
    await toLayout(editor, 'production');
    await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [legacyVfxLaneEntity('e-ud1', 'freeParticles', 'Particles')] }],
      label: 'ud1',
    });
    const cdp = await editor.context().newCDPSession(editor);
    let now = { w: 1440, h: 900 };
    const metrics = (width: number, height: number) =>
      cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 2,
        mobile: false,
      });
    const size = async (w: number, h: number) => {
      now = { w, h };
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await setSize(hook, w, h);
      await metrics(w, h);
      await editor.waitForTimeout(400);
    };
    const shot = async (name: string, look: Look, names: string[], clip?: string) => {
      await setCss(editor, names);
      // the dock places its panels on a resize only: one px up and back lays it out with the new CSS
      await metrics(now.w, now.h + 1);
      await editor.waitForTimeout(150);
      await metrics(now.w, now.h);
      await editor.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await editor.mouse.move(now.w / 2, now.h - 2);
      await editor.waitForTimeout(1500); // the tab strips' scrollbars show for a moment after a resize
      const path = join(OUT, `${name}-${look}.png`);
      if (clip) await editor.locator(clip).first().screenshot({ path, scale: 'device' });
      else await editor.screenshot({ path, scale: 'device' });
      all[`${name}-${look}`] = await measure(editor);
    };
    const variants = (place: string, look: Look) =>
      look === 'current' ? [] : [`${place}-${look}`];

    await size(1440, 900);
    await menuShowPanel(hook, 'hierarchy');
    await editor.locator('[data-testid^="hierarchy-row-"]', { hasText: 'Post Process' }).click();
    await menuShowPanel(hook, 'inspector');
    await expect(editor.locator('[data-slot="inspector"]')).toBeVisible();
    // the room of the macOS window buttons is part of the real header's width (none in background mode)
    await editor.evaluate(() => (document.documentElement.dataset['titlebar'] = 'mac'));
    for (const l of LOOKS) await shot('whole-dock-only', l, variants('dock', l));
    for (const l of LOOKS)
      await shot('whole', l, l === 'current' ? [] : [`header-${l}`, `inspector-${l}`, `dock-${l}`]);
    for (const w of [1440, 1000, 760]) {
      await size(w, 900);
      for (const l of LOOKS)
        await shot(`header-${w}`, l, variants('header', l), '[data-testid="header"]');
    }
    // a window tall enough that the Inspector itself is 900 px high
    await setCss(editor, []);
    await size(1440, 1000);
    // the Particles rows with their live values need the output's stage 3 view; it draws a frame over
    // the editor, so only the Inspector's own pictures are taken with it on
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await menuShowPanel(hook, 'hierarchy');
    await editor.getByTestId('hierarchy-row-e-ud1').click();
    await menuShowPanel(hook, 'inspector');
    await expect(editor.getByTestId('inspector-particles-live')).toBeVisible({ timeout: 30_000 });
    const host = await editor.evaluate(
      () =>
        document
          .querySelector('[data-slot="inspector"]')!
          .closest('[data-panel]')!
          .getBoundingClientRect().height,
    );
    await size(1440, Math.round(1000 + 900 - host));
    for (const l of LOOKS)
      await shot('inspector', l, variants('inspector', l), '[data-panel="inspector"]');
    // the entity with the most rows: how many of them a 900 px high Inspector shows
    await setCss(editor, []);
    await menuShowPanel(hook, 'hierarchy');
    await editor.locator('[data-testid^="hierarchy-row-"]', { hasText: 'Post Process' }).click();
    for (const l of LOOKS)
      await shot('inspector-post', l, variants('inspector', l), '[data-panel="inspector"]');
  } finally {
    writeFileSync(join(OUT, 'measures.json'), JSON.stringify(all, null, 1));
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
