import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyFieldUpdate,
  resetActiveField,
  seedFieldSource,
  setActiveFieldPass,
} from './active-field';
import type { AppFieldPass } from './field';

afterEach(() => resetActiveField());

function fakePass(initial = '// built-in') {
  let src = initial;
  const applyUpdate = vi.fn(async (glsl: string) => {
    src = glsl;
    return { revision: 1, status: 'applied', diagnostics: [] };
  });
  return { pass: { source: () => src, applyUpdate } as unknown as AppFieldPass, applyUpdate };
}

describe('active field seam', () => {
  it('queues while no pass runs and hands the text to the next pass', async () => {
    expect(await applyFieldUpdate('// v1')).toBeNull();
    const f = fakePass();
    setActiveFieldPass(f.pass);
    expect(f.applyUpdate).toHaveBeenCalledWith('// v1');
    expect(await applyFieldUpdate('// v2')).toMatchObject({ status: 'applied' });
    expect(f.applyUpdate).toHaveBeenLastCalledWith('// v2');
  });

  it('a seeded disk text applies once, and never over a newer editor edit', async () => {
    const f = fakePass();
    setActiveFieldPass(f.pass);
    seedFieldSource('// saved');
    expect(f.applyUpdate).toHaveBeenCalledWith('// saved');
    seedFieldSource('// older');
    expect(f.applyUpdate).toHaveBeenCalledTimes(1);
  });
});
