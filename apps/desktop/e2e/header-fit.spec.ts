// UI12 (decision 0017 addendum "Q137 header fits in one row"): the header never wraps and its
// height is fixed, at every window width, in both layouts.
//  - the header is 40 px high and ONE row at 1800 / 1290 / 1000 / 800 / 760 px: every control sits
//    on the same line, the seven transport buttons are visible and inside the window, nothing
//    overflows
//  - the status chips shorten first (label + state colour, the full text in the tooltip), then go
//    into the More menu (full text per item); the transport buttons never leave
//  - the text of the chips changing (the 4 Hz fps tick, MIDI state) moves no button and does not
//    change the header's height
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import type { Hook } from './fixtures';
import { toLayout, waitDockForWidth } from './ui';

test.describe.configure({ mode: 'serial' });

const TRANSPORT = [
  'header-layout',
  'header-play',
  'header-standalone',
  'header-stop',
  'header-restart',
  'panic-bypass',
  'panic-black',
];

async function setWidth(hook: Hook, width: number): Promise<void> {
  await hook.app.evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('role=editor'),
    )!;
    const [, height] = win.getContentSize() as [number, number];
    win.setContentSize(w, Math.max(height, 700));
  }, width);
  await expect.poll(() => hook.editor.evaluate(() => window.innerWidth)).toBe(width);
  await waitDockForWidth(hook.editor);
}

type Look = {
  width: number;
  height: number;
  scrollOverflow: boolean;
  rows: number;
  boxes: Record<string, { x: number; y: number; w: number; h: number }>;
  short: boolean;
  moreCount: number;
  statusIds: string[];
};

/** The header's box, its controls' boxes and which fit step the chip row is in. */
const look = (p: Page): Promise<Look> =>
  p.evaluate((ids) => {
    const header = document.querySelector<HTMLElement>('[data-testid="header"]')!;
    const hb = header.getBoundingClientRect();
    const boxes: Look['boxes'] = {};
    const box = (k: string, el: Element | null) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      boxes[k] = { x: r.x, y: r.y, w: r.width, h: r.height };
    };
    for (const id of ids) box(id, header.querySelector(`[data-testid="${id}"]`));
    box('title', header.querySelector('[data-testid="header-title"]'));
    box('status', header.querySelector('[role="status"]'));
    const status = header.querySelector('[role="status"]')!;
    const chips = [
      ...status.querySelectorAll('.rr-chip-row-strip:first-child [data-testid^="chip-"]'),
    ];
    const more = status.querySelector('[data-slot="header-status-more"]');
    const tops = new Set(Object.values(boxes).map((b) => Math.round(b.y + b.h / 2)));
    return {
      width: hb.width,
      height: hb.height,
      scrollOverflow: header.scrollWidth > header.clientWidth,
      rows: tops.size,
      boxes,
      short: status.getAttribute('data-short') !== null,
      moreCount: more
        ? Number(/\((\d+)\)/.exec(more.getAttribute('aria-label') ?? '')?.[1] ?? 0)
        : 0,
      statusIds: chips.map((c) => c.getAttribute('data-testid')!),
    };
  }, TRANSPORT);

for (const layout of ['production', 'show'] as const) {
  test(`${layout}: one fixed-height row at every width, the transport always visible`, async ({
    hook,
  }) => {
    const { editor } = hook;
    await toLayout(editor, layout);
    const header = editor.getByTestId('header');
    const heights = new Set<number>();
    const seen: Record<number, Look> = {};
    for (const width of [1800, 1290, 1000, 800, 760]) {
      await setWidth(hook, width);
      // the chip row measures after the resize: wait for it to settle on a fit
      await expect(header.getByTestId('header-play')).toBeVisible();
      await editor.waitForTimeout(200);
      const l = (seen[width] = await look(editor));
      heights.add(Math.round(l.height));
      if (process.env['UI12_LOG'])
        console.log(layout, width, l.short, l.moreCount, l.statusIds.join());
      expect(l.rows, `one row at ${width}`).toBe(1);
      expect(l.scrollOverflow, `no overflow at ${width}: ${JSON.stringify(l)}`).toBe(false);
      for (const id of TRANSPORT) {
        const b = l.boxes[id]!;
        expect(b, `${id} at ${width}`).toBeTruthy();
        expect(b.x, `${id} inside the window at ${width}`).toBeGreaterThanOrEqual(0);
        expect(b.x + b.w, `${id} inside the window at ${width}`).toBeLessThanOrEqual(width + 0.5);
        await expect(header.getByTestId(id)).toBeVisible();
      }
      // the chips stay in their row, right of the layout tabs (WS01) and left of the transport
      const status = l.boxes['status']!;
      const tabs = l.boxes['header-layout']!;
      expect(status.x).toBeGreaterThanOrEqual(tabs.x + tabs.w - 0.5);
      expect(status.x + status.w).toBeLessThanOrEqual(l.boxes['header-play']!.x + 0.5);
    }
    expect([...heights], 'the header height never changes').toHaveLength(1);
    expect(seen[1800]!.height).toBeCloseTo(40, 0);
    // wide: full text; the narrowest: no wrap whatever the chips do
    expect(seen[1800]!.short).toBe(false);
    expect(seen[1800]!.moreCount).toBe(0);
    // the chips give way in order: full -> short -> More
    expect(seen[760]!.short).toBe(true);
    expect(seen[760]!.moreCount + seen[760]!.statusIds.length).toBe(seen[1800]!.statusIds.length);
    await setWidth(hook, 1800);
  });
}

test('shortened chips keep the label and the state, the full text is the tooltip; More lists the rest', async ({
  hook,
}) => {
  const { editor } = hook;
  await toLayout(editor, 'production');
  const header = editor.getByTestId('header');
  await setWidth(hook, 1800);
  await expect(header.getByTestId('chip-midi')).toHaveText(/^MIDI: \S/);
  // find a width where the chips are short and every one still shows (no More button); decision
  // 0042 took the Source / iPhone chips out of a healthy header, so the rest shorten later (< 1000)
  let found = false;
  for (let w = 1500; w >= 760 && !found; w -= 50) {
    await setWidth(hook, w);
    await editor.waitForTimeout(150);
    const l = await look(editor);
    if (l.short && l.moreCount === 0) found = true;
  }
  expect(found, 'a width exists where the chips are short and all visible').toBe(true);
  await expect(header.getByTestId('chip-midi')).toHaveText(/^MIDI$/);
  await expect(header.getByTestId('chip-midi')).toHaveAttribute('data-tip', /^MIDI: \S/);
  await expect(header.getByTestId('chip-output')).toHaveText(/^Output$/);
  await expect(header.getByTestId('chip-output')).toHaveAttribute(
    'data-tip',
    /^Output: .+ · (windowed|fullscreen)/,
  );
  // narrower: the More menu, its items carry the full text; the transport stays
  await setWidth(hook, 760);
  await editor.waitForTimeout(200);
  const more = header.locator('[data-slot="header-status-more"]');
  if ((await more.count()) > 0) {
    await more.click();
    const menu = editor.getByTestId('header-status-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem').first()).toHaveText(/^\S+/);
    await editor.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  }
  for (const id of TRANSPORT) await expect(header.getByTestId(id)).toBeVisible();
  await setWidth(hook, 1800);
});

test('chip text changing (the fps tick, MIDI state) moves no button and never changes the height', async ({
  hook,
}) => {
  const { editor } = hook;
  await toLayout(editor, 'production');
  for (const width of [1290, 900]) {
    await setWidth(hook, width);
    await expect(editor.getByTestId('header').getByTestId('header-play')).toBeVisible();
    await editor.waitForTimeout(300);
    const base = await look(editor);
    const texts = new Set<string>();
    for (let i = 0; i < 10; i++) {
      await editor.waitForTimeout(250); // the HUD ticks at 4 Hz
      const now = await look(editor);
      expect(now.height, `height at ${width}`).toBe(base.height);
      expect(now.rows).toBe(1);
      for (const id of [...TRANSPORT, 'title']) {
        const a = base.boxes[id]!;
        const b = now.boxes[id]!;
        for (const k of ['x', 'y', 'w', 'h'] as const)
          expect(b[k], `${id}.${k} at ${width}`).toBeCloseTo(a[k], 1);
      }
      expect(now.short, `fit step at ${width}`).toBe(base.short);
      expect(now.moreCount, `More at ${width}`).toBe(base.moreCount);
      const out = editor.getByTestId('chip-output');
      if ((await out.count()) > 0) texts.add((await out.textContent()) ?? '');
    }
    // (at the narrow width the output chip may be in the More menu)
    if (width === 1290) expect(texts.size).toBeGreaterThan(0);
  }
  await setWidth(hook, 1800);
});
