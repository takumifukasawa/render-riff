import { describe, expect, it } from 'vitest';
import { isLayoutToggle } from '../../layout/shortcuts';
import { isDebugViewToggle } from '../../capture/view/shortcut';
import { functionCycleStep } from '../../editor/functions/shortcut';
import { fieldActionKey } from '../field/field';
import { freeCameraKey, isStage3Toggle, isViewSwitch, stage3ActionKey } from './input';
import { chordOf, SHORTCUTS, shortcutHint, type ShortcutEntry } from './shortcut-table';

const ev = (s: ShortcutEntry) => ({
  key: s.shift ? s.key.toUpperCase() : s.key,
  code: `Key${s.key.toUpperCase()}`,
  metaKey: s.mod,
  ctrlKey: false,
  shiftKey: s.shift,
  altKey: s.alt,
});

/** Every handler that can claim a key event (true = claims it). */
function claimers(s: ShortcutEntry): string[] {
  const x = ev(s);
  const editable = !s.plain;
  const out: string[] = [];
  if (isStage3Toggle(x)) out.push('stage3.toggle');
  if (isViewSwitch(x, editable))
    out.push(s.mod ? 'stage3.viewSwitch.mod' : 'stage3.viewSwitch.plain');
  if (!s.mod && !s.alt && !s.shift && freeCameraKey(x.key)) out.push(`camera:${x.key}`);
  if (stage3ActionKey(x, editable)) out.push(`action:${x.key}`);
  if (fieldActionKey(x as unknown as KeyboardEvent, editable)) out.push(`field:${x.key}`);
  if (functionCycleStep(x) !== 0) out.push('editor.functionNext');
  if (isDebugViewToggle(x as unknown as KeyboardEvent)) out.push('capture.debug');
  if (isLayoutToggle(x as unknown as KeyboardEvent)) out.push('layout.toggle');
  return out;
}

describe('shortcut table', () => {
  it('has no two entries on the same chord, and no duplicate ids', () => {
    const chords = SHORTCUTS.map(chordOf);
    expect(new Set(chords).size).toBe(chords.length);
    const ids = SHORTCUTS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every chord is claimed by exactly one handler', () => {
    for (const s of SHORTCUTS) {
      expect(claimers(s), `${s.id} (${chordOf(s)})`).toHaveLength(1);
    }
  });

  it('does not use the macOS screenshot chord (Cmd+Shift+3/4/5)', () => {
    for (const s of SHORTCUTS) expect(['3', '4', '5']).not.toContain(s.key);
  });

  it('the hint lists every shortcut label', () => {
    const h = shortcutHint();
    for (const s of SHORTCUTS) expect(h).toContain(s.label);
  });
});
