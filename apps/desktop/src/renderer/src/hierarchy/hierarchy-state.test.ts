// @vitest-environment jsdom
// SC03: where the focus is decides whether the scene keys run (undo / redo outside the code editor
// and text fields; delete / duplicate / rename inside the Hierarchy panel), and the scene key rows
// dispatch to their commands only when enabled.
import { describe, expect, it, vi } from 'vitest';
import { parseChord } from '../commands/chord';
import { keymapFor } from '../commands/keymap';
import { createCommandRegistry, registerCommand } from '../commands/registry';
import { addEscapeClaim } from '../kit/escape-claims';
import { dispatchKey } from '../commands/window-commands';
import {
  addSceneEditScope,
  createHierarchyState,
  entityItems,
  entityKeysEnabled,
  escapeDeselectEnabled,
  focusScope,
  sceneEditScopeOf,
  sceneEditScopeProps,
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
    expect(at('tree')).toBe('scene-edit');
    expect(at('rename')).toBe('text');
    expect(at('btn')).toBe('other');
    expect(focusScope(null)).toBe('other');
  });

  it('the scene view (SC04) is a scene edit scope through its props or a registered selector', () => {
    const attr = Object.entries(sceneEditScopeProps('scene-view'))
      .map(([k, v]) => `${k}="${v}"`)
      .join(' ');
    const b = dom(`
      <div ${attr}><canvas id="view" tabindex="0"></canvas></div>
      <div class="later-view"><div id="later" tabindex="0"></div></div>`);
    expect(focusScope(b.querySelector('#view'))).toBe('scene-edit');
    expect(sceneEditScopeOf(b.querySelector('#view'))).toBe('scene-view');
    expect(focusScope(b.querySelector('#later'))).toBe('other');
    const remove = addSceneEditScope({ name: 'later', selector: '.later-view' });
    expect(focusScope(b.querySelector('#later'))).toBe('scene-edit');
    expect(sceneEditScopeOf(b.querySelector('#later'))).toBe('later');
    remove();
    expect(focusScope(b.querySelector('#later'))).toBe('other');
  });

  it('the inspector (incl. its number fields) and menus are never scene edit scopes', () => {
    const b = dom(`
      <div data-slot="inspector">
        <div id="spin" role="spinbutton" tabindex="0"></div>
        <input id="typing" type="text"><button id="toggle"></button>
      </div>
      <div data-slot="hierarchy">
        <div data-slot="inspector"><div id="nested" role="spinbutton" tabindex="0"></div></div>
        <div role="menu"><button id="item" role="menuitem"></button></div>
      </div>`);
    const at = (id: string) => focusScope(b.querySelector(`#${id}`));
    expect(at('spin')).toBe('other');
    expect(at('typing')).toBe('text');
    expect(at('toggle')).toBe('other');
    expect(at('nested')).toBe('other');
    expect(at('item')).toBe('other');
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

describe('entity keys follow the focus (real predicate, real keymap rows)', () => {
  const entries = keymapFor('editor').map((entry) => ({ entry, chord: parseChord(entry.key) }));
  const press = (key: string, meta = false) => ({
    key,
    metaKey: meta,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  });

  it('Delete / Backspace / Mod+D / F2 run in the hierarchy and the scene view, never in the inspector', () => {
    document.body.innerHTML = `
      <div data-slot="hierarchy"><div id="tree" role="tree" tabindex="0"></div>
        <input id="rename" type="text"></div>
      <div data-scene-edit-scope="scene-view"><canvas id="view" tabindex="0"></canvas></div>
      <div data-slot="inspector">
        <div id="spin" role="spinbutton" tabindex="0"></div>
        <input id="typing" type="text" inputmode="decimal">
        <button id="toggle" aria-pressed="true"></button>
      </div>`;
    const reg = createCommandRegistry();
    const runs: string[] = [];
    for (const id of ['scene.delete', 'scene.duplicate', 'scene.rename'])
      registerCommand(reg, {
        id,
        title: id,
        run: () => runs.push(id),
        enabled: () => entityKeysEnabled(document.activeElement, true),
      });
    const keys = () => [press('Delete'), press('Backspace'), press('d', true), press('F2')];
    for (const [id, want] of [
      ['tree', true],
      ['view', true],
      ['rename', false],
      ['spin', false],
      ['typing', false],
      ['toggle', false],
    ] as const) {
      (document.getElementById(id) as HTMLElement).focus();
      expect(document.activeElement?.id).toBe(id);
      runs.length = 0;
      for (const e of keys()) {
        dispatchKey(reg, entries, e, 'mac');
        expect(e.preventDefault, `${id} ${e.key}`).toHaveBeenCalledTimes(want ? 1 : 0);
      }
      expect(runs.length, id).toBe(want ? 4 : 0);
    }
    // no selection: never
    (document.getElementById('tree') as HTMLElement).focus();
    expect(entityKeysEnabled(document.activeElement, false)).toBe(false);
  });
});

describe('Escape deselects (FX1, decision 0034 §2)', () => {
  const html = `
    <div data-slot="hierarchy"><div id="tree" role="tree" tabindex="0"></div>
      <input id="rename" type="text"></div>
    <div data-scene-edit-scope="scene-view"><canvas id="view" tabindex="0"></canvas></div>
    <div data-slot="inspector">
      <div id="spin" role="spinbutton" tabindex="0"></div>
      <input id="search" type="text"></div>
    <div data-slot="timeline"><div id="tl" tabindex="0"></div></div>
    <div id="other" tabindex="0"></div>`;
  const el = (id: string) => document.getElementById(id);

  it('works in the Hierarchy, the Scene view and the Inspector; not in text fields or elsewhere', () => {
    dom(html);
    for (const [id, want] of [
      ['tree', true],
      ['view', true],
      ['spin', true],
      ['rename', false],
      ['search', false],
      ['other', false],
    ] as const)
      expect(escapeDeselectEnabled(el(id), true), id).toBe(want);
  });

  it('does nothing with nothing selected', () => {
    dom(html);
    expect(escapeDeselectEnabled(el('tree'), false)).toBe(false);
  });

  it('yields to a menu / dialog, and to a claimed Escape (drag, Pilot)', () => {
    dom(`${html}<div role="menu"></div>`);
    expect(escapeDeselectEnabled(el('tree'), true)).toBe(false);
    dom(`${html}<div role="dialog"></div>`);
    expect(escapeDeselectEnabled(el('view'), true)).toBe(false);
    dom(html);
    let busy = true;
    const off = addEscapeClaim(() => busy);
    expect(escapeDeselectEnabled(el('view'), true)).toBe(false);
    busy = false;
    expect(escapeDeselectEnabled(el('view'), true)).toBe(true);
    off();
    busy = true;
    expect(escapeDeselectEnabled(el('view'), true)).toBe(true);
  });

  it('the keymap binds Escape to scene.deselect, run only when enabled', () => {
    const entries = keymapFor('editor').map((entry) => ({ entry, chord: parseChord(entry.key) }));
    for (const enabled of [true, false]) {
      const reg = createCommandRegistry();
      const run = vi.fn();
      registerCommand(reg, {
        id: 'scene.deselect',
        title: 'Deselect all',
        run,
        enabled: () => enabled,
      });
      const e = {
        key: 'Escape',
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      };
      expect(dispatchKey(reg, entries, e, 'mac')).toBe(enabled ? 'scene.deselect' : null);
      expect(e.preventDefault).toHaveBeenCalledTimes(enabled ? 1 : 0);
    }
  });
});
