// V03 (review M5, decision 0013, amended 2026-12-20 by K4F; decision 0042: the capture bar under
// the code is gone, its Link chip and Record moved into the iPhone panel, so these checks target
// that panel): the controls follow the design guideline (tokens.md): value text vs the control's
// own fill >= 4.5:1, the keyboard focus ring >= 3:1 against the panel and >= 1 px wide. No 3:1
// border any more (fills are ~1.2:1). Heights: one 18 px control height in every layout (K1).
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import type { Hook } from './fixtures';
import { activateTab, dockTab, menuShowPanel, toLayout, uiLayout } from './ui';

/** Decision 0042: the iPhone panel (id `source`) holds the link, Record and the clip playback. */
const source = (p: Page) => p.locator('[data-slot="source-panel"]');

const CONTROLS = 'button:not([role="checkbox"]), select, input[type="range"]';

/** Each visible control of `root`: height, enabled text vs own fill, and (after focusing) ring vs `root` bg. */
async function measure(p: Page, root: Locator = source(p)) {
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

/** Opens the iPhone panel in `layout` (Show: Window > Panels, beside the deck); runs `body`. */
async function inIphonePanel(hook: Hook, layout: 'show' | 'production', body: () => Promise<void>) {
  const { editor } = hook;
  await toLayout(editor, layout);
  try {
    if (layout === 'production') await activateTab(editor, 'iPhone');
    else await menuShowPanel(hook, 'source');
    await expect(source(editor)).toBeVisible();
    await body();
  } finally {
    if (layout === 'production') await activateTab(editor, 'Project');
    else {
      // leave the Show dock as found: close the iPhone tab again
      const tab = dockTab(editor, 'iPhone');
      if ((await tab.count()) > 0) await tab.locator('.dv-default-tab-action').click();
      await expect(dockTab(editor, 'iPhone')).toHaveCount(0);
    }
  }
}

test('decision 0042: no capture bar under the code in either layout', async ({ hook }) => {
  const { editor } = hook;
  const was = (await uiLayout(editor)) as 'show' | 'production';
  try {
    for (const layout of ['production', 'show'] as const) {
      await toLayout(editor, layout);
      await expect(editor.locator('[data-slot="capture-controls"]'), layout).toHaveCount(0);
    }
  } finally {
    await toLayout(editor, was);
  }
});

test('iPhone panel Link / Record: text vs own fill >= 4.5:1, a >= 3:1 focus ring, 18 px high (both layouts)', async ({
  hook,
}) => {
  const { editor } = hook;
  const was = (await uiLayout(editor)) as 'show' | 'production';
  try {
    for (const layout of ['production', 'show'] as const) {
      await inIphonePanel(hook, layout, async () => {
        const all = await measure(editor);
        // the Link chip (capture-conn) and Record / Stop rec: what the capture bar had
        const controls = all.filter(
          (c) => c.name.includes('capture-conn') || /\b(Record|Stop rec)$/.test(c.name),
        );
        expect(controls.length, layout).toBe(2);
        const v = violations(controls);
        expect(v.text, `${layout} text`).toEqual([]);
        expect(v.ring, `${layout} focus ring`).toEqual([]);
        // K1 (decision 0013 amendment, user 2026-12-20): every control is 18 px in every layout
        expect(
          all.filter((c) => !c.name.startsWith('input') && c.height < 18),
          `${layout} height`,
        ).toEqual([]);
      });
    }
  } finally {
    await toLayout(editor, was);
  }
});

test('U08: the iPhone panel buttons: text >= 4.5:1, focus ring >= 3:1, >= 18 px high (Production)', async ({
  hook,
}) => {
  const { editor } = hook;
  const was = (await uiLayout(editor)) as 'show' | 'production';
  try {
    await inIphonePanel(hook, 'production', async () => {
      const controls = (await measure(editor)).filter((c) => !c.name.startsWith('input'));
      // Link, Record, Live / Recorded clip / None, Play, Pause, Stop, Refresh (+ one per recording)
      expect(controls.length).toBeGreaterThanOrEqual(9);
      const v = violations(controls);
      expect(v.text).toEqual([]);
      expect(v.ring).toEqual([]);
      expect(controls.filter((c) => c.height < 18)).toEqual([]);
    });
  } finally {
    await toLayout(editor, was);
  }
});
