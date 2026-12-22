// @vitest-environment jsdom
// G3-5: the VFX panel's commands and keys. The keymap table, focus gating (outside the panel the
// commands are disabled and the scene undo runs; inside, the scene undo is off and Mod+Z reaches
// the effect; in a text field everything is off), and each row command's edit.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VfxGetResult } from '../../../shared/api/methods-vfx';
import { parseChord } from '../commands/chord';
import { KEYMAP, keymapFor } from '../commands/keymap';
import { createCommandRegistry } from '../commands/registry';
import { dispatchKey } from '../commands/window-commands';
import { startSceneEditCommands } from '../hierarchy/scene-edit-commands';
import { registerVfxCommands } from './commands';
import type { StackDoc, StackModuleInfo } from './model';
import * as store from './store';
import { VfxStackView } from './VfxStackPanel';

vi.mock('./store', async (orig) => {
  const real = await orig<typeof import('./store')>();
  return {
    ...real,
    applyVfxEdit: vi.fn(() => Promise.resolve(true)),
    undoVfxStack: vi.fn(() => Promise.resolve(true)),
    redoVfxStack: vi.fn(() => Promise.resolve(true)),
  };
});
vi.mock('../host/engine-client', () => ({
  getEngineClient: () => ({
    send: () => true,
    request: () => Promise.resolve({}),
    on: () => () => {},
  }),
}));
vi.mock('../scene/scene-boot', () => ({ getEditorScene: () => ({ store: {} }) }));
vi.mock('../scene/scene-store', async (orig) => ({
  ...(await orig<typeof import('../scene/scene-store')>()),
  canUndoEditorScene: () => true,
  canRedoEditorScene: () => true,
  editorSceneBusy: () => false,
  playingEditorScene: () => false,
  undoEditorScene: vi.fn(),
  redoEditorScene: vi.fn(),
}));
const sceneStore = await import('../scene/scene-store');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mod = (
  module: string,
  stage: StackModuleInfo['stage'],
  extra: Partial<StackModuleInfo> = {},
) => ({ module, stage, doc: '', reads: [], writes: [], params: [], ...extra }) as StackModuleInfo;

const MODULES: StackModuleInfo[] = [
  mod('PointEmitter', 'emitter'),
  mod('SpherePosition', 'initialize', { positionSource: true }),
  mod('ColorFromCapture', 'initialize'),
  mod('Drag', 'update'),
  mod('Turbulence', 'update'),
  mod('Points', 'render'),
];

const DOC: StackDoc = {
  emitter: [{ id: 'emit', module: 'PointEmitter' }],
  initialize: [
    { id: 'pos', module: 'SpherePosition' },
    { id: 'color', module: 'ColorFromCapture' },
  ],
  update: [
    { id: 'drag', module: 'Drag' },
    { id: 'turb', module: 'Turbulence' },
  ],
  render: [{ id: 'points', module: 'Points' }],
};

const GET = {
  name: 'fx',
  status: 'ok',
  effect: DOC,
  problems: [],
  lanes: [],
  canUndo: true,
  canRedo: true,
  modules: [],
} as unknown as VfxGetResult;

function makeStore(get: VfxGetResult = GET): store.VfxStackStore {
  const s = store.createVfxStackStore({ call: vi.fn(), send: vi.fn(() => true) });
  s.linked = true;
  s.state = { ...s.state, name: 'fx', status: 'ready', get, doc: DOC, modules: MODULES };
  return s;
}

const ev = (key: string, m = '') => ({
  key,
  metaKey: m.includes('M'),
  ctrlKey: m.includes('C'),
  shiftKey: m.includes('S'),
  altKey: m.includes('A'),
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
});

let host: HTMLDivElement;
let root: Root;
let offs: (() => void)[];
let s: store.VfxStackStore;
let reg: ReturnType<typeof createCommandRegistry>;
const entries = keymapFor('editor').map((entry) => ({ entry, chord: parseChord(entry.key) }));
const press = (key: string, m = '') => dispatchKey(reg, entries, ev(key, m), 'mac');
const row = (id: string) => host.querySelector<HTMLElement>(`.rr-vfx-module[data-id="${id}"]`)!;

/** An element outside the panel that can take the focus (the Hierarchy, the scene view). */
let outside: HTMLElement;

function focus(el: Element) {
  (el as HTMLElement).focus();
  expect(document.activeElement).toBe(el);
}

beforeEach(() => {
  host = document.createElement('div');
  outside = document.createElement('div');
  outside.tabIndex = 0;
  document.body.append(outside, host);
  root = createRoot(host);
  s = makeStore();
  act(() =>
    root.render(
      <VfxStackView
        s={s}
        st={s.state}
        effects={[{ name: 'fx', status: 'ok', lanes: [] }]}
        users={[]}
        onSelectEntity={() => {}}
      />,
    ),
  );
  reg = createCommandRegistry();
  offs = [startSceneEditCommands(reg), registerVfxCommands(reg, () => s)];
  vi.clearAllMocks();
});

afterEach(() => {
  for (const off of offs) off();
  act(() => root.unmount());
  host.remove();
  outside.remove();
});

describe('keymap rows (G3-5)', () => {
  it('the VFX rows are scope vfx, editor-only, and come before the scene row of their chord', () => {
    const vfx = KEYMAP.filter((e) => e.command.startsWith('vfx.'));
    expect(vfx.map((e) => [e.key, e.command])).toEqual([
      ['Mod+Z', 'vfx.undo'],
      ['Mod+Shift+Z', 'vfx.redo'],
      ['Alt+ArrowUp', 'vfx.moveUp'],
      ['Alt+ArrowDown', 'vfx.moveDown'],
      ['Delete', 'vfx.remove'],
      ['Backspace', 'vfx.remove'],
      ['Mod+D', 'vfx.duplicate'],
      ['Space', 'vfx.toggleEnabled'],
    ]);
    for (const e of vfx) {
      expect(e.scope).toBe('vfx');
      expect(e.windows).toEqual(['editor']);
    }
    const at = (cmd: string) => KEYMAP.findIndex((e) => e.command === cmd);
    expect(at('vfx.undo')).toBeLessThan(at('scene.undo'));
    expect(at('vfx.redo')).toBeLessThan(at('scene.redo'));
    expect(at('vfx.remove')).toBeLessThan(at('scene.delete'));
    expect(at('vfx.duplicate')).toBeLessThan(at('scene.duplicate'));
  });
});

describe('focus gating', () => {
  it('outside the panel the VFX commands are off and the scene undo runs', () => {
    focus(outside);
    for (const id of ['undo', 'redo', 'moveUp', 'moveDown', 'remove', 'duplicate', 'toggleEnabled'])
      expect(reg.commands.get(`vfx.${id}`)!.enabled!(), id).toBe(false);
    expect(press('z', 'M')).toBe('scene.undo');
    expect(sceneStore.undoEditorScene).toHaveBeenCalledTimes(1);
    expect(store.undoVfxStack).not.toHaveBeenCalled();
    expect(press('Z', 'MS')).toBe('scene.redo');
    expect(store.redoVfxStack).not.toHaveBeenCalled();
  });

  it('inside the panel Mod+Z / Mod+Shift+Z go to the effect and the scene undo is off', () => {
    focus(row('drag').querySelector('button')!);
    expect(press('z', 'M')).toBe('vfx.undo');
    expect(store.undoVfxStack).toHaveBeenCalledWith(s);
    expect(press('Z', 'MS')).toBe('vfx.redo');
    expect(store.redoVfxStack).toHaveBeenCalledWith(s);
    expect(sceneStore.undoEditorScene).not.toHaveBeenCalled();
    expect(sceneStore.redoEditorScene).not.toHaveBeenCalled();
  });

  it('the panel root itself counts (a click on empty space)', () => {
    focus(host.querySelector('[data-slot="vfx-stack"]')!);
    expect(press('z', 'M')).toBe('vfx.undo');
    expect(press('Delete')).toBeNull(); // no row focused: nothing to remove, scene.delete is off too
  });

  it('with nothing to undo the key does nothing (the scene undo stays off in the panel)', () => {
    s = makeStore({ ...GET, canUndo: false, canRedo: false } as VfxGetResult);
    focus(host.querySelector('[data-slot="vfx-stack"]')!);
    expect(press('z', 'M')).toBeNull();
    expect(sceneStore.undoEditorScene).not.toHaveBeenCalled();
  });

  it('in a text field of the panel every VFX and scene command is off', () => {
    const input = document.createElement('input');
    input.type = 'text';
    row('drag').append(input);
    focus(input);
    for (const id of ['undo', 'redo', 'moveUp', 'moveDown', 'remove', 'duplicate', 'toggleEnabled'])
      expect(reg.commands.get(`vfx.${id}`)!.enabled!(), id).toBe(false);
    expect(press('z', 'M')).toBeNull();
    expect(press('Backspace')).toBeNull();
    expect(sceneStore.undoEditorScene).not.toHaveBeenCalled();
    expect(store.undoVfxStack).not.toHaveBeenCalled();
  });
});

describe('row commands act on the focused row', () => {
  const focusRow = (id: string) => {
    const r = row(id);
    r.tabIndex = -1;
    focus(r);
  };

  it('Alt+Up / Alt+Down move it, Delete / Backspace remove it, Mod+D duplicates it', () => {
    focusRow('turb');
    expect(press('ArrowUp', 'A')).toBe('vfx.moveUp');
    expect(store.applyVfxEdit).toHaveBeenLastCalledWith(
      s,
      store.vfxStackOps(s).moveUp(DOC, 'update', 'turb'),
    );
    focusRow('drag');
    expect(press('ArrowDown', 'A')).toBe('vfx.moveDown');
    expect(store.applyVfxEdit).toHaveBeenLastCalledWith(
      s,
      store.vfxStackOps(s).moveDown(DOC, 'update', 'drag'),
    );
    expect(press('Delete')).toBe('vfx.remove');
    expect(store.applyVfxEdit).toHaveBeenLastCalledWith(
      s,
      store.vfxStackOps(s).removeModule(DOC, 'update', 'drag'),
    );
    expect(press('Backspace')).toBe('vfx.remove');
    expect(press('d', 'M')).toBe('vfx.duplicate');
    expect(store.applyVfxEdit).toHaveBeenLastCalledWith(
      s,
      store.vfxStackOps(s).duplicateModule(DOC, 'update', 'drag'),
    );
    expect(store.applyVfxEdit).toHaveBeenCalledTimes(5);
  });

  it('the focus on a control inside the row (a button of the row) still counts as that row', () => {
    focus(row('turb').querySelector('button')!);
    expect(reg.commands.get('vfx.remove')!.enabled!()).toBe(true);
  });

  it('Space toggles the row, but leaves a focused button / switch to its own click', () => {
    focusRow('turb');
    expect(press(' ')).toBe('vfx.toggleEnabled');
    expect(store.applyVfxEdit).toHaveBeenLastCalledWith(
      s,
      store.vfxStackOps(s).toggleEnabled(DOC, 'update', 'turb'),
    );
    focus(row('turb').querySelector('button, [role="switch"]')!);
    expect(reg.commands.get('vfx.toggleEnabled')!.enabled!()).toBe(false);
  });

  it('an op the row does not allow leaves the key off (the emitter cannot move or be removed)', () => {
    focusRow('emit');
    for (const id of ['moveUp', 'moveDown', 'remove', 'duplicate'])
      expect(reg.commands.get(`vfx.${id}`)!.enabled!(), id).toBe(false);
    expect(press('Delete')).toBeNull();
    expect(store.applyVfxEdit).not.toHaveBeenCalled();
  });

  it('the first row cannot move up, the last cannot move down', () => {
    focusRow('drag');
    expect(reg.commands.get('vfx.moveUp')!.enabled!()).toBe(false);
    focusRow('turb');
    expect(reg.commands.get('vfx.moveDown')!.enabled!()).toBe(false);
  });
});
