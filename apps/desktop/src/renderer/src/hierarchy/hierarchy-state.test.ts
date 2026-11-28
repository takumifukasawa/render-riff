// @vitest-environment jsdom
// SC03: where the focus is decides whether the scene keys run (undo / redo outside the code editor
// and text fields; delete / duplicate / rename inside the Hierarchy panel), and the scene key rows
// dispatch to their commands only when enabled.
import { describe, expect, it, vi } from 'vitest';
import { parseChord } from '../commands/chord';
import { keymapFor } from '../commands/keymap';
import { createCommandRegistry, registerCommand } from '../commands/registry';
import { dispatchKey } from '../commands/window-commands';
import {
  createHierarchyState,
  entityItems,
  focusScope,
  selectedEntityIds,
  setRenaming,
  subscribeHierarchyState,
} from './hierarchy-state';

function dom(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body;
}

describe('focusScope', () => {
  it('code editor, text fields, the hierarchy, elsewhere', () => {
    const b = dom(`
      <div class="cm-editor"><div id="cm" contenteditable="true"></div></div>
      <input id="text" type="text"><input id="range" type="range"><textarea id="ta"></textarea>
      <div data-slot="hierarchy"><div id="tree" tabindex="0"></div><input id="rename"></div>
      <button id="btn"></button>`);
    const at = (id: string) => focusScope(b.querySelector(`#${id}`));
    expect(at('cm')).toBe('code');
    expect(at('text')).toBe('text');
    expect(at('ta')).toBe('text');
    expect(at('range')).toBe('other'); // a slider has no text undo
    expect(at('tree')).toBe('hierarchy');
    expect(at('rename')).toBe('text');
    expect(at('btn')).toBe('other');
    expect(focusScope(null)).toBe('other');
  });
});

describe('hierarchy state', () => {
  it('renaming notifies on change only; entity selection helpers', () => {
    const s = createHierarchyState();
    const cb = vi.fn();
    subscribeHierarchyState(s, cb);
    setRenaming(s, 'a');
    setRenaming(s, 'a');
    setRenaming(s, null);
    expect(cb).toHaveBeenCalledTimes(2);
    expect(selectedEntityIds([...entityItems(['a', 'b']), { kind: 'light', id: 'l' }])).toEqual([
      'a',
      'b',
    ]);
  });
});

describe('scene keys (keymap rows)', () => {
  const ev = (key: string, m = '') => ({
    key,
    metaKey: m.includes('M'),
    ctrlKey: m.includes('C'),
    shiftKey: m.includes('S'),
    altKey: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  });
  const entries = keymapFor('editor').map((entry) => ({ entry, chord: parseChord(entry.key) }));

  it('run their commands when enabled, and leave the key alone when not', () => {
    for (const enabled of [true, false]) {
      const reg = createCommandRegistry();
      const runs: string[] = [];
      for (const id of [
        'scene.undo',
        'scene.redo',
        'scene.delete',
        'scene.duplicate',
        'scene.rename',
      ])
        registerCommand(reg, { id, title: id, run: () => runs.push(id), enabled: () => enabled });
      const cases: [ReturnType<typeof ev>, string][] = [
        [ev('z', 'M'), 'scene.undo'],
        [ev('z', 'C'), 'scene.undo'],
        [ev('Z', 'MS'), 'scene.redo'],
        [ev('Delete'), 'scene.delete'],
        [ev('Backspace'), 'scene.delete'],
        [ev('d', 'M'), 'scene.duplicate'],
        [ev('F2'), 'scene.rename'],
      ];
      for (const [e, id] of cases) {
        expect(dispatchKey(reg, entries, e, 'mac'), e.key).toBe(enabled ? id : null);
        expect(e.preventDefault).toHaveBeenCalledTimes(enabled ? 1 : 0);
      }
      expect(runs).toEqual(enabled ? cases.map(([, id]) => id) : []);
    }
  });
});
