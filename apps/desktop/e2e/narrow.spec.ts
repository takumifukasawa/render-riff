// U07 (decision 0013): the narrow editor window and the Window > Panels menu.
//  - below 1000 px the Production side panels are a labelled rail + a resizable drawer, with one
//    console line under the dock; crossing the breakpoint does not remount the code editor
//  - the overflow guard (the 4a regression): at 760 x 900 and 1440 x 900, in both layouts, no
//    header / deck / inspector / function tabs / rail / drawer overflows (decision 0042: no capture bar)
//    horizontally, every visible control lies inside its area and the window and no control runs
//    under another; every rail panel opens
//  - tabs can be closed; Window > Panels (driven through Electron's Menu, not OS clicks) brings a
//    closed panel back with its state, activates a hidden tab, and switches layout when needed
// V01: the overflow guard also covers the error strip and the console line, and vertically (a
// control below the window or clipped by its area); the Code / Deck tabs have no close action, Show
// tabs are >= 18 px (K1; was 32) and the error strip (under the header) stays visible whatever tab is in front,
// naming the other failing functions; the code editor keeps focus + scroll across F5, the breakpoint
// and a tab switch; closed panels vs the narrow rail (nothing done narrow changes the wide dock).
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { DEFAULT_GRADE_GLSL } from '@render-riff/render-graph/standard';
import { BASE_GLSL, UNDEFINED_VAR_GLSL, expect, test } from './fixtures';
import type { Hook } from './fixtures';
import {
  activateTab,
  openInspector,
  openSettings,
  dockBoxes,
  dockTab,
  menuShowPanel,
  toLayout,
  uiLayout,
  waitDockForWidth,
} from './ui';

test.describe.configure({ mode: 'serial' });

/** Optional: screenshots (U07_SHOT=<dir>). */
const shot = process.env['U07_SHOT'];

/**
 * 'rail' / 'off' once the narrow flag (render) AND the dock tree built for it (`data-dock-shown`,
 * set in the effect after that render) agree; 'pending' in between. Under load a Window > Panels
 * click in that gap still routed by the previous width (F403: the drawer never opened).
 */
const narrowState = (p: Page) =>
  p.locator('[data-dock-narrow]').evaluate((el) => {
    const flag = el.getAttribute('data-dock-narrow');
    const built = el.getAttribute('data-dock-shown')?.split(':')[1];
    return flag === built ? flag : 'pending';
  });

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
  if (size) {
    await expect.poll(() => hook.editor.evaluate(() => window.innerWidth)).toBe(size.width);
    await waitDockForWidth(hook.editor);
  }
  return was;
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
  settings: '[data-slot="settings"]',
  // decision 0042: the capture bar is gone (found 0 everywhere); its controls are the iPhone panel's
  capture: '[data-slot="capture-controls"]',
  tabs: '[data-slot="function-tabs"]',
  rail: '[data-testid="panel-rail"]',
  drawer: '[data-testid="panel-drawer"]',
  // V01: the error strip (under the header) and the narrow window's console line
  strip: '[data-slot="status"]',
  console: '[data-testid="console-status"]',
  // U08 / decision 0042: the iPhone panel (link, Record, input, clip playback, recordings)
  source: '[data-slot="source-panel"]',
};

type Overflow = { problems: string[]; found: Record<string, number> };

/**
 * Every visible area: no horizontal overflow (scrollWidth <= clientWidth, also of the dock panel
 * host it sits in), and every visible control inside both the area and the window horizontally.
 * V01, vertically too: the area lies inside the window and does not clip its content (unless it
 * scrolls), and every control that is not inside a scrolling container lies inside the window.
 */
function overflow(editor: Page): Promise<Overflow> {
  return editor.evaluate((areas) => {
    const problems: string[] = [];
    const found: Record<string, number> = {};
    const W = window.innerWidth;
    const H = window.innerHeight;
    const scrollsY = (el: Element) => /(auto|scroll)/.test(getComputedStyle(el).overflowY);
    /** A scrolling ancestor of `el` (up to the panel host) that has more than it shows. */
    const inScroller = (el: Element) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (scrollsY(p) && p.scrollHeight > p.clientHeight + 1) return true;
        if (p.dataset['panel']) break;
      }
      return false;
    };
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
      'button:not(.vn-num-step), input, select, textarea, [role="tab"], [role="separator"], [role="spinbutton"], [data-testid^="chip-"]';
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
        if (!inScroller(root) && (box.top < -0.5 || box.bottom > H + 0.5))
          problems.push(
            `${area}: [${Math.round(box.top)}, ${Math.round(box.bottom)}] outside the window height ${H}`,
          );
        if (!scrollsY(root) && root.scrollHeight > root.clientHeight + 1)
          problems.push(
            `${area}: scrollHeight ${root.scrollHeight} > clientHeight ${root.clientHeight}`,
          );
        const controls = [...root.querySelectorAll(CONTROLS)].filter(shown);
        for (const el of controls) {
          const r = el.getBoundingClientRect();
          if (r.left < left || r.right > right)
            problems.push(
              `${area}: ${name(el)} at [${Math.round(r.left)}, ${Math.round(r.right)}] outside [${Math.round(left)}, ${Math.round(right)}]`,
            );
          if (!inScroller(el) && (r.top < -0.5 || r.bottom > H + 0.5))
            problems.push(
              `${area}: ${name(el)} at y [${Math.round(r.top)}, ${Math.round(r.bottom)}] outside the window height ${H}`,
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

/** Opens every closed inspector section and scrolls to the top, runs `body`, closes them again (state as found). */
async function withInspectorOpen<T>(editor: Page, body: () => Promise<T>): Promise<T> {
  const closed = editor.locator(
    '[data-slot="inspector"] [data-testid^="inspector-toggle-"][aria-expanded="false"], [data-slot="settings"] [data-testid^="inspector-toggle-"][aria-expanded="false"]',
  );
  const ids: string[] = [];
  for (let n = await closed.count(); n > 0; n = await closed.count()) {
    const t = closed.first();
    ids.push((await t.getAttribute('data-testid'))!);
    await t.click();
  }
  // From the top: the panels keep their scroll position, also from an earlier spec, and rows scrolled
  // under the sticky search field would count as overlapping it.
  await editor.evaluate(() => {
    const panels = '[data-slot="inspector"], [data-slot="settings"]';
    for (const panel of document.querySelectorAll(panels)) {
      for (const el of panel.querySelectorAll('*')) if (el.scrollTop !== 0) el.scrollTop = 0;
      // the element that scrolls may also be the panel's host
      for (let el: Element | null = panel; el; el = el.parentElement)
        if (el.scrollTop !== 0) el.scrollTop = 0;
    }
  });
  try {
    return await body();
  } finally {
    for (const id of ids) await editor.getByTestId(id).click();
  }
}

/** The content each rail panel shows in the drawer. */
const RAIL_CONTENT: Record<string, string> = {
  project: '[data-slot="project-panel"]',
  hierarchy: '[data-slot="hierarchy"]',
  source: '[data-slot="source-panel"]',
  inspector: '[data-slot="inspector"]',
  settings: '[data-slot="settings"]',
  console: '[data-testid="console"]',
  developer: '[data-slot="developer"]',
};
const RAIL_LABEL: Record<string, string> = {
  project: 'Project',
  hierarchy: 'Hierarchy',
  source: 'iPhone',
  inspector: 'Inspector',
  settings: 'Settings',
  console: 'Console',
  developer: 'Developer',
  'frame-debugger': 'Frame Debugger',
};

/** V01: the Inspector tab is back in Production (Window > Panels) with an empty search. */
async function restoreInspector(hook: Hook): Promise<void> {
  const { editor } = hook;
  await toLayout(editor, 'production');
  if ((await dockTab(editor, 'Inspector').count()) === 0) await menuShowPanel(hook, 'inspector');
  await expect(dockTab(editor, 'Inspector')).toBeVisible();
  const search = editor.getByTestId('inspector-search');
  if ((await search.inputValue()) !== '') await search.fill('');
}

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
    // The app is shared by every spec of the run: an earlier spec can leave another tab of the
    // Code tab's group in front (a full run left "Scene view" selected), so bring Code forward.
    await dockTab(editor, 'Code').click();
    // the code editor mounts after the resize: wait for it before marking its node
    await expect(editor.locator('.cm-editor')).toHaveCount(1);
    await editor.evaluate(() =>
      document.querySelector('.cm-editor')!.setAttribute('data-u07', '1'),
    );
    const text = await editor.locator('.cm-content').textContent();

    await setEditorSize(hook, { width: 760, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('rail');
    // the side panels left the dock; the centre group (code) stayed
    for (const t of [
      'Project',
      'Hierarchy',
      'iPhone',
      'Inspector',
      'Settings',
      'Console',
      'Developer',
    ])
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
    // CF1: every label is on one line inside its button (18 px)
    const outside = await rail.evaluate((el) =>
      [...el.querySelectorAll('button')]
        .filter((b) => {
          const text = document.createRange();
          text.selectNodeContents(b);
          const t = text.getBoundingClientRect();
          const box = b.getBoundingClientRect();
          return (
            text.getClientRects().length !== 1 ||
            t.left < box.left ||
            t.right > box.right ||
            t.top < box.top ||
            t.bottom > box.bottom
          );
        })
        .map((b) => b.textContent),
    );
    expect(outside).toEqual([]);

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
    // U08: the error line is a fixed slot here too: "OK" now, and the dock / code do not move
    await expect(editor.getByTestId('error-line-ok')).toHaveText('OK');
    const okBoxes = await dockBoxes(editor);
    expect((await hook.apply(UNDEFINED_VAR_GLSL)).status).toBe('compile-failed');
    await expect(editor.getByTestId('error-strip')).toBeVisible();
    expect(await dockBoxes(editor)).toEqual(okBoxes);
    await expect.poll(errors).toBeGreaterThan(errorsBefore);
    await expect(status.getByTestId('console-status-latest')).toHaveText(
      /ERROR: .*acceleration\.glsl/,
    );
    if (shot) await editor.screenshot({ path: join(shot, 'u07-narrow-error.png') });
    expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
    await expect(editor.getByTestId('error-strip')).toHaveCount(0);
    await expect(editor.getByTestId('error-line-ok')).toHaveText('OK');
    expect(await dockBoxes(editor)).toEqual(okBoxes);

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

test('overflow guard: 760 x 900 and 1440 x 900, both layouts, nothing overflows (horizontally or vertically) and every control is reachable', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor } = hook;
  const was = await setEditorSize(hook, null);
  try {
    // V01: with a compile error, so the error strip (and its details) is measured too
    expect((await hook.apply(UNDEFINED_VAR_GLSL)).status).toBe('compile-failed');
    await expect(editor.getByTestId('error-strip')).toBeVisible();
    for (const size of SIZES) {
      await setEditorSize(hook, size);
      const at = `${size.width} x ${size.height}`;

      // Show: header, code (function tabs) over the deck
      await toLayout(editor, 'show');
      await expect.poll(() => narrowState(editor)).toBe('off');
      await expect(editor.locator('[data-testid="show-deck"]')).toBeVisible();
      await expect
        .poll(() => overflow(editor), { message: `Show ${at}` })
        .toMatchObject({
          problems: [],
          found: {
            header: 1,
            deck: 1,
            capture: 0,
            tabs: 1,
            inspector: 0,
            rail: 0,
            strip: 1,
            console: 0,
          },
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
            found: { header: 1, capture: 0, tabs: 1, rail: 1, drawer: 0, strip: 1, console: 1 },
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
          if (id === 'inspector' || id === 'settings') await withInspectorOpen(editor, check);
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
        await openSettings(editor); // S2: the sections are in the Settings tab
        await withInspectorOpen(editor, () =>
          expect
            .poll(() => overflow(editor), { message: `Production ${at}` })
            .toMatchObject({
              problems: [],
              found: {
                header: 1,
                settings: 1,
                capture: 0,
                tabs: 1,
                rail: 0,
                strip: 1,
                console: 0,
              },
            }),
        );
        await openInspector(editor);
        if (shot) await editor.screenshot({ path: join(shot, `u07-production-${size.width}.png`) });
        // U08: the iPhone panel in its tab of the left group (220 px) fits too
        await activateTab(editor, 'iPhone');
        await expect
          .poll(() => overflow(editor), { message: `Production ${at}, iPhone` })
          .toMatchObject({ problems: [], found: { source: 1 } });
        await activateTab(editor, 'Project');
      }
    }
  } finally {
    expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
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
    await expect(editor.locator('[data-slot="inspector"]')).toHaveCount(1);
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
    await activateTab(editor, 'Timeline');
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
    // V01: a failure midway must not leave the Inspector closed (saved) or filtered for later files
    await setEditorSize(hook, { width: 1440, height: 900 });
    await restoreInspector(hook);
    await setEditorSize(hook, was);
  }
});

test('V01: the Code and Deck tabs cannot be closed; Show tabs are >= 18 px; the error strip stays visible whatever tab is in front', async ({
  hook,
}) => {
  const { editor } = hook;
  const was = await setEditorSize(hook, null);
  try {
    await setEditorSize(hook, { width: 1440, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('off');
    // Production: no close action on Code (not even a middle click), other tabs keep theirs
    await expect(dockTab(editor, 'Code').locator('.dv-default-tab-action')).toHaveCount(0);
    await expect(dockTab(editor, 'Inspector').locator('.dv-default-tab-action')).toHaveCount(1);
    await dockTab(editor, 'Code').click({ button: 'middle' });
    await expect(dockTab(editor, 'Code')).toBeVisible();
    await expect(editor.locator('.cm-editor')).toHaveCount(1);

    // a compile error, then the Game view in front of the code: the strip (under the header) stays
    expect((await hook.apply(UNDEFINED_VAR_GLSL)).status).toBe('compile-failed');
    await activateTab(editor, 'Game view');
    await expect(editor.locator('.cm-editor')).toBeHidden();
    await expect(editor.getByTestId('error-strip')).toBeVisible();
    const strip = (await editor.locator('[data-slot="status"]').boundingBox())!;
    const header = (await editor.getByTestId('header').boundingBox())!;
    expect(strip.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
    await activateTab(editor, 'Code');

    // Show: neither tab has a close action; tabs and the strip's buttons are >= 18 px (K1)
    await toLayout(editor, 'show');
    for (const t of ['Code', 'Deck']) {
      await expect(dockTab(editor, t).locator('.dv-default-tab-action'), t).toHaveCount(0);
      expect((await dockTab(editor, t).boundingBox())!.height, t).toBeGreaterThanOrEqual(18);
    }
    await expect(editor.getByTestId('error-strip')).toBeVisible();
    const small = await editor
      .locator('[data-slot="status"] button')
      .evaluateAll((bs) =>
        bs
          .filter((b) => b.getBoundingClientRect().height < 18)
          .map((b) => `${b.textContent} ${b.getBoundingClientRect().height}`),
      );
    expect(small).toEqual([]);
  } finally {
    expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
    await toLayout(editor, 'production');
    await activateTab(editor, 'Code');
    await setEditorSize(hook, was);
  }
});

test('V01: the code editor keeps its focus and scroll position across F5, the breakpoint and a tab switch', async ({
  hook,
}) => {
  const { editor } = hook;
  const was = await setEditorSize(hook, null);
  const long = `${BASE_GLSL}${Array.from({ length: 300 }, (_, i) => `// line ${i}`).join('\n')}\n`;
  const scroller = editor.locator('.cm-scroller');
  const scrollTop = () => scroller.evaluate((el) => Math.round(el.scrollTop));
  try {
    await setEditorSize(hook, { width: 1440, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('off');
    await editor.evaluate((t) => window.__renderRiffTest!.adopt!(t), long);
    await expect(editor.locator('.cm-content')).toContainText('// line 0'); // CodeMirror renders the viewport only
    await editor.locator('.cm-content').click();
    // a set scrollTop dispatches its scroll event on the next frame (a user's scroll is long done
    // before they press F5): wait for it
    await scroller.evaluate(
      (el) =>
        new Promise<void>((done) => {
          el.addEventListener('scroll', () => done(), { once: true });
          el.scrollTop = 1500;
        }),
    );
    await expect.poll(scrollTop).toBe(1500);
    const kept = async (what: string) => {
      await expect(editor.locator('.cm-content'), what).toBeFocused();
      await expect.poll(scrollTop, { message: what }).toBeGreaterThanOrEqual(1498);
      expect(await scrollTop(), what).toBeLessThanOrEqual(1502);
    };

    await editor.keyboard.press('F5');
    await expect.poll(() => uiLayout(editor)).toBe('show');
    await kept('F5 to Show');
    await editor.keyboard.press('F5');
    await expect.poll(() => uiLayout(editor)).toBe('production');
    await kept('F5 to Production');
    await setEditorSize(hook, { width: 760, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('rail');
    await kept('narrow');
    await setEditorSize(hook, { width: 1440, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('off');
    await kept('wide');

    // a tab switch: the scroll position is kept (the focus went to the tab the user clicked)
    await activateTab(editor, 'Scene view');
    await activateTab(editor, 'Code');
    await expect.poll(scrollTop).toBeGreaterThanOrEqual(1498);
    expect(await scrollTop()).toBeLessThanOrEqual(1502);
  } finally {
    await toLayout(editor, 'production');
    await activateTab(editor, 'Code');
    expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
    await setEditorSize(hook, was);
  }
});

test('V01: closed panels and the narrow rail: nothing done at a narrow width changes the wide dock', async ({
  hook,
}) => {
  const { editor } = hook;
  const was = await setEditorSize(hook, null);
  try {
    await setEditorSize(hook, { width: 1440, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('off');
    // close the Inspector in the wide dock
    await dockTab(editor, 'Inspector').locator('.dv-default-tab-action').click();
    await expect(dockTab(editor, 'Inspector')).toHaveCount(0);

    // narrow: the rail still offers it; Window > Panels opens it in the drawer
    await setEditorSize(hook, { width: 760, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('rail');
    await expect(editor.getByTestId('rail-inspector')).toBeVisible();
    await menuShowPanel(hook, 'inspector');
    const drawer = editor.getByTestId('panel-drawer');
    await expect(drawer.locator('[data-slot="inspector"]')).toBeVisible();
    await editor.getByTestId('panel-drawer-close').click();
    // a centre tab closed in the narrow dock (its close action shows on the active tab)
    await activateTab(editor, 'Scene view');
    await dockTab(editor, 'Scene view').locator('.dv-default-tab-action').click();
    await expect(dockTab(editor, 'Scene view')).toHaveCount(0);

    // wide again: the wide dock as it was (Inspector still closed, Scene view there)
    await setEditorSize(hook, { width: 1440, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('off');
    await expect(dockTab(editor, 'Scene view')).toBeVisible();
    await expect(dockTab(editor, 'Inspector')).toHaveCount(0);
    // narrow again: the narrow dock is derived, the closed Scene view is back
    await setEditorSize(hook, { width: 760, height: 900 });
    await expect.poll(() => narrowState(editor)).toBe('rail');
    await expect(dockTab(editor, 'Scene view')).toBeVisible();
  } finally {
    const close = editor.getByTestId('panel-drawer-close');
    if ((await close.count()) > 0) await close.click();
    await setEditorSize(hook, { width: 1440, height: 900 });
    await restoreInspector(hook);
    await activateTab(editor, 'Code');
    await setEditorSize(hook, was);
  }
});

test('V01: the error strip names a failing function that is not shown; its button shows it', async ({
  hook,
}) => {
  const { editor } = hook;
  const GRADE = 'post.grade';
  const fnApply = (id: string, text: string) =>
    editor.evaluate(([i, t]) => window.__renderRiffTest!.functions!.apply(i!, t!), [
      id,
      text,
    ] as const);
  const active = () => editor.evaluate(() => window.__renderRiffTest!.functions!.active());
  const was = await active();
  const others = editor.getByTestId('error-strip-others');
  try {
    expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
    await expect(others).toHaveCount(0);
    const bad = 'vec3 grade(vec3 color, vec2 uv) {\n    return nope * 0.5;\n}\n';
    expect((await fnApply(GRADE, bad)).status).toBe('compile-failed');
    await expect(others).toBeVisible();
    await expect(others).toContainText('1 other function failing:');
    await expect(others).toContainText('last good still running');
    await expect(editor.getByTestId('error-strip')).toHaveCount(0); // the shown function is fine
    await others.getByTestId('error-strip-show-other').click();
    await expect.poll(active).toBe(GRADE);
    await expect(editor.getByTestId('error-strip')).toBeVisible(); // now the shown one's error
    await expect(others).toHaveCount(0);
  } finally {
    expect((await fnApply(GRADE, DEFAULT_GRADE_GLSL)).status).toBe('applied');
    await editor.evaluate((id) => window.__renderRiffTest!.functions!.select(id), was);
    await expect.poll(active).toBe(was);
    await expect(others).toHaveCount(0);
  }
});
