import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCommandRegistry, execCommand, findCommand } from '../commands/registry';
import { registerOutputStartCommand } from './output-start';

afterEach(() => vi.unstubAllGlobals());

describe('OUT2: output.start', () => {
  it('asks main to show (re-create when closed) the output window', async () => {
    const show = vi.fn(() => Promise.resolve({}));
    vi.stubGlobal('window', { api: { placement: { show } } });
    const reg = createCommandRegistry();
    const off = registerOutputStartCommand(reg);
    const c = findCommand(reg, 'output.start');
    expect(c?.title).toBe('Start output');
    expect(c?.effects).toEqual(['output']);
    expect(execCommand(reg, 'output.start')).toBe(true);
    expect(show).toHaveBeenCalledTimes(1);
    off();
    expect(findCommand(reg, 'output.start')).toBeUndefined();
  });

  it('does not throw without the bridge', () => {
    vi.stubGlobal('window', {});
    const reg = createCommandRegistry();
    registerOutputStartCommand(reg);
    expect(() => execCommand(reg, 'output.start')).not.toThrow();
  });
});
