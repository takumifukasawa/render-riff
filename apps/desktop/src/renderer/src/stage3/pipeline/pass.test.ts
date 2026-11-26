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
});
