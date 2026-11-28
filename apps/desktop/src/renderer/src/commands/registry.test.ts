import { describe, expect, it, vi } from 'vitest';
import {
  createCommandRegistry,
  execCommand,
  findCommand,
  isEnabledCommand,
  listCommands,
  registerCommand,
} from './registry';

describe('command registry (U01)', () => {
  it('runs a registered command by id with its args', () => {
    const reg = createCommandRegistry();
    const run = vi.fn();
    registerCommand(reg, { id: 'look.preset', title: 'Editor look', run });
    expect(execCommand(reg, 'look.preset', { index: 2 })).toBe(true);
    expect(run).toHaveBeenCalledWith({ index: 2 });
    expect(findCommand(reg, 'look.preset')?.title).toBe('Editor look');
    expect(listCommands(reg).map((c) => c.id)).toEqual(['look.preset']);
  });

  it('unknown or disabled commands do not run and report false', () => {
    const reg = createCommandRegistry();
    const run = vi.fn();
    registerCommand(reg, {
      id: 'look.preset',
      title: 'Editor look',
      run,
      enabled: (a) => (a as { index: number }).index < 2,
    });
    expect(execCommand(reg, 'nope')).toBe(false);
    expect(execCommand(reg, 'look.preset', { index: 5 })).toBe(false);
    expect(isEnabledCommand(reg, 'look.preset', { index: 5 })).toBe(false);
    expect(isEnabledCommand(reg, 'look.preset', { index: 1 })).toBe(true);
    expect(isEnabledCommand(reg, 'nope')).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('rejects a second command with the same id; the returned function unregisters', () => {
    const reg = createCommandRegistry();
    const off = registerCommand(reg, { id: 'a', title: 'A', run: () => {} });
    expect(() => registerCommand(reg, { id: 'a', title: 'A2', run: () => {} })).toThrow(/a/);
    off();
    expect(findCommand(reg, 'a')).toBeUndefined();
    registerCommand(reg, { id: 'a', title: 'A3', run: () => {} });
    expect(findCommand(reg, 'a')?.title).toBe('A3');
  });

  it('a stale unregister does not remove a newer command with the same id', () => {
    const reg = createCommandRegistry();
    const off = registerCommand(reg, { id: 'a', title: 'old', run: () => {} });
    off();
    registerCommand(reg, { id: 'a', title: 'new', run: () => {} });
    off();
    expect(findCommand(reg, 'a')?.title).toBe('new');
  });

  it('registries are independent (one per window)', () => {
    const editor = createCommandRegistry();
    const output = createCommandRegistry();
    registerCommand(editor, { id: 'a', title: 'A', run: () => {} });
    expect(execCommand(output, 'a')).toBe(false);
  });
});
