import { describe, expect, it, vi } from 'vitest';
import { buildMenuTemplate } from './menu';
import { itemAtPath, menuModelOf, runMenuPath, type MenuItemLike } from './app-menu-model';

/** A fake Electron Menu built from our own template (roles get a label, like Electron's). */
const ROLE_LABEL: Record<string, string> = {
  quit: 'Quit',
  editMenu: 'Edit',
  window: 'Window',
  reload: 'Reload',
  forceReload: 'Force Reload',
  toggleDevTools: 'Toggle Developer Tools',
  togglefullscreen: 'Toggle Full Screen',
  minimize: 'Minimize',
  zoom: 'Zoom',
  close: 'Close',
};
type Tpl = {
  label?: string;
  role?: string;
  type?: string;
  accelerator?: string;
  enabled?: boolean;
  click?: () => void;
  submenu?: Tpl[];
  visible?: boolean;
};
function fake(t: Tpl): MenuItemLike {
  const sub = t.role === 'editMenu' ? [{ role: 'copy' }, { role: 'paste' }] : t.submenu;
  return {
    label: t.label ?? ROLE_LABEL[t.role ?? ''] ?? t.role ?? '',
    type: t.type ?? (sub ? 'submenu' : 'normal'),
    enabled: t.enabled ?? true,
    visible: t.visible ?? true,
    accelerator: t.accelerator,
    submenu: sub ? { items: sub.map(fake) } : null,
    click: () => t.click?.(),
  };
}
const menuOf = (
  isMac: boolean,
  over: Parameters<typeof buildMenuTemplate> = [isMac, () => {}],
) => ({
  items: (buildMenuTemplate(...over) as Tpl[]).map(fake),
});

describe('menu model for the in-window menu (UI04)', () => {
  it('mirrors the installed menu: same top-level menus, entries and accelerators', () => {
    const menu = menuOf(false);
    const model = menuModelOf(menu, 'win32');
    expect(model.map((m) => m.label)).toEqual(menu.items.map((i) => i.label));
    expect(model.map((m) => m.label)).toEqual(['File', 'Edit', 'View', 'Window']);
    const file = model.find((m) => m.label === 'File')!;
    const labels = file.entries.map((e) => (e.kind === 'item' ? e.label : '-'));
    expect(labels.slice(0, 2)).toEqual(['New Project...', 'Open Project...']);
    expect(file.entries[0]).toMatchObject({ kind: 'item', shortcut: 'Ctrl+Shift+N' });
    expect(file.entries[1]).toMatchObject({ shortcut: 'Ctrl+O' });
    const view = model.find((m) => m.label === 'View')!;
    expect(view.entries[0]).toMatchObject({ label: 'Stage 3 camera view' });
    expect(view.entries.some((e) => e.kind === 'separator')).toBe(true);
    // nested: File > Open Recent, Window > Panels
    const recent = file.entries.find((e) => e.kind === 'item' && e.label === 'Open Recent');
    expect(recent).toMatchObject({ kind: 'item', submenu: expect.any(Array) });
    const panels = model
      .find((m) => m.label === 'Window')!
      .entries.find((e) => e.kind === 'item' && e.label === 'Panels');
    expect(panels?.kind === 'item' && panels.submenu?.length).toBeGreaterThan(3);
  });

  it('every File entry of the application menu is in the model (nothing is dropped)', () => {
    const menu = menuOf(false);
    const file = menu.items.find((i) => i.label === 'File')!;
    const modelFile = menuModelOf(menu, 'linux')[0]!;
    expect(modelFile.entries).toHaveLength(file.submenu!.items.length);
  });

  it('runs an item by path (File > New Project...), never a separator, disabled or submenu item', () => {
    const onCommand = vi.fn();
    const menu = menuOf(false, [
      false,
      () => {},
      'render-riff',
      () => {},
      () => {},
      () => {},
      { recent: [], onCommand, onRemoveMissing: () => {}, onClearRecent: () => {} },
    ]);
    expect(runMenuPath(menu, [0, 0], null, null)).toBe(true);
    expect(onCommand).toHaveBeenCalledWith({ command: 'project.new' });
    const sepIndex = menuModelOf(menu, 'linux')[0]!.entries.findIndex(
      (e) => e.kind === 'separator',
    );
    expect(runMenuPath(menu, [0, sepIndex], null, null)).toBe(false);
    const recentIndex = menuModelOf(menu, 'linux')[0]!.entries.findIndex(
      (e) => e.kind === 'item' && e.label === 'Open Recent',
    );
    expect(runMenuPath(menu, [0, recentIndex], null, null)).toBe(false); // opens a submenu
    expect(onCommand).toHaveBeenCalledTimes(1);
  });

  it('refuses a made-up path', () => {
    const menu = menuOf(false);
    for (const p of [[], [0], [99, 0], [0, 99], [-1, 0], [0, 1.5], 'x', null, [0, 0, 0, 0, 0, 0]])
      expect(itemAtPath(menu, p), JSON.stringify(p)).toBeNull();
  });

  it('hidden items are left out of the model and the path indices', () => {
    const menu = {
      items: [fake({ label: 'M', submenu: [{ label: 'a', visible: false }, { label: 'b' }] })],
    };
    expect(menuModelOf(menu, 'linux')[0]!.entries).toEqual([
      { kind: 'item', label: 'b', enabled: true },
    ]);
    expect(itemAtPath(menu, [0, 0])?.label).toBe('b');
  });

  it('drops mnemonic ampersands and shows Cmd on macOS', () => {
    const menu = {
      items: [fake({ label: '&File', submenu: [{ label: 'E&xit', accelerator: 'CmdOrCtrl+Q' }] })],
    };
    expect(menuModelOf(menu, 'darwin')).toEqual([
      {
        label: 'File',
        entries: [{ kind: 'item', label: 'Exit', enabled: true, shortcut: 'Cmd+Q' }],
      },
    ]);
  });
});
