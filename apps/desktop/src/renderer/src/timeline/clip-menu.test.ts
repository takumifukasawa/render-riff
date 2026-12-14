import { describe, expect, it } from 'vitest';
import { copyClip } from './clip-edit';
import { clipMenuAction, clipMenuItems, gapMenuItems } from './clip-menu';
import { gestureAsset, TPF } from './gesture-fixtures';

const ref = { trackId: 'mv', clipId: 'c1' }; // [4000, 12000), ease in 800 / out 400
const sc = (command: string) => (command === 'timeline.splitClip' ? 'Mod+Shift+D' : '');

describe('clipMenuItems', () => {
  it('lists the clip operations with their shortcut; all enabled where the operation applies', () => {
    const items = clipMenuItems(gestureAsset(), TPF, ref, 8000, sc);
    expect(items.filter((i) => !i.separator).map((i) => i.id)).toEqual([
      'split',
      'trimStart',
      'trimEnd',
      'duplicate',
      'copy',
      'delete',
    ]);
    expect(items[0]).toMatchObject({
      id: 'split',
      label: 'Split at playhead',
      shortcut: 'Mod+Shift+D',
    });
    expect(items.find((i) => i.id === 'split')!.enabled).toBeUndefined();
    expect(items.find((i) => i.id === 'trimEnd')!.enabled).toBeUndefined();
  });

  it('a disabled item carries the refusal message as its reason', () => {
    const items = clipMenuItems(gestureAsset(), TPF, ref, 4000, sc);
    expect(items[0]).toMatchObject({
      id: 'split',
      enabled: false,
      reason: "the playhead is on the clip's edge",
    });
    const far = clipMenuItems(gestureAsset(), TPF, ref, 90000, sc);
    expect(far[0]).toMatchObject({ enabled: false, reason: 'the playhead is outside the clip' });
  });
});

describe('gapMenuItems', () => {
  it('Add clip here in a gap; Paste only with a clipboard', () => {
    const a = gestureAsset();
    const none = gapMenuItems(a, TPF, 'mv', 15000, null, sc);
    expect(none.map((i) => i.id)).toEqual(['add']);
    expect(none[0]!.enabled).toBeUndefined();
    const board = copyClip(a, ref);
    if (!board.ok) throw new Error(board.message);
    const both = gapMenuItems(a, TPF, 'mv', 15000, board.clipboard, sc);
    expect(both.map((i) => i.id)).toEqual(['add', 'paste']);
  });

  it('inside a clip the add item is disabled with the reason', () => {
    const [add] = gapMenuItems(gestureAsset(), TPF, 'mv', 6000, null, sc);
    expect(add).toMatchObject({
      id: 'add',
      enabled: false,
      reason: 'the playhead is inside a clip',
    });
  });
});

describe('clipMenuAction', () => {
  it('maps items to the CL2 commands', () => {
    expect(clipMenuAction('split', { clip: ref })).toEqual({
      command: 'timeline.splitClip',
      args: { track: 'mv', clip: 'c1' },
    });
    expect(clipMenuAction('delete', {})).toEqual({ command: 'timeline.deleteSelection' });
    expect(clipMenuAction('add', { trackId: 'mv', tick: 15000 })).toEqual({
      command: 'timeline.addClip',
      args: { track: 'mv', tick: 15000 },
    });
    expect(clipMenuAction('add', {})).toBeNull();
    expect(clipMenuAction('nope', { clip: ref })).toBeNull();
  });
});
