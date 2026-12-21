import { describe, expect, it } from 'vitest';
import {
  createInactiveModulesStore,
  hiddenPanelsOf,
  moduleOn,
  subscribeInactiveModules,
} from './inactive-modules';

describe('inactive modules (decision 0042)', () => {
  it('hides the iPhone panel while render-riff/iphone is off', () => {
    expect(hiddenPanelsOf({ known: true, inactive: ['render-riff/iphone'] })).toEqual(['source']);
    expect(hiddenPanelsOf({ known: true, inactive: [] })).toEqual([]);
  });

  it('says a module is off until main has answered', () => {
    expect(moduleOn({ known: false, inactive: [] }, 'render-riff/iphone')).toBe(false);
    expect(moduleOn({ known: true, inactive: [] }, 'render-riff/iphone')).toBe(true);
  });

  it('takes main’s answer, then its change pushes', async () => {
    let push: ((l: string[]) => void) | null = null;
    const s = createInactiveModulesStore({
      inactive: () => Promise.resolve(['render-riff/midi']),
      onInactiveChanged: (cb) => {
        push = cb;
        return () => {};
      },
    });
    expect(s.snapshot.known).toBe(false);
    let calls = 0;
    subscribeInactiveModules(s, () => calls++);
    await Promise.resolve();
    expect(s.snapshot).toEqual({ known: true, inactive: ['render-riff/midi'] });
    push!(['render-riff/iphone']);
    expect(s.snapshot.inactive).toEqual(['render-riff/iphone']);
    expect(calls).toBe(2);
  });

  it('has every plugin on without main', () => {
    expect(createInactiveModulesStore(null).snapshot).toEqual({ known: true, inactive: [] });
  });
});
