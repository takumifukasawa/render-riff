import { describe, expect, it } from 'vitest';
import type { ScriptsStateEvent } from '../host/protocol';
import { scriptsStatusOf } from './script-status';

const main = {
  hasScripts: true,
  trust: 'allowed',
  gate: { stopped: true, reason: 'hung', until: 'play' },
} as const;

describe('scriptsStatusOf (SB06)', () => {
  it('before any load: generation 0, nothing loaded', () => {
    expect(scriptsStatusOf(main, null, { list: [] })).toEqual({
      hasScripts: true,
      trust: 'allowed',
      gate: { stopped: true, reason: 'hung', until: 'play' },
      generation: 0,
      loading: false,
      changed: false,
      components: [],
      diagnostics: { load: 0, runtime: 0 },
    });
  });
  it('carries the generation, the component types, the change flag and the problem counts', () => {
    const state = {
      generation: 3,
      loading: false,
      changed: true,
      components: [
        { id: 'spin', file: 'scripts/spin.ts', exportName: 'Spin', props: [] },
        { id: 'boom', file: 'scripts/boom.ts', exportName: 'Boom', props: [] },
      ],
      diagnostics: [{ file: 'scripts/x.ts', line: 1, col: 1, message: 'm' }],
    } as unknown as ScriptsStateEvent;
    const r = scriptsStatusOf(main, state, { list: [{}, {}] as never });
    expect(r).toMatchObject({
      generation: 3,
      changed: true,
      components: [
        { id: 'spin', file: 'scripts/spin.ts' },
        { id: 'boom', file: 'scripts/boom.ts' },
      ],
      diagnostics: { load: 1, runtime: 2 },
    });
  });
});
