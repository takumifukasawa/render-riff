// SC06: the Hierarchy's collapsed rows are an editor setting in localStorage (per scene name),
// versioned, pruned of ids no longer in the scene; a bad value starts from all expanded.
import { describe, expect, it, vi } from 'vitest';
import {
  collapsedIds,
  createTreeStore,
  parseTreeState,
  pruneCollapsed,
  pruneTreeStore,
  serializeTreeState,
  setRowCollapsed,
  setTreeRowCollapsed,
  subscribeTreeStore,
  TREE_STATE_KEY,
  TREE_STATE_VERSION,
} from './tree-state';

const memory = (init?: string) => {
  const m = new Map<string, string>(init === undefined ? [] : [[TREE_STATE_KEY, init]]);
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: vi.fn((k: string, v: string) => void m.set(k, v)),
    m,
  };
};

describe('tree state', () => {
  it('parse: default on missing / corrupt / wrong version / wrong shape; dedupes; drops empty', () => {
    const empty = { version: TREE_STATE_VERSION, collapsed: {} };
    for (const t of [
      null,
      '{',
      '[]',
      '{"version":2,"collapsed":{}}',
      '{"version":1}',
      '{"version":1,"collapsed":[]}',
      '{"version":1,"collapsed":{"main":[1]}}',
    ])
      expect(parseTreeState(t), String(t)).toEqual(empty);
    expect(parseTreeState('{"version":1,"collapsed":{"main":["a","a","b"],"other":[]}}')).toEqual({
      version: 1,
      collapsed: { main: ['a', 'b'] },
    });
  });

  it('collapse / expand per scene; the same object when nothing changes; round trip', () => {
    let s = parseTreeState(null);
    s = setRowCollapsed(s, 'main', 'a', true);
    s = setRowCollapsed(s, 'main', 'b', true);
    s = setRowCollapsed(s, 'other', 'a', true);
    expect(collapsedIds(s, 'main')).toEqual(['a', 'b']);
    expect(collapsedIds(s, 'other')).toEqual(['a']);
    expect(collapsedIds(s, 'none')).toEqual([]);
    expect(collapsedIds(s, 'constructor')).toEqual([]);
    expect(setRowCollapsed(s, 'main', 'a', true)).toBe(s);
    expect(setRowCollapsed(s, 'main', 'c', false)).toBe(s);
    s = setRowCollapsed(s, 'other', 'a', false);
    expect(s.collapsed).toEqual({ main: ['a', 'b'] });
    expect(parseTreeState(serializeTreeState(s))).toEqual(s);
  });

  it('prune keeps only live ids of that scene', () => {
    let s = setRowCollapsed(
      setRowCollapsed(parseTreeState(null), 'main', 'a', true),
      'main',
      'b',
      true,
    );
    s = setRowCollapsed(s, 'other', 'gone', true);
    expect(pruneCollapsed(s, 'main', new Set(['a', 'b', 'c']))).toBe(s);
    const p = pruneCollapsed(s, 'main', new Set(['b']));
    expect(p.collapsed).toEqual({ main: ['b'], other: ['gone'] });
    expect(pruneCollapsed(p, 'main', new Set()).collapsed).toEqual({ other: ['gone'] });
  });

  it('store: reads storage, writes on change only, notifies, survives a throwing storage', () => {
    const st = memory('{"version":1,"collapsed":{"main":["a"]}}');
    const store = createTreeStore(st);
    expect(collapsedIds(store.state, 'main')).toEqual(['a']);
    const cb = vi.fn();
    subscribeTreeStore(store, cb);
    setTreeRowCollapsed(store, 'main', 'a', true); // unchanged
    expect(st.setItem).not.toHaveBeenCalled();
    setTreeRowCollapsed(store, 'main', 'b', true);
    pruneTreeStore(store, 'main', new Set(['b']));
    expect(cb).toHaveBeenCalledTimes(2);
    expect(JSON.parse(st.m.get(TREE_STATE_KEY)!)).toEqual({
      version: 1,
      collapsed: { main: ['b'] },
    });
    // a fresh store (restart) reads it back
    expect(collapsedIds(createTreeStore(st).state, 'main')).toEqual(['b']);

    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    const b = createTreeStore(broken);
    setTreeRowCollapsed(b, 'main', 'x', true);
    expect(collapsedIds(b.state, 'main')).toEqual(['x']);
  });
});
