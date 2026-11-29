import { describe, expect, it } from 'vitest';
import {
  createReadoutsStore,
  parseReadouts,
  READOUTS_KEY,
  setReadoutsExpanded,
  type ReadoutsStore,
} from './readouts-state';

const mem = () => {
  const m = new Map<string, string>();
  return {
    m,
    storage: {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
    },
  };
};

describe('stage-3 readouts setting (U10)', () => {
  it('defaults to collapsed; bad input falls back', () => {
    expect(parseReadouts(null).expanded).toBe(false);
    expect(parseReadouts('not json').expanded).toBe(false);
    expect(parseReadouts('{"version":2,"expanded":true}').expanded).toBe(false);
    expect(parseReadouts('{"version":1,"expanded":"yes"}').expanded).toBe(false);
    expect(parseReadouts('{"version":1,"expanded":true}').expanded).toBe(true);
  });

  it('is saved and read back by a new store; listeners fire only on change', () => {
    const { m, storage } = mem();
    const a: ReadoutsStore = createReadoutsStore(storage);
    let n = 0;
    a.listeners.add(() => n++);
    setReadoutsExpanded(a, true);
    setReadoutsExpanded(a, true);
    expect(n).toBe(1);
    expect(m.get(READOUTS_KEY)).toBe('{"version":1,"expanded":true}');
    expect(createReadoutsStore(storage).state.expanded).toBe(true);
  });

  it('works without storage', () => {
    const a = createReadoutsStore(null);
    setReadoutsExpanded(a, true);
    expect(a.state.expanded).toBe(true);
  });
});
