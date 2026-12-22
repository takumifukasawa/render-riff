import { describe, expect, it } from 'vitest';
import { applyDocOps, estimateJsonBytes, type DocOp } from './doc-ops';
import opsSource from './doc-ops.ts?raw';
import historySource from './doc-history.ts?raw';

type Doc = {
  name: string;
  meta: { tags: string[] };
  items: { id: string; v: number; sub?: { id: string; w: number }[] }[];
};

const base = (): Doc => ({
  name: 'a',
  meta: { tags: ['x'] },
  items: [
    { id: 'i1', v: 1, sub: [{ id: 's1', w: 0 }] },
    { id: 'i2', v: 2 },
  ],
});

const ok = (doc: unknown, ops: DocOp[]) => {
  const r = applyDocOps(doc, ops);
  if (!r.ok) throw new Error(`unexpected: ${r.error.message}`);
  return r;
};

describe('applyDocOps: set', () => {
  it('replaces an object key and keeps untouched subtrees (===)', () => {
    const d = base();
    const r = ok(d, [{ op: 'set', path: ['name'], value: 'b' }]);
    const n = r.doc as Doc;
    expect(n.name).toBe('b');
    expect(n).not.toBe(d);
    expect(n.meta).toBe(d.meta);
    expect(n.items).toBe(d.items);
    expect(d.name).toBe('a');
  });

  it('addresses array items by id (string) and by index (number)', () => {
    const d = base();
    const r1 = ok(d, [{ op: 'set', path: ['items', 'i2', 'v'], value: 20 }]);
    expect((r1.doc as Doc).items[1]!.v).toBe(20);
    expect((r1.doc as Doc).items[0]).toBe(d.items[0]);
    const r2 = ok(d, [{ op: 'set', path: ['items', 0, 'sub', 's1', 'w'], value: 5 }]);
    expect((r2.doc as Doc).items[0]!.sub![0]!.w).toBe(5);
    expect((r2.doc as Doc).items[1]).toBe(d.items[1]);
  });

  it('creates a new object key; its inverse removes it', () => {
    const d = base();
    const r = ok(d, [{ op: 'set', path: ['meta', 'extra'], value: { a: 1 } }]);
    expect((r.doc as Record<string, Record<string, unknown>>)['meta']!['extra']).toEqual({ a: 1 });
    expect(r.inverse).toEqual([{ op: 'remove', path: ['meta', 'extra'] }]);
    expect(ok(r.doc, r.inverse).doc).toEqual(d);
  });

  it('replaces the root with set {path: []}', () => {
    const r = ok(base(), [{ op: 'set', path: [], value: { other: true } }]);
    expect(r.doc).toEqual({ other: true });
    expect(ok(r.doc, r.inverse).doc).toEqual(base());
  });

  it('copies the value (later mutation of the input does not leak in)', () => {
    const v = { id: 'i9', v: 9 };
    const r = ok(base(), [{ op: 'insert', path: ['items'], value: v }]);
    v.v = 100;
    expect((r.doc as Doc).items[2]!.v).toBe(9);
  });

  it('an array item set by id must keep its id', () => {
    const r = applyDocOps(base(), [
      { op: 'set', path: ['items', 'i1'], value: { id: 'zz', v: 0 } },
    ]);
    expect(r.ok).toBe(false);
  });
});

describe('applyDocOps: insert / remove', () => {
  it('inserts at an index or appends; inverse removes by index', () => {
    const d = base();
    const r = ok(d, [{ op: 'insert', path: ['items'], index: 1, value: { id: 'i3', v: 3 } }]);
    expect((r.doc as Doc).items.map((i) => i.id)).toEqual(['i1', 'i3', 'i2']);
    expect(r.inverse).toEqual([{ op: 'remove', path: ['items', 1] }]);
    expect(r.ops[0]).toEqual({
      op: 'insert',
      path: ['items'],
      index: 1,
      value: { id: 'i3', v: 3 },
    });
    const a = ok(d, [{ op: 'insert', path: ['meta', 'tags'], value: 'y' }]);
    expect((a.doc as Doc).meta.tags).toEqual(['x', 'y']);
    expect(a.ops[0]).toMatchObject({ index: 1 });
  });

  it('removes an array item by id and an object key; inverses restore them', () => {
    const d = base();
    const r = ok(d, [
      { op: 'remove', path: ['items', 'i1'] },
      { op: 'remove', path: ['meta'] },
    ]);
    expect(r.doc).toEqual({ name: 'a', items: [{ id: 'i2', v: 2 }] });
    expect(r.inverse).toEqual([
      { op: 'set', path: ['meta'], value: d.meta },
      { op: 'insert', path: ['items'], index: 0, value: d.items[0] },
    ]);
    expect(ok(r.doc, r.inverse).doc).toEqual(d);
    // Trusted replay (undo) restores the very objects that were removed (no copies).
    const t = applyDocOps(r.doc, r.inverse, { trusted: true });
    const back = (t.ok ? t.doc : null) as Doc;
    expect(back.meta).toBe(d.meta);
    expect(back.items[0]).toBe(d.items[0]);
  });

  it('a list of ops applies in order and its inverse undoes all of it', () => {
    const d = base();
    const ops: DocOp[] = [
      { op: 'insert', path: ['items'], index: 0, value: { id: 'n', v: 0 } },
      { op: 'set', path: ['items', 0, 'v'], value: 7 },
      { op: 'remove', path: ['items', 'i2'] },
      { op: 'set', path: ['items', 'i1', 'sub', 0, 'w'], value: 3 },
    ];
    const r = ok(d, ops);
    expect((r.doc as Doc).items.map((i) => [i.id, i.v])).toEqual([
      ['n', 7],
      ['i1', 1],
    ]);
    expect(ok(r.doc, r.inverse).doc).toEqual(d);
  });

  it('rejects an item whose id an array sibling already has', () => {
    const r = applyDocOps(base(), [{ op: 'insert', path: ['items'], value: { id: 'i2', v: 0 } }]);
    expect(r.ok).toBe(false);
    const s = applyDocOps(base(), [{ op: 'set', path: ['items', 0], value: { id: 'i2', v: 0 } }]);
    expect(s.ok).toBe(false);
  });
});

describe('applyDocOps: rejected ops carry a path and change nothing', () => {
  const cases: [string, DocOp, (string | number)[]][] = [
    ['missing key', { op: 'set', path: ['nope', 'x'], value: 1 }, ['nope']],
    ['missing id', { op: 'set', path: ['items', 'zz', 'v'], value: 1 }, ['items', 'zz']],
    ['index out of range', { op: 'set', path: ['items', 5, 'v'], value: 1 }, ['items', 5]],
    ['number into an object', { op: 'set', path: ['meta', 0], value: 1 }, ['meta', 0]],
    ['into a scalar', { op: 'set', path: ['name', 'x'], value: 1 }, ['name', 'x']],
    ['forbidden key', { op: 'set', path: ['__proto__'], value: 1 }, ['__proto__']],
    ['set past the end', { op: 'set', path: ['items', 2], value: { id: 'q' } }, ['items', 2]],
    ['non-JSON value', { op: 'set', path: ['name'], value: Number.NaN }, ['name']],
    ['undefined value', { op: 'set', path: ['name'], value: undefined }, ['name']],
    ['insert into an object', { op: 'insert', path: ['meta'], value: 1 }, ['meta']],
    ['insert bad index', { op: 'insert', path: ['items'], index: 3, value: {} }, ['items']],
    ['remove missing key', { op: 'remove', path: ['meta', 'x'] }, ['meta', 'x']],
    ['remove the root', { op: 'remove', path: [] }, []],
  ];
  for (const [name, op, path] of cases) {
    it(name, () => {
      const d = base();
      const snapshot = JSON.stringify(d);
      const r = applyDocOps(d, [{ op: 'set', path: ['name'], value: 'first' }, op]);
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.opIndex).toBe(1);
      expect(r.error.path).toEqual(path);
      expect(r.error.message.length).toBeGreaterThan(0);
      expect(JSON.stringify(d)).toBe(snapshot);
    });
  }

  it('rejects a value with a __proto__ key', () => {
    const v = JSON.parse('{"__proto__": {"x": 1}}') as unknown;
    expect(applyDocOps(base(), [{ op: 'set', path: ['meta'], value: v }]).ok).toBe(false);
  });

  it('rejects ops that are not ops', () => {
    const r = applyDocOps(base(), [{ op: 'move', path: [] } as unknown as DocOp]);
    expect(r.ok).toBe(false);
  });
});

describe('G-R1 F7 applyDocOps: test (precondition)', () => {
  it('passes when the value at the path is deep-equal and changes nothing; the batch then applies', () => {
    const d = base();
    const r = applyDocOps(d, [
      { op: 'test', path: ['items', 'i1'], value: JSON.parse(JSON.stringify(d.items[0])) },
      { op: 'set', path: ['name'], value: 'b' },
    ]);
    expect(r).toMatchObject({ ok: true, ops: [{ op: 'set', path: ['name'], value: 'b' }] });
    if (r.ok) {
      expect((r.doc as Doc).name).toBe('b');
      expect(r.inverse).toEqual([{ op: 'set', path: ['name'], value: 'a' }]);
    }
  });

  it('fails the whole batch when the value differs', () => {
    const d = base();
    const r = applyDocOps(d, [
      { op: 'set', path: ['name'], value: 'b' },
      { op: 'test', path: ['meta', 'tags'], value: ['y'] },
    ]);
    expect(r).toMatchObject({ ok: false, error: { opIndex: 1, path: ['meta', 'tags'] } });
  });

  it('without a value: passes only when the path does not exist', () => {
    const d = base();
    expect(applyDocOps(d, [{ op: 'test', path: ['meta', 'nope'] }]).ok).toBe(true);
    expect(applyDocOps(d, [{ op: 'test', path: ['items', 'zz', 'v'] }]).ok).toBe(true);
    expect(applyDocOps(d, [{ op: 'test', path: ['meta', 'tags'] }])).toMatchObject({
      ok: false,
      error: { opIndex: 0, path: ['meta', 'tags'] },
    });
  });
});

describe('estimateJsonBytes', () => {
  it('grows with the content and is cached per object', () => {
    const small = estimateJsonBytes({ a: 1 });
    const big = estimateJsonBytes({ a: 'x'.repeat(10_000) });
    expect(big).toBeGreaterThan(small + 10_000);
    const o = { k: [1, 2, 3] };
    expect(estimateJsonBytes(o)).toBe(estimateJsonBytes(o));
  });
});

describe('module boundary (decision 0029 §1)', () => {
  const imports = (src: string): string[] =>
    [...src.matchAll(/^\s*(?:import|export)[^'"]*from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]!);
  it('doc-ops.ts imports nothing', () => {
    expect(imports(opsSource)).toEqual([]);
  });
  it('doc-history.ts imports only doc-ops', () => {
    expect(imports(historySource).every((s) => s === './doc-ops')).toBe(true);
  });
});
