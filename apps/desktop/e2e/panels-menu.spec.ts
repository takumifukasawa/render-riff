// PNL01: Window > Panels > Scene view / Game view ends with that tab in the Production layout,
// visible and active, whatever the saved layout state holds (each case starts the app on its own
// user data with a seeded `ui-layout.json`): a fresh profile, the tabs closed in the saved
// Production dock, a Show dock stored as Production (code over the deck: Production looked like
// Show, its centre group held only the code), a saved grid whose group with the tabs is hidden.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, launchApp, test, type Launched } from './fixtures';
import { activateTab, dockShown, dockTab, menuShowPanel, toLayout, uiLayout } from './ui';

test.describe.configure({ mode: 'serial' });

type Dock = { grid: { root: unknown }; panels: Record<string, unknown> };
type State = {
  version: number;
  active: string;
  docks: { production?: Dock; show?: Dock };
  closed?: Record<string, string[]>;
};

/** Window > Panels > `id`; then the tab `title` is the active one in Production, with a size. */
async function expectMenuShows(app: Launched, id: string, title: string): Promise<void> {
  const { editor } = app.hook;
  await menuShowPanel(app.hook, id);
  await expect.poll(() => uiLayout(editor)).toBe('production');
  await expect.poll(() => dockShown(editor)).toBe('production:off');
  await expect(dockTab(editor, title)).toHaveClass(/dv-active-tab/);
  await expect
    .poll(async () => (await editor.locator(`[data-panel="${id}"]`).boundingBox())?.height ?? 0)
    .toBeGreaterThan(50);
}

const titles = (p: Page) => p.locator('.dv-tab').allTextContents();

test('PNL01: Window > Panels > Scene view / Game view from any saved layout', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-pnl01-'));
  const file = join(userData, 'ui-layout.json');
  const read = () => JSON.parse(readFileSync(file, 'utf8')) as State;
  const savedActive = () => {
    try {
      return read().active;
    } catch {
      return null; // not written yet (the save is debounced)
    }
  };
  const seed = (s: State) => writeFileSync(file, JSON.stringify(s));
  const withApp = async (body: (app: Launched) => Promise<void>) => {
    const app = await launchApp({ userData });
    try {
      await body(app);
    } finally {
      await app.close();
    }
  };
  try {
    // a fresh profile, from Show; then close both tabs (saved closed with the Production dock)
    await withApp(async (app) => {
      await toLayout(app.hook.editor, 'show');
      await expectMenuShows(app, 'scene-view', 'Scene view');
      await toLayout(app.hook.editor, 'show');
      await expectMenuShows(app, 'game-view', 'Game view');
      for (const t of ['Scene view', 'Game view']) {
        await activateTab(app.hook.editor, t);
        await dockTab(app.hook.editor, t).locator('.dv-default-tab-action').click();
        await expect(dockTab(app.hook.editor, t)).toHaveCount(0);
      }
      await toLayout(app.hook.editor, 'show');
      await expect.poll(savedActive).toBe('show');
    });
    const fresh = read();
    expect(fresh.closed?.['production']).toEqual(['scene-view', 'game-view']);

    // closed in the saved Production dock: re-added next to the code, from Show
    await withApp(async (app) => {
      await expect.poll(() => uiLayout(app.hook.editor)).toBe('show');
      await expectMenuShows(app, 'scene-view', 'Scene view');
      await expectMenuShows(app, 'game-view', 'Game view');
    });

    // a Show dock stored as Production: Production is its default again
    const showDock = fresh.docks.show!;
    expect(Object.keys(showDock.panels).sort()).toEqual(['code', 'show-deck']);
    const others = ['project', 'hierarchy', 'source', 'scene-view', 'game-view', 'console'];
    const rest = ['timeline', 'developer', 'frame-debugger', 'stage3', 'inspector'];
    seed({
      ...fresh,
      active: 'show',
      docks: { ...fresh.docks, production: showDock },
      closed: { production: [...others, ...rest], show: [] },
    });
    await withApp(async (app) => {
      await expectMenuShows(app, 'scene-view', 'Scene view');
      expect(await titles(app.hook.editor)).not.toContain('Deck');
      expect(await titles(app.hook.editor)).toEqual(
        expect.arrayContaining(['Code', 'Game view', 'Project', 'Inspector']),
      );
    });

    // a saved grid whose group with the tabs is hidden: shown
    // (from the first run's Production dock: step 3's dock is re-saved only on a later change)
    const prod = structuredClone(fresh.docks.production!);
    type Node = { type: string; data: unknown; size?: number; visible?: boolean };
    const codeBranch = (n: Node): Node[] | null => {
      if (n.type !== 'branch') return null;
      const kids = n.data as Node[];
      if (
        kids.some(
          (k) => k.type === 'leaf' && (k.data as { views: string[] }).views.includes('code'),
        )
      )
        return kids;
      for (const k of kids) {
        const r = codeBranch(k);
        if (r) return r;
      }
      return null;
    };
    const column = codeBranch(prod.grid.root as unknown as Node)!;
    const at = column.findIndex(
      (k) => k.type === 'leaf' && (k.data as { views: string[] }).views.includes('code'),
    );
    column[at]!.data = { views: ['code'], activeView: 'code', id: '1' };
    column.splice(at + 1, 0, {
      type: 'leaf',
      data: { views: ['scene-view', 'game-view'], activeView: 'scene-view', id: '9' },
      size: 0,
      visible: false,
    });
    seed({ ...fresh, active: 'show', docks: { ...fresh.docks, production: prod }, closed: {} });
    await withApp(async (app) => {
      await expectMenuShows(app, 'scene-view', 'Scene view');
      await expectMenuShows(app, 'game-view', 'Game view');
    });
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
