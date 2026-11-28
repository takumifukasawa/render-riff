import { describe, expect, it, vi } from 'vitest';
import {
  INSPECTOR_STATE_KEY,
  createInspectorStore,
  isSectionOpen,
  parseInspectorState,
  serializeInspectorState,
  setSectionOpen,
  subscribeInspectorStore,
  type StorageLike,
} from './inspector-state';

const memory = (
  init: Record<string, string> = {},
): StorageLike & { data: Record<string, string> } => {
  const data = { ...init };
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => {
      data[k] = v;
    },
  };
};

describe('inspector open state (versioned)', () => {
  it('sections are open by default', () => {
    expect(isSectionOpen(parseInspectorState(null), 'post')).toBe(true);
  });

  it('round-trips closed sections', () => {
    const s = parseInspectorState(
      serializeInspectorState({ version: 1, closed: ['midi', 'post'] }),
    );
    expect(isSectionOpen(s, 'midi')).toBe(false);
    expect(isSectionOpen(s, 'grade')).toBe(true);
  });

  it('an unknown version, corrupt JSON or a bad shape falls back to the default', () => {
    for (const text of [
      '{ nope',
      JSON.stringify({ version: 2, closed: ['post'] }),
      JSON.stringify({ version: 1, closed: 'post' }),
      JSON.stringify({ version: 1, closed: [1] }),
      '[]',
    ])
      expect(parseInspectorState(text), text).toEqual({ version: 1, closed: [] });
  });

  it('setSectionOpen is pure and idempotent', () => {
    const a = parseInspectorState(null);
    const b = setSectionOpen(a, 'post', false);
    expect(a.closed).toEqual([]);
    expect(b.closed).toEqual(['post']);
    expect(setSectionOpen(b, 'post', false)).toBe(b);
    expect(setSectionOpen(b, 'post', true).closed).toEqual([]);
  });

  it('the store reads and writes its storage key and notifies on change', () => {
    const storage = memory({
      [INSPECTOR_STATE_KEY]: JSON.stringify({ version: 1, closed: ['grade'] }),
    });
    const store = createInspectorStore(storage);
    expect(isSectionOpen(store.state, 'grade')).toBe(false);
    const cb = vi.fn();
    subscribeInspectorStore(store, cb);
    store.setOpen('grade', true);
    store.setOpen('grade', true); // no change
    store.setOpen('midi', false);
    expect(cb).toHaveBeenCalledTimes(2);
    expect(JSON.parse(storage.data[INSPECTOR_STATE_KEY]!)).toEqual({
      version: 1,
      closed: ['midi'],
    });
  });

  it('a throwing storage is ignored (the state still works in memory)', () => {
    const store = createInspectorStore({
      getItem: () => {
        throw new Error('no');
      },
      setItem: () => {
        throw new Error('no');
      },
    });
    store.setOpen('post', false);
    expect(isSectionOpen(store.state, 'post')).toBe(false);
  });
});
