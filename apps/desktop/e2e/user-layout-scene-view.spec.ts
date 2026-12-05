// WS01: the Scene view is reachable in Production from a saved layout shaped like a user's (the
// user reported, after PNL01, that Production did not show it): the app starts on its own user data
// with that `ui-layout.json`; at the default width and at a narrow width (< 1000 px, the rail),
// Production shows the Scene view tab, and Window > Panels > Scene view brings it forward, visible,
// with the picture streaming in. The cause found: a tab hidden (another tab in front, a layout
// switch) and shown again at the same size kept its "hidden" status ("Waiting for output...")
// because the scene tab client did not notify on show / hide (scene-tab-client.ts); it showed at
// 1800 x 1100 in 3 of 4 runs, not at 1280 x 800.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, launchApp, test, type Hook } from './fixtures';
import { activateTab, dockShown, dockTab, menuShowPanel, uiLayout, waitDockForWidth } from './ui';

test.describe.configure({ mode: 'serial' });

type Leaf = {
  type: 'leaf';
  data: { views: string[]; activeView: string; id: string };
  size: number;
};
type Branch = { type: 'branch'; data: (Leaf | Branch)[]; size: number };

const leaf = (id: string, views: string[], activeView: string, size: number): Leaf => ({
  type: 'leaf',
  data: { views, activeView, id },
  size,
});
const TITLES: Record<string, string> = {
  hierarchy: 'Hierarchy',
  source: 'Source',
  code: 'Code',
  'scene-view': 'Scene view',
  'game-view': 'Game view',
  console: 'Console',
  timeline: 'Timeline',
  developer: 'Developer',
  'frame-debugger': 'Frame Debugger',
  stage3: 'Stage 3',
  project: 'Project',
  inspector: 'Inspector',
  'show-deck': 'Deck',
};
const panels = (ids: string[]) =>
  Object.fromEntries(
    ids.map((id) => [
      id,
      { id, contentComponent: id, tabComponent: 'props.defaultTabComponent', title: TITLES[id] },
    ]),
  );
const idsOf = (n: Leaf | Branch): string[] =>
  n.type === 'leaf' ? n.data.views : n.data.flatMap(idsOf);

/**
 * The shape of the user's saved file (2026-12-05): Production active; left Hierarchy / Source,
 * centre Code / Scene view / Game view (Scene view active) over the bottom group with Project moved
 * into it, right Inspector; saved at 1280 x 724; Show untouched.
 */
function userLayout() {
  const prodRoot: Branch = {
    type: 'branch',
    size: 724,
    data: [
      leaf('3', ['hierarchy', 'source'], 'hierarchy', 220),
      {
        type: 'branch',
        size: 700,
        data: [
          leaf('1', ['code', 'scene-view', 'game-view'], 'scene-view', 361),
          leaf(
            '2',
            ['console', 'timeline', 'developer', 'frame-debugger', 'stage3', 'project'],
            'project',
            363,
          ),
        ],
      },
      leaf('4', ['inspector'], 'inspector', 360),
    ],
  };
  const showRoot: Branch = {
    type: 'branch',
    size: 1280,
    data: [leaf('5', ['code'], 'code', 501), leaf('6', ['show-deck'], 'show-deck', 227)],
  };
  return {
    version: 1,
    active: 'production',
    docks: {
      production: {
        grid: { root: prodRoot, width: 1280, height: 724, orientation: 'HORIZONTAL' },
        panels: panels(idsOf(prodRoot)),
        activeGroup: '1',
      },
      show: {
        grid: { root: showRoot, width: 1280, height: 728, orientation: 'VERTICAL' },
        panels: panels(idsOf(showRoot)),
        activeGroup: '5',
      },
    },
    closed: { production: [], show: [] },
  };
}

async function setSize(hook: Hook, width: number, height: number): Promise<void> {
  await hook.app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      const win = BrowserWindow.getAllWindows().find((x) =>
        x.webContents.getURL().includes('role=editor'),
      )!;
      win.setContentSize(w!, h!);
    },
    [width, height],
  );
  await expect.poll(() => hook.editor.evaluate(() => window.innerWidth)).toBe(width);
  await waitDockForWidth(hook.editor);
}

/** The Scene view tab is the active one and its panel is on screen with a real size. */
async function expectSceneViewShown(editor: Page): Promise<void> {
  await expect(dockTab(editor, 'Scene view')).toHaveClass(/dv-active-tab/);
  const panel = editor.locator('[data-panel="scene-view"]');
  await expect(panel).toBeVisible();
  await expect
    .poll(async () => {
      const b = await panel.boundingBox();
      const w = await editor.evaluate(() => [window.innerWidth, window.innerHeight]);
      if (!b) return 'no box';
      if (b.height < 50 || b.width < 50) return `small ${b.width}x${b.height}`;
      if (b.x < 0 || b.y < 0 || b.x + b.width > w[0]! + 1 || b.y + b.height > w[1]! + 1)
        return `off screen ${JSON.stringify(b)}`;
      return 'ok';
    })
    .toBe('ok');
  // the picture streams into it (not "Output not running" / "Waiting for output"); a fresh
  // project starts with the stage-3 view closed (its notice has an Open button): open it once
  const view = editor.getByTestId('scene-view');
  await expect(view).toHaveAttribute('data-status', /^(live|stage3-closed)$/, { timeout: 20_000 });
  if ((await view.getAttribute('data-status')) === 'stage3-closed')
    await editor.getByTestId('scene-view-open-stage3').click();
  await expect(editor.getByTestId('scene-view')).toHaveAttribute('data-status', 'live', {
    timeout: 20_000,
  });
  await expect(editor.getByTestId('scene-view-canvas')).toBeVisible();
}

test("WS01: from a user's saved layout, Production shows the Scene view (default, wide and narrow)", async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-ws01-'));
  writeFileSync(join(userData, 'ui-layout.json'), JSON.stringify(userLayout()));
  try {
    const app = await launchApp({ userData });
    try {
      const { editor } = app.hook;
      await expect.poll(() => uiLayout(editor)).toBe('production');
      // the default window, a wide one (where the stale status showed), the narrow rail
      for (const [width, height] of [
        [1280, 800],
        [1800, 1100],
        [760, 800],
      ] as const) {
        await setSize(app.hook, width, height);
        const rail = width < 1000 ? 'rail' : 'off';
        await expect.poll(() => dockShown(editor)).toBe(`production:${rail}`);
        // the tab is there; the saved active tab (wide) or the centre group's first (narrow)
        await expect(dockTab(editor, 'Scene view')).toHaveCount(1);
        if (width >= 1000) await expectSceneViewShown(editor);
        // another tab in front, then Window > Panels > Scene view brings it forward
        await activateTab(editor, 'Code');
        await menuShowPanel(app.hook, 'scene-view');
        await expectSceneViewShown(editor);
        // and from Show
        await editor.keyboard.press('F5');
        await expect.poll(() => uiLayout(editor)).toBe('show');
        await expect.poll(() => dockShown(editor)).toBe('show:off');
        await menuShowPanel(app.hook, 'scene-view');
        await expect.poll(() => dockShown(editor)).toBe(`production:${rail}`);
        await expectSceneViewShown(editor);
      }
    } finally {
      await app.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
