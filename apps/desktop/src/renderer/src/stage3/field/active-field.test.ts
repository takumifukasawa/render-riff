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

function fakePass(initial = '// built-in', fails: (glsl: string) => boolean = () => false) {
  let src = initial;
  const applyUpdate = vi.fn(async (glsl: string) => {
    src = glsl;
    return { revision: 1, status: fails(glsl) ? 'compile-failed' : 'applied', diagnostics: [] };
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

  it('R401: a new pass (device restore) starts from the last good text, not a newer failed one', async () => {
    const broken = (g: string) => g.includes('broken');
    const a = fakePass('// built-in', broken);
    setActiveFieldPass(a.pass);
    expect(await applyFieldUpdate('// good')).toMatchObject({ status: 'applied' });
    expect(await applyFieldUpdate('// broken')).toMatchObject({ status: 'compile-failed' });
    setActiveFieldPass(null);
    const b = fakePass('// built-in', broken);
    setActiveFieldPass(b.pass);
    expect(b.applyUpdate).toHaveBeenCalledTimes(1);
    expect(b.applyUpdate).toHaveBeenCalledWith('// good');
  });

  it('R401: a queued text (outcome unknown) is still handed to the next pass', async () => {
    const a = fakePass();
    setActiveFieldPass(a.pass);
    await applyFieldUpdate('// good');
    setActiveFieldPass(null);
    expect(await applyFieldUpdate('// queued')).toBeNull();
    const b = fakePass();
    setActiveFieldPass(b.pass);
    expect(b.applyUpdate).toHaveBeenCalledWith('// queued');
  });
});
