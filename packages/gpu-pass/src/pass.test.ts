import { describe, expect, it } from 'vitest';
import {
  PassRegistry,
  type FrameContext,
  type FrameTargets,
  type Pass,
  type PassSlot,
  createPassRegistry,
  addPass,
  orderedPasses,
  runPasses,
  afterSubmitPasses,
  getPass,
  passRegistryErrors,
  resetPass,
} from './pass';

function fake(name: string, slot: PassSlot, log: string[]): Pass {
  return {
    name,
    slot,
    prepare: () => log.push(`prepare ${name}`),
    encode: () => log.push(`encode ${name}`),
    afterSubmit: () => log.push(`afterSubmit ${name}`),
    destroy: () => log.push(`destroy ${name}`),
  };
}

describe('PassRegistry', () => {
  it('orders by slot (opaque, background, transparent, overlay), then registration', () => {
    const log: string[] = [];
    const r = createPassRegistry();
    addPass(r, fake('overlay', 'overlay', log));
    addPass(r, fake('particles-a', 'transparent', log));
    addPass(r, fake('bg', 'background', log));
    addPass(r, fake('cube', 'opaque', log));
    addPass(r, fake('particles-b', 'transparent', log));
    expect(orderedPasses(r).map((p) => p.name)).toEqual([
      'cube',
      'bg',
      'particles-a',
      'particles-b',
      'overlay',
    ]);
    runPasses(r, {} as GPUCommandEncoder, {} as FrameTargets, {} as FrameContext);
    expect(log).toEqual([
      'prepare cube',
      'prepare bg',
      'prepare particles-a',
      'prepare particles-b',
      'prepare overlay',
      'encode cube',
      'encode bg',
      'encode particles-a',
      'encode particles-b',
      'encode overlay',
    ]);
    log.length = 0;
    afterSubmitPasses(r);
    expect(log).toEqual([
      'afterSubmit cube',
      'afterSubmit bg',
      'afterSubmit particles-a',
      'afterSubmit particles-b',
      'afterSubmit overlay',
    ]);
  });

  it('rejects duplicate names; the returned remover destroys the pass', () => {
    const log: string[] = [];
    const r = createPassRegistry();
    const remove = addPass(r, fake('p', 'transparent', log));
    expect(() => addPass(r, fake('p', 'opaque', log))).toThrow(/duplicate/);
    remove();
    expect(getPass(r, 'p')).toBeUndefined();
    expect(log).toEqual(['destroy p']);
  });

  describe('isolation (F301-4)', () => {
    const run = (r: PassRegistry) =>
      runPasses(r, {} as GPUCommandEncoder, {} as FrameTargets, {} as FrameContext);

    it('a throwing prepare skips only that pass, retries it next frame, reports once', () => {
      const log: string[] = [];
      const warns: string[] = [];
      const seen: string[] = [];
      const r = createPassRegistry({
        log: { warn: (m: string) => warns.push(m) },
        onError: (e) => seen.push(`${e.pass}:${e.phase}`),
      });
      let bad = true;
      addPass(r, fake('a', 'opaque', log));
      addPass(r, {
        ...fake('b', 'transparent', log),
        prepare: () => {
          if (bad) throw new Error('boom');
          log.push('prepare b');
        },
      });
      addPass(r, fake('c', 'overlay', log));
      run(r);
      run(r);
      expect(log.filter((l) => l === 'encode c')).toHaveLength(2);
      expect(log).not.toContain('encode b');
      expect(seen).toEqual(['b:prepare']);
      expect(warns).toHaveLength(1);
      expect(passRegistryErrors(r)[0]).toMatchObject({ pass: 'b', phase: 'prepare', count: 2 });
      bad = false;
      run(r);
      expect(log).toContain('encode b');
      expect(passRegistryErrors(r)).toEqual([]);
    });

    it('a throwing encode disables that pass; the others still encode', () => {
      const log: string[] = [];
      const r = createPassRegistry({ log: { warn() {} } });
      addPass(r, fake('a', 'opaque', log));
      addPass(r, {
        ...fake('b', 'transparent', log),
        encode: () => {
          throw new Error('bad encode');
        },
      });
      addPass(r, fake('c', 'overlay', log));
      expect(() => run(r)).not.toThrow();
      run(r);
      expect(log.filter((l) => l === 'encode c')).toHaveLength(2);
      expect(log.filter((l) => l === 'prepare b')).toHaveLength(1); // not prepared once disabled
      expect(passRegistryErrors(r)[0]).toMatchObject({
        pass: 'b',
        phase: 'encode',
        disabled: true,
      });
      resetPass(r, 'b');
      expect(passRegistryErrors(r)).toEqual([]);
    });

    it('a throwing afterSubmit does not stop the later passes', () => {
      const log: string[] = [];
      const r = createPassRegistry({ log: { warn() {} } });
      addPass(r, {
        ...fake('a', 'opaque', log),
        afterSubmit: () => {
          throw new Error('x');
        },
      });
      addPass(r, fake('b', 'overlay', log));
      expect(() => afterSubmitPasses(r)).not.toThrow();
      expect(log).toContain('afterSubmit b');
    });
  });
});
