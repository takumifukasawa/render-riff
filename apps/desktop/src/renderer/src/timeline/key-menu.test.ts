import { describe, expect, it } from 'vitest';
import { KEY_MENU_DELETE, keyMenuAction, keyMenuItems } from './key-menu';
import { clipBarTip } from './clip-menu';

describe('UX3 key menu', () => {
  it('keeps the CE5c tangent / interpolation items and ends with Delete key', () => {
    const items = keyMenuItems().filter((i) => !i.separator);
    expect(items.map((i) => i.id)).toEqual([
      'auto',
      'user',
      'break',
      'flat',
      'linear',
      'constant',
      'cubic',
      'ease',
      KEY_MENU_DELETE,
    ]);
    expect(items.at(-1)!.label).toBe('Delete key');
    // Delete is not a tangent / interpolation command: the panel runs timeline.deleteSelection
    expect(keyMenuAction(KEY_MENU_DELETE)).toBeUndefined();
  });
  it('the clip bar tooltip says edges trim', () => {
    expect(clipBarTip(() => '')).toContain('Drag edges to trim');
  });
});
