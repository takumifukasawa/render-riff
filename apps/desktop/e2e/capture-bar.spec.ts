// V03 (review M5, decision 0013): the capture bar's controls have a visible edge (a border >= 3:1
// against the bar) in both layouts, and are >= 18 px high in Show (K1: one 18 px height; was 32). Before V03 they were dark grey
// fills (1.23:1) about 20 px high.
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { activateTab, toLayout, uiLayout } from './ui';

const bar = (p: Page) => p.locator('[data-slot="capture-controls"]');
/** U08: the clip playback moved from the bar into the Source panel. */
const source = (p: Page) => p.locator('[data-slot="source-panel"]');

/** Each visible control of the bar (or `root`): its border contrast against it and its height. */
function measure(p: Page, root: Locator = bar(p)) {
  return root.evaluate((root) => {
    const rgb = (s: string): [number, number, number] | null => {
      const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(s);
      if (!m || (m[4] !== undefined && Number(m[4]) < 1)) return null;
      return [Number(m[1]), Number(m[2]), Number(m[3])];
    };
    const lum = (c: [number, number, number]) => {
      const l = c.map((v) => {
        const x = v / 255;
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!;
    };
    const ratio = (a: [number, number, number], b: [number, number, number]) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi! + 0.05) / (lo! + 0.05);
    };
    const barBg = rgb(getComputedStyle(root).backgroundColor);
    const out: { name: string; border: number | null; height: number }[] = [];
    for (const el of root.querySelectorAll<HTMLElement>(
      'button:not([role="checkbox"]), select, input[type="range"]',
    )) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(el);
      const color = rgb(cs.borderTopColor);
      const border =
        parseFloat(cs.borderTopWidth) >= 1 && color && barBg ? ratio(color, barBg) : null;
      const name = el.dataset['slot'] ?? el.getAttribute('aria-label') ?? el.textContent ?? '';
      out.push({ name: `${el.tagName.toLowerCase()} ${name.trim()}`, border, height: r.height });
    }
    return out;
  });
}

test('capture bar buttons and the clip select have a >= 3:1 border (both layouts)', async ({
  hook,
}) => {
  const { editor } = hook;
  const was = (await uiLayout(editor)) as 'show' | 'production';
  try {
    for (const layout of ['production', 'show'] as const) {
      await toLayout(editor, layout);
      await expect(bar(editor)).toBeVisible();
      const controls = (await measure(editor)).filter((c) => !c.name.startsWith('input'));
      // Production: conn, Record (U08: the clip select / Play / Stop / Pause are in the Source
      // panel, checked below); Show (V02): only Record / Stop rec
      expect(controls.length, layout).toBeGreaterThanOrEqual(layout === 'production' ? 2 : 1);
      const bad = controls.filter((c) => c.border === null || c.border < 3);
      expect(bad, layout).toEqual([]);
    }
  } finally {
    await toLayout(editor, was);
  }
});

test('capture bar targets are the 18 px control height in both layouts (K1)', async ({ hook }) => {
  const { editor } = hook;
  const was = (await uiLayout(editor)) as 'show' | 'production';
  try {
    await toLayout(editor, 'show');
    await expect(bar(editor)).toBeVisible();
    const show = await measure(editor);
    expect(show.length).toBeGreaterThanOrEqual(1); // V02: Show keeps only Record / Stop rec
    // K1 (decision 0013 amendment, user 2026-12-20): every control is 18 px in every layout
    expect(show.filter((c) => c.height < 18)).toEqual([]);
    await toLayout(editor, 'production');
    const prod = await measure(editor);
    expect(prod.filter((c) => !c.name.startsWith('input') && c.height < 18)).toEqual([]);
  } finally {
    await toLayout(editor, was);
  }
});

test('U08: the Source panel buttons have a >= 3:1 border and are >= 18 px high (Production, K1)', async ({
  hook,
}) => {
  const { editor } = hook;
  const was = (await uiLayout(editor)) as 'show' | 'production';
  try {
    await toLayout(editor, 'production');
    await activateTab(editor, 'Source');
    await expect(source(editor)).toBeVisible();
    const controls = (await measure(editor, source(editor))).filter(
      (c) => !c.name.startsWith('input'),
    );
    // Live / Recorded clip / None, Play, Pause, Stop, Refresh (+ one per recording)
    expect(controls.length).toBeGreaterThanOrEqual(7);
    expect(controls.filter((c) => c.border === null || c.border < 3)).toEqual([]);
    expect(controls.filter((c) => c.height < 18)).toEqual([]);
  } finally {
    await activateTab(editor, 'Project');
    await toLayout(editor, was);
  }
});
