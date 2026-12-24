import { describe, expect, it, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';
import { STAGE3_TOGGLE_ACCELERATOR } from '../shared/stage3-toggle';
import { PANELS } from '../shared/panels';
import {
  buildMenuTemplate,
  panelMenuItemId,
  PROJECT_CLEAR_RECENT_ITEM_ID,
  PROJECT_NEW_ITEM_ID,
  PROJECT_OPEN_ITEM_ID,
  PROJECT_RECENT_ITEM_ID,
  PROJECT_REMOVE_MISSING_ITEM_ID,
  projectRecentItemId,
  SCENE_NEW_ITEM_ID,
  SCENE_OPEN_ITEM_ID,
  EXPORT_WEB_ITEM_ID,
  STAGE3_ACCELERATOR,
} from './menu';

describe('application menu', () => {
  it('View has the stage-3 item with the shared accelerator', () => {
    const toggle = vi.fn();
    const view = buildMenuTemplate(true, toggle).find((m) => m.label === 'View');
    const sub = view?.submenu as { id?: string; accelerator?: string; click?: () => void }[];
    const item = sub.find((i) => i.id === 'stage3-toggle');
    expect(item?.accelerator).toBe(STAGE3_ACCELERATOR);
    expect(STAGE3_ACCELERATOR).toBe(STAGE3_TOGGLE_ACCELERATOR);
    item?.click?.();
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('MS1: Reload / Force Reload go through main (the editor asks about unsaved text first)', () => {
    const seen: unknown[][] = [];
    const t = buildMenuTemplate(
      true,
      () => {},
      undefined,
      undefined,
      undefined,
      undefined,
      [],
      (...a) => seen.push(a),
    );
    const view = t.find((m) => m.label === 'View')!.submenu as MenuItemConstructorOptions[];
    const item = (id: string) => view.find((i) => i.id === id)!;
    expect(item('view-reload').accelerator).toBe('CmdOrCtrl+R');
    expect(item('view-force-reload').accelerator).toBe('Shift+CmdOrCtrl+R');
    const win = {} as never;
    item('view-reload').click!({} as never, win, {} as never);
    item('view-force-reload').click!({} as never, win, {} as never);
    expect(seen).toEqual([
      [win, false],
      [win, true],
    ]);
  });

  it('has the macOS app menu only on macOS', () => {
    expect(buildMenuTemplate(true, () => {}).some((m) => m.label === 'render-riff')).toBe(true);
    expect(buildMenuTemplate(false, () => {}).some((m) => m.label === 'render-riff')).toBe(false);
  });

  it('Window > Panels lists every panel; an item asks the editor to show it (U07)', () => {
    for (const mac of [true, false]) {
      const show = vi.fn();
      const win = buildMenuTemplate(mac, () => {}, 'render-riff', show).find(
        (m) => m.role === 'window',
      );
      const sub = win?.submenu as { id?: string; label?: string; submenu?: unknown }[];
      const panels = sub.find((i) => i.id === 'panels');
      expect(panels?.label).toBe('Panels');
      const items = panels?.submenu as { id?: string; label?: string; click?: () => void }[];
      expect(items.map((i) => i.label)).toEqual(PANELS.map((p) => p.title));
      expect(items.map((i) => i.id)).toEqual(PANELS.map((p) => panelMenuItemId(p.id)));
      items.find((i) => i.id === 'panel:console')?.click?.();
      expect(show).toHaveBeenCalledWith('console');
    }
  });

  it('Window > Panels leaves out the panel of a plugin that is off (decision 0042)', () => {
    const win = buildMenuTemplate(
      true,
      () => {},
      'render-riff',
      () => {},
      () => {},
      undefined,
      ['render-riff/iphone'],
    ).find((m) => m.role === 'window');
    const sub = win?.submenu as { id?: string; submenu?: unknown }[];
    const items = sub.find((i) => i.id === 'panels')?.submenu as { id?: string }[];
    expect(items.map((i) => i.id)).not.toContain(panelMenuItemId('source'));
    expect(items).toHaveLength(PANELS.length - 1);
  });

  it('SM01: Window has no Scene Monitor Window (removed, decision 0018 Q152)', () => {
    for (const mac of [true, false]) {
      const win = buildMenuTemplate(mac, () => {}).find((m) => m.role === 'window');
      const sub = win?.submenu as { id?: string; label?: string }[];
      expect(sub.some((i) => i.id === 'scene-monitor' || /Scene Monitor/.test(i.label ?? ''))).toBe(
        false,
      );
    }
  });

  describe('PJ02: File > projects', () => {
    type Item = {
      id?: string;
      label?: string;
      enabled?: boolean;
      accelerator?: string;
      registerAccelerator?: boolean;
      click?: () => void;
      submenu?: Item[];
    };
    const recent = [
      { path: '/p/a', name: 'A', exists: true },
      { path: '/p/b', name: 'B', exists: false },
    ];
    const build = (mac = true, r = recent) => {
      const onCommand = vi.fn();
      const onRemoveMissing = vi.fn();
      const onClearRecent = vi.fn();
      const file = buildMenuTemplate(
        mac,
        () => {},
        'render-riff',
        () => {},
        () => {},
        { recent: r, onCommand, onRemoveMissing, onClearRecent },
      ).find((m) => m.label === 'File');
      return { items: file?.submenu as Item[], onCommand, onRemoveMissing, onClearRecent };
    };

    it('New / Open ask the editor to run the command; the chords are shown, not registered', () => {
      const { items, onCommand } = build();
      const n = items.find((i) => i.id === PROJECT_NEW_ITEM_ID);
      const o = items.find((i) => i.id === PROJECT_OPEN_ITEM_ID);
      expect(n?.label).toBe('New Project...');
      expect(o?.label).toBe('Open Project...');
      expect(n?.accelerator).toBe('CmdOrCtrl+Shift+N');
      expect(o?.accelerator).toBe('CmdOrCtrl+O');
      expect(n?.registerAccelerator).toBe(false);
      expect(o?.registerAccelerator).toBe(false);
      n?.click?.();
      o?.click?.();
      expect(onCommand).toHaveBeenNthCalledWith(1, { command: 'project.new' });
      expect(onCommand).toHaveBeenNthCalledWith(2, { command: 'project.open' });
    });

    it('PF02 F8: New Scene... / Open Scene... ask the editor to run the scene commands', () => {
      const { items, onCommand } = build();
      const n = items.find((i) => i.id === SCENE_NEW_ITEM_ID);
      const o = items.find((i) => i.id === SCENE_OPEN_ITEM_ID);
      expect(n?.label).toBe('New Scene...');
      expect(o?.label).toBe('Open Scene...');
      n?.click?.();
      o?.click?.();
      expect(onCommand).toHaveBeenNthCalledWith(1, { command: 'scene.new' });
      expect(onCommand).toHaveBeenNthCalledWith(2, { command: 'scene.open' });
    });

    it('F6-8: Export Web Player... asks the editor to run export.webPlayer', () => {
      const { items, onCommand } = build();
      const x = items.find((i) => i.id === EXPORT_WEB_ITEM_ID);
      expect(x?.label).toBe('Export Web Player...');
      x?.click?.();
      expect(onCommand).toHaveBeenCalledWith({ command: 'export.webPlayer' });
    });

    it('Open Recent lists the folders (a missing one is greyed) with Remove Missing / Clear', () => {
      const { items, onCommand, onRemoveMissing, onClearRecent } = build();
      const sub = items.find((i) => i.id === PROJECT_RECENT_ITEM_ID)?.submenu as Item[];
      const [a, b] = [
        sub.find((i) => i.id === projectRecentItemId(0)),
        sub.find((i) => i.id === projectRecentItemId(1)),
      ];
      expect(a?.enabled).toBe(true);
      expect(b?.enabled).toBe(false);
      expect(b?.label).toMatch(/missing/);
      a?.click?.();
      expect(onCommand).toHaveBeenCalledWith({ command: 'project.openRecent', path: '/p/a' });
      sub.find((i) => i.id === PROJECT_REMOVE_MISSING_ITEM_ID)?.click?.();
      sub.find((i) => i.id === PROJECT_CLEAR_RECENT_ITEM_ID)?.click?.();
      expect(onRemoveMissing).toHaveBeenCalledTimes(1);
      expect(onClearRecent).toHaveBeenCalledTimes(1);
    });

    it('with nothing recent the Remove / Clear items are greyed; Quit is in File off macOS', () => {
      const { items } = build(false, []);
      const sub = items.find((i) => i.id === PROJECT_RECENT_ITEM_ID)?.submenu as Item[];
      expect(sub.every((i) => i.enabled === false)).toBe(true);
      expect(items.some((i) => (i as { role?: string }).role === 'quit')).toBe(true);
      expect(build(true, []).items.some((i) => (i as { role?: string }).role === 'quit')).toBe(
        false,
      );
    });
  });
});
