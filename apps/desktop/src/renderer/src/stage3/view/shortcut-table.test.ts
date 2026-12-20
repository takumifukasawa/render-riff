import { describe, expect, it } from 'vitest';
import { matchChord, parseChord } from '../../commands/chord';
import { keymapFor, type WindowKind } from '../../commands/keymap';
import { fieldActionKey } from '../field/field';
import { freeCameraKey, isViewSwitch, stage3ActionKey } from './input';
import { chordOf, SHORTCUTS, shortcutHint, type ShortcutEntry } from './shortcut-table';

const ev = (s: ShortcutEntry) => ({
  key: s.shift ? s.key.toUpperCase() : s.key,
  code: `Key${s.key.toUpperCase()}`,
  metaKey: s.mod,
  ctrlKey: false,
  shiftKey: s.shift,
  altKey: s.alt,
});

/** Every handler that can claim a key event in a window (true = claims it). */
function claimers(s: ShortcutEntry, win: WindowKind = 'editor'): string[] {
  const x = ev(s);
  const editable = !s.plain;
  const out: string[] = [];
  if (isViewSwitch(x, editable)) out.push('stage3.viewSwitch.plain');
  if (!s.mod && !s.alt && !s.shift && freeCameraKey(x.key)) out.push(`camera:${x.key}`);
  if (stage3ActionKey(x, editable)) out.push(`action:${x.key}`);
  if (fieldActionKey(x as unknown as KeyboardEvent, editable)) out.push(`field:${x.key}`);
  const keymap = new Set(
    keymapFor(win)
      // TB5: panel-scoped rows (the Timeline's F / K / Space) act only with that panel focused
      .filter((r) => r.scope === undefined && matchChord(parseChord(r.key), x, 'mac'))
      .map((r) => `keymap:${r.command}`),
  );
  out.push(...keymap);
  return out;
}

describe('shortcut table', () => {
  it('has no two entries on the same chord, and no duplicate ids', () => {
    const chords = SHORTCUTS.map(chordOf);
    expect(new Set(chords).size).toBe(chords.length);
    const ids = SHORTCUTS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every chord is claimed by exactly one handler (editor window: where the hint is shown)', () => {
    for (const s of SHORTCUTS) {
      expect(claimers(s), `${s.id} (${chordOf(s)})`).toHaveLength(1);
    }
  });

  it('the output window (also takes stage-3 keys) never claims a chord twice', () => {
    for (const s of SHORTCUTS) {
      expect(claimers(s, 'output').length, `${s.id} (${chordOf(s)})`).toBeLessThanOrEqual(1);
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
