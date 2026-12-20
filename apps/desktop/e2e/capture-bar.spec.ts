// V03 (review M5, decision 0013, amended 2026-12-20 by K4F): the capture bar's controls follow the
// design guideline (tokens.md): value text vs the control's own fill >= 4.5:1, the keyboard focus
// ring >= 3:1 against the bar and >= 1 px wide. No 3:1 border any more (fills are ~1.2:1).
// Heights: one 18 px control height in every layout (K1).
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { activateTab, toLayout, uiLayout } from './ui';

const bar = (p: Page) => p.locator('[data-slot="capture-controls"]');
/** U08: the clip playback moved from the bar into the Source panel. */
const source = (p: Page) => p.locator('[data-slot="source-panel"]');

const CONTROLS = 'button:not([role="checkbox"]), select, input[type="range"]';

/** Each visible control of `root`: height, enabled text vs own fill, and (after focusing) ring vs `root` bg. */
async function measure(p: Page, root: Locator = bar(p)) {
  const n = await root.locator(CONTROLS).count();
  const out: {
    name: string;
    height: number;
    disabled: boolean;
    text: number | null;
    ring: number | null;
    ringWidth: number;
  }[] = [];
  for (let i = 0; i < n; i++) {
    const el = root.locator(CONTROLS).nth(i);
    if (!(await el.isVisible())) continue;
    // keyboard-style focus: a key press first makes the next .focus() match :focus-visible
    await p.keyboard.press('Shift');
    await el.focus();
    out.push(
      await el.evaluate(
        (el, rootEl) => {
          const rgb = (s: string): [number, number, number, number] | null => {
            const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(s);
            return m
              ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])]
              : null;
          };
          const lum = (c: number[]) => {
            const l = c.slice(0, 3).map((v) => {
              const x = v! / 255;
              return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!;
          };
          const ratio = (a: number[], b: number[]) => {
            const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y! - x!);
            return (hi! + 0.05) / (lo! + 0.05);
          };
          /** the first opaque background walking up from `from` */
          const bgOf = (from: Element | null) => {
            for (let e = from; e; e = e.parentElement) {
              const c = rgb(getComputedStyle(e).backgroundColor);
              if (c && c[3] === 1) return c;
            }
            return null;
          };
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          const fg = rgb(cs.color);
          const fill = bgOf(el);
          const disabled = (el as HTMLButtonElement).disabled === true;
          const text = fg && fill && el.tagName !== 'INPUT' ? ratio(fg, fill) : null;
          const ringColor = rgb(cs.outlineColor);
          const ringWidth = cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth);
          const bg = bgOf(rootEl);
          const name =
            (el as HTMLElement).dataset['slot'] ??
            el.getAttribute('aria-label') ??
            el.textContent ??
            '';
          return {
            name: `${el.tagName.toLowerCase()} ${name.trim()}`,
            height: r.height,
            disabled,
            text,
            ring: ringColor && bg && ringWidth > 0 ? ratio(ringColor, bg) : null,
            ringWidth,
          };
        },
        await root.elementHandle(),
      ),
    );
  }
  return out;
}

/** The text rule (enabled controls) and the focus-ring rule (every control that can take focus). */
function violations(controls: Awaited<ReturnType<typeof measure>>) {
  return {
    text: controls.filter((c) => !c.disabled && c.text !== null && c.text < 4.5),
    ring: controls.filter((c) => !c.disabled && (c.ring === null || c.ring < 3 || c.ringWidth < 1)),
  };
}

test('capture bar controls: text vs own fill >= 4.5:1 and a >= 3:1 focus ring (both layouts)', async ({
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
      const v = violations(controls);
      expect(v.text, `${layout} text`).toEqual([]);
      expect(v.ring, `${layout} focus ring`).toEqual([]);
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

test('U08: the Source panel buttons: text >= 4.5:1, focus ring >= 3:1, >= 18 px high (Production)', async ({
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
    const v = violations(controls);
    expect(v.text).toEqual([]);
    expect(v.ring).toEqual([]);
    expect(controls.filter((c) => c.height < 18)).toEqual([]);
  } finally {
    await activateTab(editor, 'Project');
    await toLayout(editor, was);
  }
});
