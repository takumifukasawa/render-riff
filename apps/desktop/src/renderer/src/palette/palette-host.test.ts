// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCommandRegistry, registerCommand, registerCommands } from '../commands/registry';
import { enumArgSchema, objectArgSchema } from '../commands/args-schema';
import {
  buildEntries,
  closePalette,
  disabledReasonOf,
  getPaletteState,
  openPalette,
  loadRecents,
  togglePalette,
  withFocusAt,
} from './palette-host';

afterEach(() => {
  closePalette();
  document.body.innerHTML = '';
});

describe('withFocusAt', () => {
  it('shows the given element as the focus inside, and restores the real one after', () => {
    document.body.innerHTML = '<input id="a"><input id="b">';
    const a = document.getElementById('a')!;
    const b = document.getElementById('b')!;
    b.focus();
    expect(withFocusAt(a, () => document.activeElement?.id)).toBe('a');
    expect(document.activeElement?.id).toBe('b');
  });
  it('restores the focus when the callback throws', () => {
    document.body.innerHTML = '<input id="a"><input id="b">';
    const b = document.getElementById('b')!;
    b.focus();
    expect(() =>
      withFocusAt(document.getElementById('a'), () => {
        throw new Error('x');
      }),
    ).toThrow('x');
    expect(document.activeElement?.id).toBe('b');
  });
});

describe('buildEntries checked (D14)', () => {
  it('carries the command checked state (null when it has none)', () => {
    const reg = createCommandRegistry();
    registerCommands(reg, [
      { id: 'a.on', title: 'A', run: () => {}, checked: () => true },
      { id: 'a.plain', title: 'B', run: () => {} },
    ]);
    const e = buildEntries(reg, undefined, false).filter((x) => x.kind === 'command');
    expect(e.find((x) => x.id === 'a.on')).toMatchObject({ checked: true });
    expect(e.find((x) => x.id === 'a.plain')).toMatchObject({ checked: null });
  });
});

describe('buildEntries', () => {
  const reg = createCommandRegistry();
  registerCommand(reg, {
    id: 'editor.apply',
    title: 'Apply',
    run: () => {},
    enabled: () => false,
    disabledReason: 'Needs the code editor focused',
  });
  registerCommand(reg, { id: 'layout.toggle', title: 'Toggle layout', run: () => {} });
  registerCommand(reg, { id: 'palette.toggle', title: 'Command palette', run: () => {} });
  registerCommand(reg, {
    id: 'test.pick',
    title: 'Editor look',
    run: () => {},
    enabled: (a) => (a as { id: string }).id === 'b',
    args: { schema: objectArgSchema('id', enumArgSchema(['a', 'b'])) },
  });

  it('lists commands (not the palette itself) and the declared params', () => {
    const e = buildEntries(reg, { 'bloom.intensity': 2 }, false);
    expect(e.some((x) => x.id === 'palette.toggle')).toBe(false);
    expect(e.find((x) => x.id === 'layout.toggle')).toMatchObject({ disabled: null });
    const p = e.find((x) => x.id === 'bloom.intensity');
    expect(p).toMatchObject({ kind: 'param', current: 2, disabled: null });
  });
  it('greys a disabled command with its reason', () => {
    const e = buildEntries(reg, undefined, false);
    expect(e.find((x) => x.id === 'editor.apply')?.disabled).toMatch(/code editor/);
  });
  it('a command with an argument is enabled when any value is', () => {
    expect(buildEntries(reg, undefined, false).find((x) => x.id === 'test.pick')?.disabled).toBe(
      null,
    );
  });
  it('stage-3 params are disabled while the stage-3 view is closed', () => {
    const closed = buildEntries(reg, undefined, false).find((x) => x.id.startsWith('lighting.'));
    expect(closed?.disabled).toMatch(/stage-3/);
    expect(
      buildEntries(reg, undefined, true).find((x) => x.id === closed?.id)?.disabled,
    ).toBeNull();
  });
  it('reasons: the command own one wins, else the fallback (no prefix table)', () => {
    expect(disabledReasonOf({ id: 'a.b', disabledReason: 'mine' })).toBe('mine');
    expect(disabledReasonOf({ id: 'scene.delete' })).toMatch(/Not available/);
    expect(disabledReasonOf({ id: 'x.y' })).toMatch(/Not available/);
  });
});

describe('open state', () => {
  it('remembers the focused element and gives the focus back on close', () => {
    document.body.innerHTML = '<textarea id="code"></textarea><input id="p">';
    const code = document.getElementById('code')!;
    code.focus();
    const seen = vi.fn();
    openPalette();
    expect(getPaletteState().open).toBe(true);
    expect(getPaletteState().returnTo).toBe(code);
    document.getElementById('p')!.focus();
    seen(closePalette());
    expect(seen).toHaveBeenCalledWith(code);
    expect(document.activeElement).toBe(code);
    expect(getPaletteState().open).toBe(false);
  });
  it('PF02 F8: opens with a query (a File menu item names its command); closing forgets it', () => {
    openPalette({ query: 'scene.open ' });
    expect(getPaletteState().query).toBe('scene.open ');
    closePalette();
    expect(getPaletteState().query).toBe('');
    openPalette();
    expect(getPaletteState().query).toBe('');
    closePalette();
  });
  it('toggle opens then closes', () => {
    togglePalette();
    expect(getPaletteState().open).toBe(true);
    togglePalette();
    expect(getPaletteState().open).toBe(false);
  });
});

describe('loadRecents (UI09)', () => {
  it('drops the removed look.preset command from the saved recents and logs once', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    localStorage.setItem(
      'rr.palette.recent',
      JSON.stringify(['layout.toggle', 'look.preset', 'look.preset clear', 'panic.set']),
    );
    expect(loadRecents()).toEqual(['layout.toggle', 'panic.set']);
    expect(loadRecents()).toEqual(['layout.toggle', 'panic.set']);
    expect(info).toHaveBeenCalledTimes(1);
    info.mockRestore();
    localStorage.clear();
  });
});
