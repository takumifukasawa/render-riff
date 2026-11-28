import { describe, expect, it, vi } from 'vitest';
import { STAGE3_TOGGLE_ACCELERATOR } from '../shared/stage3-toggle';
import { PANELS } from '../shared/panels';
import {
  buildMenuTemplate,
  panelMenuItemId,
  SCENE_MONITOR_ITEM_ID,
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

  it('SC08: Window > Scene Monitor Window asks the editor to flip the scene monitor', () => {
    const monitor = vi.fn();
    const win = buildMenuTemplate(
      true,
      () => {},
      'render-riff',
      () => {},
      monitor,
    ).find((m) => m.role === 'window');
    const sub = win?.submenu as { id?: string; label?: string; click?: () => void }[];
    const item = sub.find((i) => i.id === SCENE_MONITOR_ITEM_ID);
    expect(item?.label).toBe('Scene Monitor Window');
    item?.click?.();
    expect(monitor).toHaveBeenCalledTimes(1);
  });
});
