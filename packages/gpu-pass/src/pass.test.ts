import { describe, expect, it } from 'vitest';
import {
  PassRegistry,
  type FrameContext,
  type FrameTargets,
  type Pass,
  type PassSlot,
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
    const r = new PassRegistry();
    r.add(fake('overlay', 'overlay', log));
    r.add(fake('particles-a', 'transparent', log));
    r.add(fake('bg', 'background', log));
    r.add(fake('cube', 'opaque', log));
    r.add(fake('particles-b', 'transparent', log));
    expect(r.ordered().map((p) => p.name)).toEqual([
      'cube',
      'bg',
      'particles-a',
      'particles-b',
      'overlay',
    ]);
    r.run({} as GPUCommandEncoder, {} as FrameTargets, {} as FrameContext);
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
    r.afterSubmit();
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
    const r = new PassRegistry();
    const remove = r.add(fake('p', 'transparent', log));
    expect(() => r.add(fake('p', 'opaque', log))).toThrow(/duplicate/);
    remove();
    expect(r.get('p')).toBeUndefined();
    expect(log).toEqual(['destroy p']);
  });

  describe('isolation (F301-4)', () => {
    const run = (r: PassRegistry) =>
      r.run({} as GPUCommandEncoder, {} as FrameTargets, {} as FrameContext);

    it('a throwing prepare skips only that pass, retries it next frame, reports once', () => {
      const log: string[] = [];
      const warns: string[] = [];
      const seen: string[] = [];
      const r = new PassRegistry({
        log: { warn: (m: string) => warns.push(m) },
        onError: (e) => seen.push(`${e.pass}:${e.phase}`),
      });
      let bad = true;
      r.add(fake('a', 'opaque', log));
      r.add({
        ...fake('b', 'transparent', log),
        prepare: () => {
          if (bad) throw new Error('boom');
          log.push('prepare b');
        },
      });
      r.add(fake('c', 'overlay', log));
      run(r);
      run(r);
      expect(log.filter((l) => l === 'encode c')).toHaveLength(2);
      expect(log).not.toContain('encode b');
      expect(seen).toEqual(['b:prepare']);
      expect(warns).toHaveLength(1);
      expect(r.errors()[0]).toMatchObject({ pass: 'b', phase: 'prepare', count: 2 });
      bad = false;
      run(r);
      expect(log).toContain('encode b');
      expect(r.errors()).toEqual([]);
    });

    it('a throwing encode disables that pass; the others still encode', () => {
      const log: string[] = [];
      const r = new PassRegistry({ log: { warn() {} } });
      r.add(fake('a', 'opaque', log));
      r.add({
        ...fake('b', 'transparent', log),
        encode: () => {
          throw new Error('bad encode');
        },
      });
      r.add(fake('c', 'overlay', log));
      expect(() => run(r)).not.toThrow();
      run(r);
      expect(log.filter((l) => l === 'encode c')).toHaveLength(2);
      expect(log.filter((l) => l === 'prepare b')).toHaveLength(1); // not prepared once disabled
      expect(r.errors()[0]).toMatchObject({ pass: 'b', phase: 'encode', disabled: true });
      r.reset('b');
      expect(r.errors()).toEqual([]);
    });

    it('a throwing afterSubmit does not stop the later passes', () => {
      const log: string[] = [];
      const r = new PassRegistry({ log: { warn() {} } });
      r.add({
        ...fake('a', 'opaque', log),
        afterSubmit: () => {
          throw new Error('x');
        },
      });
      r.add(fake('b', 'overlay', log));
      expect(() => r.afterSubmit()).not.toThrow();
      expect(log).toContain('afterSubmit b');
    });
  });
});
