import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyFieldUpdate,
  resetActiveField,
  seedFieldSource,
  setActiveFieldPass,
} from './active-field';
import type { AppFieldPass } from './field';

// The pass is plain data driven by free functions; the seam only needs `source` / `applyUpdate`,
// so the two functions are faked over a stub object.
type FakeFieldPass = {
  source: () => string;
  applyUpdate: (glsl: string) => Promise<unknown>;
};
vi.mock('@render-riff/field', async (importActual) => {
  const actual = await importActual<typeof import('@render-riff/field')>();
  const isFake = (p: unknown): p is Parameters<typeof actual.sourceFieldPass>[0] & FakeFieldPass =>
    typeof (p as FakeFieldPass).applyUpdate === 'function';
  return {
    ...actual,
    sourceFieldPass: (p: Parameters<typeof actual.sourceFieldPass>[0]) =>
      isFake(p) ? p.source() : actual.sourceFieldPass(p),
    applyUpdateFieldPass: (p: Parameters<typeof actual.applyUpdateFieldPass>[0], glsl: string) =>
      isFake(p) ? p.applyUpdate(glsl) : actual.applyUpdateFieldPass(p, glsl),
  };
});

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
