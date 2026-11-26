import { describe, expect, it, vi } from 'vitest';
import { STAGE3_TOGGLE_ACCELERATOR } from '../shared/stage3-toggle';
import { buildMenuTemplate, STAGE3_ACCELERATOR } from './menu';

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
});
