// U07 (decision 0013): the narrow editor window and the Window > Panels menu.
//  - below 1000 px the Production side panels are a labelled rail + a resizable drawer, with one
//    console line under the dock; crossing the breakpoint does not remount the code editor
//  - the overflow guard (the 4a regression): at 760 x 900 and 1440 x 900, in both layouts, no
//    header / deck / inspector / capture bar / function tabs / rail / drawer overflows
//    horizontally, every visible control lies inside its area and the window and no control runs
//    under another; every rail panel opens
//  - tabs can be closed; Window > Panels (driven through Electron's Menu, not OS clicks) brings a
//    closed panel back with its state, activates a hidden tab, and switches layout when needed
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { BASE_GLSL, UNDEFINED_VAR_GLSL, expect, test } from './fixtures';
import type { Hook } from './fixtures';
import { activateTab, dockTab, toLayout, uiLayout } from './ui';

test.describe.configure({ mode: 'serial' });

/** Optional: screenshots (U07_SHOT=<dir>). */
const shot = process.env['U07_SHOT'];

const narrowState = (p: Page) => p.locator('[data-dock-narrow]').getAttribute('data-dock-narrow');

/** Sets the editor window's content size; returns the size it had. */
async function setEditorSize(
  hook: Hook,
  size: { width: number; height: number } | null,
): Promise<{ width: number; height: number }> {
  const was = await hook.app.evaluate(({ BrowserWindow }, s) => {
    const win = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('role=editor'),
    )!;
    const [width, height] = win.getContentSize() as [number, number];
    if (s) win.setContentSize(s.width, s.height);
    return { width, height };
  }, size);
  if (size) await expect.poll(() => hook.editor.evaluate(() => window.innerWidth)).toBe(size.width);
  return was;
}

/** Clicks Window > Panels > `id` in the application menu (main process; no OS menu). */
async function menuShowPanel(hook: Hook, id: string): Promise<void> {
  await hook.app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`no menu item ${itemId}`);
    item.click();
  }, `panel:${id}`);
}

const SIZES = [
  { width: 760, height: 900 },
  { width: 1440, height: 900 },
] as const;

/** The areas the overflow guard checks (selector of their root element). */
const AREAS: Record<string, string> = {
  header: '[data-testid="header"]',
  deck: '[data-testid="show-deck"]',
  inspector: '[data-slot="inspector"]',
  capture: '[data-slot="capture-controls"]',
  tabs: '[data-slot="function-tabs"]',
  rail: '[data-testid="panel-rail"]',
  drawer: '[data-testid="panel-drawer"]',
};

type Overflow = { problems: string[]; found: Record<string, number> };

/**
 * Every visible area: no horizontal overflow (scrollWidth <= clientWidth, also of the dock panel
 * host it sits in), and every visible control inside both the area and the window horizontally.
 */
function overflow(editor: Page): Promise<Overflow> {
  return editor.evaluate((areas) => {
    const problems: string[] = [];
    const found: Record<string, number> = {};
    const W = window.innerWidth;
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    };
    const name = (el: Element) => {
      const h = el as HTMLElement;
      return (
        h.dataset['testid'] ??
        h.dataset['slot'] ??
        h.getAttribute('aria-label') ??
        `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 24)}"`
      );
    };
    const CONTROLS =
      'button, input, select, textarea, [role="tab"], [role="separator"], [role="slider"], [data-testid^="chip-"]';
    for (const [area, sel] of Object.entries(areas)) {
      const roots = [...document.querySelectorAll<HTMLElement>(sel)].filter(shown);
      found[area] = roots.length;
      for (const root of roots) {
        if (root.scrollWidth > root.clientWidth)
          problems.push(
            `${area}: scrollWidth ${root.scrollWidth} > clientWidth ${root.clientWidth}`,
          );
        const host = root.closest<HTMLElement>('[data-panel]');
        if (host && host.scrollWidth > host.clientWidth)
          problems.push(`${area}: panel host ${host.scrollWidth} > ${host.clientWidth}`);
        const box = root.getBoundingClientRect();
        const left = Math.max(0, box.left) - 0.5;
        const right = Math.min(W, box.right) + 0.5;
        const controls = [...root.querySelectorAll(CONTROLS)].filter(shown);
        for (const el of controls) {
          const r = el.getBoundingClientRect();
          if (r.left < left || r.right > right)
            problems.push(
              `${area}: ${name(el)} at [${Math.round(r.left)}, ${Math.round(r.right)}] outside [${Math.round(left)}, ${Math.round(right)}]`,
            );
        }
        // a control running under another one (the 760 px header: the Output chip under the
        // layout switch) is clipped too, even inside the area
        for (let i = 0; i < controls.length; i++)
          for (let j = i + 1; j < controls.length; j++) {
            const a = controls[i]!;
            const b = controls[j]!;
            if (a.contains(b) || b.contains(a)) continue;
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
            const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
            if (w > 1 && h > 1) problems.push(`${area}: ${name(a)} overlaps ${name(b)}`);
          }
      }
    }
    return { problems, found };
  }, AREAS);
}

/** Opens every closed inspector section, runs `body`, closes them again (state as found). */
async function withInspectorOpen<T>(editor: Page, body: () => Promise<T>): Promise<T> {
  const closed = editor.locator(
    '[data-slot="inspector"] [data-testid^="inspector-toggle-"][aria-expanded="false"]',
  );
  const ids: string[] = [];
  for (let n = await closed.count(); n > 0; n = await closed.count()) {
    const t = closed.first();
    ids.push((await t.getAttribute('data-testid'))!);
    await t.click();
  }
  try {
    return await body();
  } finally {
    for (const id of ids) await editor.getByTestId(id).click();
  }
}

/** The content each rail panel shows in the drawer. */
const RAIL_CONTENT: Record<string, string> = {
  project: '[data-slot="project-panel"]',
  hierarchy: '[data-slot="panel-placeholder"]',
  inspector: '[data-slot="inspector"]',
  assets: '[data-slot="assets-panel"]',
  console: '[data-testid="console"]',
  developer: '[data-slot="developer"]',
};
const RAIL_LABEL: Record<string, string> = {
  project: 'Project',
  hierarchy: 'Hierarchy',
  inspector: 'Inspector',
  assets: 'Assets',
  console: 'Console',
  developer: 'Developer',
};

test.beforeEach(async ({ hook }) => {
  await toLayout(hook.editor, 'production');
});
test.afterEach(async ({ hook }) => {
  const drawer = hook.editor.getByTestId('panel-drawer-close');
  if ((await drawer.count()) > 0) await drawer.click();
  await toLayout(hook.editor, 'production');
});

test('narrow Production: labelled rail + resizable drawer + one console line; the code editor is not remounted', async ({
  hook,
}) => {
  const { editor } = hook;
  const was = await setEditorSize(hook, null);
  try {
    await setEditorSize(hook, { width: 1440, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('off');
    await expect(editor.getByTestId('panel-rail')).toHaveCount(0);
    await expect(editor.getByTestId('console-status')).toHaveCount(0);
    await editor.evaluate(() =>
      document.querySelector('.cm-editor')!.setAttribute('data-u07', '1'),
    );
    const text = await editor.locator('.cm-content').textContent();

    await setEditorSize(hook, { width: 760, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('rail');
    // the side panels left the dock; the centre group (code) stayed
    for (const t of ['Project', 'Hierarchy', 'Inspector', 'Assets', 'Console', 'Developer'])
      await expect(dockTab(editor, t), t).toHaveCount(0);
    await expect(dockTab(editor, 'Code')).toBeVisible();
    await expect(editor.locator('.cm-editor[data-u07="1"]')).toBeVisible();
    await expect(editor.locator('.cm-editor')).toHaveCount(1);
    expect(await editor.locator('.cm-content').textContent()).toBe(text);

    // the rail: every side panel, in full words, never under 11 px
    const rail = editor.getByTestId('panel-rail');
    for (const [id, label] of Object.entries(RAIL_LABEL))
      await expect(rail.getByTestId(`rail-${id}`)).toHaveText(label);
    const small = await rail.evaluate((el) =>
      [...el.querySelectorAll('button')]
        .map((b) => parseFloat(getComputedStyle(b).fontSize))
        .filter((px) => px < 11),
    );
    expect(small).toEqual([]);

    // a compile error: the error strip (above the code) and the console line (count) stay visible
    expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
    const status = editor.getByTestId('console-status');
    await expect(status).toBeVisible();
    const errors = async () =>
      Number(
        /^(\d+) errors?$/.exec(
          (await status.getByTestId('console-status-errors').textContent()) ?? '',
        )?.[1] ?? NaN,
      );
    const errorsBefore = await errors();
    expect(errorsBefore).toBeGreaterThanOrEqual(0);
    expect((await hook.apply(UNDEFINED_VAR_GLSL)).status).toBe('compile-failed');
    await expect(editor.getByTestId('error-strip')).toBeVisible();
    await expect.poll(errors).toBeGreaterThan(errorsBefore);
    await expect(status.getByTestId('console-status-latest')).toHaveText(
      /ERROR: .*acceleration\.glsl/,
    );
    if (shot) await editor.screenshot({ path: join(shot, 'u07-narrow-error.png') });
    expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
    await expect(editor.getByTestId('error-strip')).toHaveCount(0);

    // the console line opens the Console in the drawer
    await status.click();
    const drawer = editor.getByTestId('panel-drawer');
    await expect(drawer.locator('[data-testid="console"]')).toBeVisible();
    await expect(rail.getByTestId('rail-console')).toHaveAttribute('aria-expanded', 'true');

    // the rail opens the inspector; the drawer resizes (keyboard on its handle) and closes
    await rail.getByTestId('rail-inspector').click();
    await expect(drawer.locator('[data-slot="inspector"]')).toBeVisible();
    const w0 = (await drawer.boundingBox())!.width;
    const handle = editor.getByTestId('panel-drawer-resize');
    await handle.focus();
    await editor.keyboard.press('ArrowRight');
    await editor.keyboard.press('ArrowRight');
    await expect.poll(async () => (await drawer.boundingBox())!.width).toBe(w0 + 32);
    await editor.keyboard.press('ArrowLeft');
    await editor.keyboard.press('ArrowLeft');
    await expect.poll(async () => (await drawer.boundingBox())!.width).toBe(w0);
    // the pointer drags it too
    const hb = (await handle.boundingBox())!;
    await editor.mouse.move(hb.x + hb.width / 2, hb.y + 40);
    await editor.mouse.down();
    await editor.mouse.move(hb.x + hb.width / 2 - 40, hb.y + 40, { steps: 4 });
    await editor.mouse.up();
    await expect.poll(async () => (await drawer.boundingBox())!.width).toBe(w0 - 40);
    if (shot) await editor.screenshot({ path: join(shot, 'u07-narrow-drawer.png') });
    // clicking the open panel's rail button again closes the drawer
    await rail.getByTestId('rail-inspector').click();
    await expect(drawer).toHaveCount(0);

    // Window > Panels at a narrow width: a rail panel opens in the drawer
    await menuShowPanel(hook, 'developer');
    await expect(drawer.locator('[data-slot="developer"]')).toBeVisible();
    await editor.getByTestId('panel-drawer-close').click();
    await expect(drawer).toHaveCount(0);

    // Show at a narrow width: code over the deck, no rail
    await toLayout(editor, 'show');
    await expect.poll(() => narrowState(editor)).toBe('off');
    await expect(editor.locator('[data-testid="show-deck"]')).toBeVisible();
    await toLayout(editor, 'production');

    // back to wide: the side panels return to the dock, still the same code editor
    await setEditorSize(hook, { width: 1440, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('off');
    await expect(dockTab(editor, 'Inspector')).toBeVisible();
    await expect(editor.locator('[data-slot="inspector"]')).toBeVisible();
    await expect(editor.locator('.cm-editor[data-u07="1"]')).toBeVisible();
    await expect(editor.locator('.cm-editor')).toHaveCount(1);
  } finally {
    await setEditorSize(hook, was);
  }
});

test('overflow guard: 760 x 900 and 1440 x 900, both layouts, nothing overflows horizontally and every control is reachable', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor } = hook;
  const was = await setEditorSize(hook, null);
  try {
    for (const size of SIZES) {
      await setEditorSize(hook, size);
      const at = `${size.width} x ${size.height}`;

      // Show: header, code (function tabs, capture bar) over the deck
      await toLayout(editor, 'show');
      await expect.poll(() => narrowState(editor)).toBe('off');
      await expect(editor.locator('[data-testid="show-deck"]')).toBeVisible();
      await expect
        .poll(() => overflow(editor), { message: `Show ${at}` })
        .toMatchObject({
          problems: [],
          found: { header: 1, deck: 1, capture: 1, tabs: 1, inspector: 0, rail: 0 },
        });
      if (shot) await editor.screenshot({ path: join(shot, `u07-show-${size.width}.png`) });

      // Production
      await toLayout(editor, 'production');
      if (size.width < 1000) {
        await expect.poll(() => narrowState(editor)).toBe('rail');
        await expect
          .poll(() => overflow(editor), { message: `Production ${at}` })
          .toMatchObject({
            problems: [],
            found: { header: 1, capture: 1, tabs: 1, rail: 1, drawer: 0 },
          });
        // every side panel is reachable from the rail, and fits in the drawer
        for (const [id, content] of Object.entries(RAIL_CONTENT)) {
          await editor.getByTestId(`rail-${id}`).click();
          const drawer = editor.getByTestId('panel-drawer');
          await expect(drawer.locator(content).first(), id).toBeVisible();
          const check = () =>
            expect
              .poll(() => overflow(editor), { message: `Production ${at}, drawer ${id}` })
              .toMatchObject({ problems: [], found: { drawer: 1 } });
          if (id === 'inspector') await withInspectorOpen(editor, check);
          else await check();
          if (shot && id === 'inspector')
            await editor.screenshot({
              path: join(shot, `u07-production-${size.width}-inspector.png`),
            });
        }
        await editor.getByTestId('panel-drawer-close').click();
      } else {
        await expect.poll(() => narrowState(editor)).toBe('off');
        await activateTab(editor, 'Code');
        await withInspectorOpen(editor, () =>
          expect
            .poll(() => overflow(editor), { message: `Production ${at}` })
            .toMatchObject({
              problems: [],
              found: { header: 1, inspector: 1, capture: 1, tabs: 1, rail: 0 },
            }),
        );
        if (shot) await editor.screenshot({ path: join(shot, `u07-production-${size.width}.png`) });
      }
    }
  } finally {
    await setEditorSize(hook, was);
  }
});

test('Window > Panels: a closed tab comes back with its state; a hidden tab is activated; the other layout is switched to', async ({
  hook,
}) => {
  const { editor } = hook;
  const was = await setEditorSize(hook, null);
  try {
    await setEditorSize(hook, { width: 1440, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('off');
    // local state in the inspector (its search text) and a mark on its DOM node
    const search = editor.getByTestId('inspector-search');
    await search.fill('grade');
    await editor.evaluate(() =>
      document.querySelector('[data-slot="inspector"]')!.setAttribute('data-u07', '1'),
    );
    const codeBox = (await editor.locator('.cm-editor').boundingBox())!;

    // close the Inspector tab (its own close button)
    await dockTab(editor, 'Inspector').locator('.dv-default-tab-action').click();
    await expect(dockTab(editor, 'Inspector')).toHaveCount(0);
    await expect(editor.locator('[data-slot="inspector"]')).toHaveCount(0);

    // Window > Panels > Inspector: back on the right, same node, same search text
    await menuShowPanel(hook, 'inspector');
    await expect(dockTab(editor, 'Inspector')).toBeVisible();
    await expect(editor.locator('[data-slot="inspector"][data-u07="1"]')).toBeVisible();
    await expect(search).toHaveValue('grade');
    const box = (await editor.locator('[data-slot="inspector"]').boundingBox())!;
    expect(box.x).toBeGreaterThan(codeBox.x + codeBox.width - 1);
    await search.fill('');

    // a hidden tab: activated
    await activateTab(editor, 'Assets');
    await menuShowPanel(hook, 'console');
    await expect(dockTab(editor, 'Console')).toHaveClass(/dv-active-tab/);
    await expect(editor.getByTestId('console')).toBeVisible();

    // a panel of the other layout: Show asks for the inspector -> Production with it
    await toLayout(editor, 'show');
    await menuShowPanel(hook, 'inspector');
    await expect.poll(() => uiLayout(editor)).toBe('production');
    await expect(editor.locator('[data-slot="inspector"]')).toBeVisible();
    // and the deck from Production -> Show
    await menuShowPanel(hook, 'show-deck');
    await expect.poll(() => uiLayout(editor)).toBe('show');
    await expect(editor.locator('[data-testid="show-deck"]')).toBeVisible();
    await toLayout(editor, 'production');
  } finally {
    await setEditorSize(hook, was);
  }
});
