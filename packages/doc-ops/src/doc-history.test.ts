import { describe, expect, it } from 'vitest';
import {
  applyDoc,
  beginDocTx,
  cancelDocTx,
  canRedoDoc,
  canUndoDoc,
  commitDocTx,
  createDocHistory,
  DOC_HISTORY_MAX_BYTES,
  DOC_HISTORY_MAX_STEPS,
  redoDoc,
  renameInDocHistory,
  replaceDocTx,
  takeoverDoc,
  TAKEOVER_LABEL,
  undoDoc,
  type DocCheck,
  type DocEditCheck,
} from './doc-history';
import { applyDocOps, type DocOp } from './doc-ops';

type Key = { id: string; t: number };
type Doc = { keys: Key[]; other: { big: number[] }; n?: number };

const base = (): Doc => ({
  keys: [
    { id: 'a', t: 0 },
    { id: 'b', t: 10 },
    { id: 'c', t: 20 },
  ],
  other: { big: [1, 2, 3] },
});

/** Keys must stay sorted by t (a stand-in for validateTimeline). */
const sorted: DocCheck = (doc) => {
  const keys = (doc as Doc).keys;
  for (let i = 1; i < keys.length; i++)
    if (keys[i - 1]!.t >= keys[i]!.t) return [{ path: `$.keys[${i}].t`, message: 'not sorted' }];
  return null;
};

/** Ops that move key `id` (from the start document) to time t, keeping the order. */
const moveKey = (start: Doc, id: string, t: number): DocOp[] => {
  const from = start.keys.findIndex((k) => k.id === id);
  const rest = start.keys.filter((k) => k.id !== id);
  let to = rest.findIndex((k) => k.t > t);
  if (to < 0) to = rest.length;
  return [
    { op: 'remove', path: ['keys', from] },
    { op: 'insert', path: ['keys'], index: to, value: { id, t } },
  ];
};

describe('doc history: a set that changes nothing (AF1)', () => {
  it('is no step and keeps redo; beside a real edit only the edit is recorded', () => {
    const h = createDocHistory({ doc: base(), check: sorted });
    applyDoc(h, [{ op: 'set', path: ['n'], value: 1 }]);
    undoDoc(h);
    const doc = h.doc;
    const same: DocOp = { op: 'set', path: ['other'], value: { big: [1, 2, 3] } };
    expect(applyDoc(h, [same])).toEqual({ ok: true, ops: [] });
    expect(h.doc).toBe(doc);
    expect([h.undo.length, h.redo.length]).toEqual([0, 1]);
    const r = applyDoc(h, [same, { op: 'set', path: ['n'], value: 2 }]);
    expect(r).toEqual({ ok: true, ops: [{ op: 'set', path: ['n'], value: 2 }] });
    expect(undoDoc(h)).toEqual([{ op: 'remove', path: ['n'] }]);
  });

  it('a set of a new key is a change; an item addressed by id must keep its id as before', () => {
    const h = createDocHistory({ doc: { list: [{ id: 'a' }], x: null } });
    expect(applyDoc(h, [{ op: 'set', path: ['y'], value: null }])).toMatchObject({
      ops: [{ op: 'set', path: ['y'] }],
    });
    expect(applyDoc(h, [{ op: 'set', path: ['x'], value: null }])).toEqual({ ok: true, ops: [] });
    expect(applyDoc(h, [{ op: 'set', path: ['list', 'a'], value: { id: 'b' } }]).ok).toBe(false);
  });

  it('a drag back to the start is no step', () => {
    const h = createDocHistory({ doc: base() });
    beginDocTx(h, 'replace');
    replaceDocTx(h, [{ op: 'set', path: ['keys', 'a', 't'], value: 5 }]);
    replaceDocTx(h, [{ op: 'set', path: ['keys', 'a', 't'], value: 0 }]);
    expect(commitDocTx(h)).toBeNull();
    expect(h.doc).toEqual(base());
  });
});

describe('doc history: undo / redo', () => {
  it('applies, undoes and redoes; mirror ops reproduce each change', () => {
    const h = createDocHistory({ doc: base(), check: sorted });
    let mirror: unknown = base();
    const r = applyDoc(h, [{ op: 'set', path: ['keys', 'b', 't'], value: 15 }], 'move b');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    mirror = apply(mirror, r.ops);
    expect(mirror).toEqual(h.doc);
    expect(h.undo).toHaveLength(1);
    expect(h.undo[0]!.label).toBe('move b');

    const u = undoDoc(h)!;
    mirror = apply(mirror, u);
    expect(h.doc).toEqual(base());
    expect(mirror).toEqual(base());
    expect(canUndoDoc(h)).toBe(false);
    expect(canRedoDoc(h)).toBe(true);

    const re = redoDoc(h)!;
    mirror = apply(mirror, re);
    expect((h.doc as Doc).keys[1]!.t).toBe(15);
    expect(mirror).toEqual(h.doc);
    expect(undoDoc(h)).not.toBeNull();
    expect(undoDoc(h)).toBeNull();
  });

  it('rejects an op that does not apply and a doc that does not validate, unchanged', () => {
    const h = createDocHistory({ doc: base(), check: sorted });
    const before = h.doc;
    const bad = applyDoc(h, [{ op: 'set', path: ['keys', 'zz', 't'], value: 1 }]);
    expect(bad).toMatchObject({
      ok: false,
      error: { reason: 'op', opIndex: 0, path: ['keys', 'zz'] },
    });
    const invalid = applyDoc(h, [{ op: 'set', path: ['keys', 'a', 't'], value: 99 }]);
    expect(invalid).toMatchObject({
      ok: false,
      error: { reason: 'invalid', problems: [{ path: '$.keys[1].t' }] },
    });
    expect(h.doc).toBe(before);
    expect(h.undo).toHaveLength(0);
  });

  it('a new edit clears redo', () => {
    const h = createDocHistory({ doc: base() });
    applyDoc(h, [{ op: 'set', path: ['n'], value: 1 }]);
    undoDoc(h);
    applyDoc(h, [{ op: 'set', path: ['n'], value: 2 }]);
    expect(canRedoDoc(h)).toBe(false);
  });
});

describe('doc history: append transactions', () => {
  it('several applies become one step', () => {
    const h = createDocHistory({ doc: base(), check: sorted });
    expect(beginDocTx(h, 'append', 'two edits')).toBe(true);
    applyDoc(h, [{ op: 'set', path: ['n'], value: 1 }]);
    applyDoc(h, [{ op: 'set', path: ['n'], value: 2 }]);
    applyDoc(h, [{ op: 'remove', path: ['keys', 'c'] }]);
    expect(canUndoDoc(h)).toBe(false);
    const step = commitDocTx(h)!;
    expect(step.label).toBe('two edits');
    expect(h.undo).toHaveLength(1);
    undoDoc(h);
    expect(h.doc).toEqual(base());
  });

  it('an empty transaction leaves no step', () => {
    const h = createDocHistory({ doc: base() });
    beginDocTx(h, 'append');
    expect(commitDocTx(h)).toBeNull();
    expect(h.undo).toHaveLength(0);
  });
});

describe('doc history: replace transactions (drags)', () => {
  it('1000 moves leave exactly the final difference as one step', () => {
    const start = base();
    const h = createDocHistory({ doc: start, check: sorted });
    let mirror: unknown = start;
    expect(beginDocTx(h, 'replace', 'drag b')).toBe(true);
    for (let i = 0; i < 1000; i++) {
      const r = replaceDocTx(h, moveKey(start, 'b', (i * 7) % 40));
      if (r.ok) mirror = apply(mirror, r.ops);
    }
    const final = moveKey(start, 'b', 25);
    const r = replaceDocTx(h, final);
    expect(r.ok).toBe(true);
    if (r.ok) mirror = apply(mirror, r.ops);
    expect(mirror).toEqual(h.doc);
    const step = commitDocTx(h)!;
    const expected = applyDocOps(start, final);
    expect(expected.ok && step.ops).toEqual(expected.ok && expected.ops);
    expect(step.ops).toHaveLength(2);
    expect(step.inverse).toHaveLength(2);
    expect(h.undo).toHaveLength(1);
    expect((h.doc as Doc).keys.map((k) => k.id)).toEqual(['a', 'c', 'b']);
    undoDoc(h);
    expect(h.doc).toEqual(start);
  });

  it('a move that does not validate keeps the last valid state', () => {
    const start = base();
    const h = createDocHistory({ doc: start, check: sorted });
    beginDocTx(h, 'replace');
    replaceDocTx(h, [{ op: 'set', path: ['keys', 'b', 't'], value: 12 }]);
    const valid = h.doc;
    const r = replaceDocTx(h, [{ op: 'set', path: ['keys', 'b', 't'], value: 30 }]);
    expect(r).toMatchObject({ ok: false, error: { reason: 'invalid' } });
    expect(h.doc).toBe(valid);
    const s = replaceDocTx(h, [{ op: 'set', path: ['keys', 'q', 't'], value: 1 }]);
    expect(s).toMatchObject({ ok: false, error: { reason: 'op' } });
    expect(h.doc).toBe(valid);
    expect(commitDocTx(h)!.ops).toEqual([{ op: 'set', path: ['keys', 'b', 't'], value: 12 }]);
  });

  it('cancel restores the start document (===) and returns the mirror ops back', () => {
    const start = base();
    const h = createDocHistory({ doc: start, check: sorted });
    let mirror: unknown = start;
    beginDocTx(h, 'replace');
    for (let t = 1; t < 9; t++) {
      const r = replaceDocTx(h, moveKey(start, 'a', t));
      if (r.ok) mirror = apply(mirror, r.ops);
    }
    const back = cancelDocTx(h);
    expect(h.doc).toBe(start);
    expect((h.doc as Doc).other).toBe(start.other);
    expect(apply(mirror, back)).toEqual(start);
    expect(h.undo).toHaveLength(0);
    expect(h.tx).toBeNull();
  });

  it('while a replace transaction is open, other edits, undo and takeover are refused', () => {
    const h = createDocHistory({ doc: base() });
    applyDoc(h, [{ op: 'set', path: ['n'], value: 1 }]);
    beginDocTx(h, 'replace');
    expect(beginDocTx(h, 'append')).toBe(false);
    expect(applyDoc(h, [{ op: 'set', path: ['n'], value: 2 }])).toMatchObject({
      ok: false,
      error: { reason: 'busy' },
    });
    expect(undoDoc(h)).toBeNull();
    expect(takeoverDoc(h, base())).toMatchObject({ ok: false, error: { reason: 'busy' } });
    commitDocTx(h);
    expect(undoDoc(h)).not.toBeNull();
  });

  it('drag moves use the edit check against the start document; commit runs the full check once', () => {
    const start = base();
    const calls = { full: 0, edit: 0 };
    const full: DocCheck = (doc) => {
      calls.full++;
      return sorted(doc);
    };
    const edit: DocEditCheck = (prev, next) => {
      calls.edit++;
      expect(prev).toBe(start);
      return sorted(next);
    };
    const h = createDocHistory({ doc: start, check: full, checkEdit: edit });
    beginDocTx(h, 'replace');
    for (let t = 1; t < 9; t++) expect(replaceDocTx(h, moveKey(start, 'a', t)).ok).toBe(true);
    expect(replaceDocTx(h, moveKey(start, 'a', 10)).ok).toBe(false); // ties with b
    expect(calls).toEqual({ full: 0, edit: 9 });
    expect(commitDocTx(h)).not.toBeNull();
    expect(calls).toEqual({ full: 1, edit: 9 });
    // Append transactions and takeovers use the full check only.
    beginDocTx(h, 'append');
    applyDoc(h, [{ op: 'set', path: ['n'], value: 3 }]);
    commitDocTx(h);
    takeoverDoc(h, base());
    expect(calls).toEqual({ full: 3, edit: 9 });
  });

  it('a commit the full check refuses restores the start document and throws', () => {
    const start = base();
    const lax: DocEditCheck = () => null;
    const h = createDocHistory({ doc: start, check: sorted, checkEdit: lax });
    beginDocTx(h, 'replace');
    expect(replaceDocTx(h, [{ op: 'set', path: ['keys', 'b', 't'], value: 30 }]).ok).toBe(true);
    expect(() => commitDocTx(h)).toThrow(/full check/);
    expect(h.doc).toBe(start);
    expect(h.tx).toBeNull();
    expect(h.undo).toHaveLength(0);
  });

  it('replaceDocTx without a replace transaction is refused', () => {
    const h = createDocHistory({ doc: base() });
    expect(replaceDocTx(h, [])).toMatchObject({ ok: false, error: { reason: 'busy' } });
  });
});

describe('doc history: caps', () => {
  it('keeps at most 200 steps by default, dropping the oldest', () => {
    expect(DOC_HISTORY_MAX_STEPS).toBe(200);
    expect(DOC_HISTORY_MAX_BYTES).toBe(64 * 1024 * 1024);
    const h = createDocHistory({ doc: base() });
    for (let i = 0; i < 250; i++) applyDoc(h, [{ op: 'set', path: ['n'], value: i }], `s${i}`);
    expect(h.undo).toHaveLength(200);
    expect(h.undo[0]!.label).toBe('s50');
  });

  it('drops the oldest steps when the byte total exceeds the cap (keeps the newest)', () => {
    const h = createDocHistory({ doc: base(), maxBytes: 100_000 });
    const blob = 'x'.repeat(20_000);
    for (let i = 0; i < 10; i++)
      applyDoc(h, [{ op: 'set', path: ['other', 'big'], value: [blob, i] }]);
    expect(h.undo.length).toBeLessThan(10);
    expect(h.undo.length).toBeGreaterThan(0);
    expect(h.bytes).toBeLessThanOrEqual(100_000);
    expect(h.bytes).toBe(h.undo.reduce((s, x) => s + x.bytes, 0));
    const huge = createDocHistory({ doc: base(), maxBytes: 10 });
    applyDoc(huge, [{ op: 'set', path: ['n'], value: blob }]);
    expect(huge.undo).toHaveLength(1);
  });

  it('counts the redo stack too and keeps the total consistent through undo / redo', () => {
    const h = createDocHistory({ doc: base() });
    applyDoc(h, [{ op: 'set', path: ['n'], value: 'y'.repeat(1000) }]);
    const total = h.bytes;
    undoDoc(h);
    expect(h.bytes).toBe(total);
    redoDoc(h);
    expect(h.bytes).toBe(total);
    undoDoc(h);
    applyDoc(h, [{ op: 'set', path: ['n'], value: 1 }]);
    expect(h.bytes).toBe(h.undo[0]!.bytes);
  });
});

describe('doc history: outside-change takeover', () => {
  it('G-R1 F8: a takeover equal to the document is no undo step (redo kept)', () => {
    const h = createDocHistory({ doc: base() });
    applyDoc(h, [{ op: 'set', path: ['n'], value: 1 }]);
    undoDoc(h);
    const before = h.doc;
    const r = takeoverDoc(h, JSON.parse(JSON.stringify(base())));
    expect(r).toEqual({ ok: true, ops: [] });
    expect(h.doc).toBe(before);
    expect(h.undo).toHaveLength(0);
    expect(h.redo).toHaveLength(1);
  });

  it('is one undo step holding a whole-document replacement', () => {
    const start = base();
    const h = createDocHistory({ doc: start, check: sorted });
    const outside = { ...base(), n: 5 };
    const r = takeoverDoc(h, outside);
    expect(r).toEqual({ ok: true, ops: [{ op: 'set', path: [], value: outside }] });
    expect(h.doc).toBe(outside);
    expect(h.undo[0]).toMatchObject({ kind: 'takeover', label: TAKEOVER_LABEL });
    undoDoc(h);
    expect(h.doc).toBe(start);
  });

  it('consecutive takeovers merge; an edit in between separates them', () => {
    const start = base();
    const h = createDocHistory({ doc: start });
    takeoverDoc(h, { ...base(), n: 1 });
    takeoverDoc(h, { ...base(), n: 2 });
    takeoverDoc(h, { ...base(), n: 3 });
    expect(h.undo).toHaveLength(1);
    expect(h.bytes).toBe(h.undo[0]!.bytes);
    undoDoc(h);
    expect(h.doc).toBe(start);
    redoDoc(h);
    expect((h.doc as Doc).n).toBe(3);

    applyDoc(h, [{ op: 'set', path: ['n'], value: 4 }]);
    takeoverDoc(h, { ...base(), n: 5 });
    expect(h.undo).toHaveLength(3);
  });

  it('a takeover after an undo does not merge into an older takeover', () => {
    const h = createDocHistory({ doc: base() });
    takeoverDoc(h, { ...base(), n: 1 });
    applyDoc(h, [{ op: 'set', path: ['n'], value: 2 }]);
    undoDoc(h);
    takeoverDoc(h, { ...base(), n: 3 });
    expect(h.undo).toHaveLength(2);
  });

  it('a takeover that does not validate is refused', () => {
    const h = createDocHistory({ doc: base(), check: sorted });
    const bad = {
      ...base(),
      keys: [
        { id: 'a', t: 5 },
        { id: 'b', t: 1 },
      ],
    };
    expect(takeoverDoc(h, bad)).toMatchObject({ ok: false, error: { reason: 'invalid' } });
    expect(h.undo).toHaveLength(0);
  });
});

describe('renameInDocHistory (M4R)', () => {
  it('the new name is in the document and in every step: undo, redo, a further edit', () => {
    const h = createDocHistory({ doc: { id: 'a', n: 0, deep: { id: 'a' } } });
    applyDoc(h, [{ op: 'set', path: ['n'], value: 1 }]);
    takeoverDoc(h, { id: 'a', n: 2, deep: { id: 'a' } });
    applyDoc(h, [{ op: 'set', path: ['n'], value: 3 }]);
    undoDoc(h);
    renameInDocHistory(h, 'id', 'a', 'b');
    const now = () => h.doc as { id: string; n: number };
    expect(h.doc).toEqual({ id: 'b', n: 2, deep: { id: 'a' } });
    expect([h.undo.length, h.redo.length]).toEqual([2, 1]);
    const seen: unknown[] = [];
    while (undoDoc(h)) seen.push([now().id, now().n]);
    while (redoDoc(h)) seen.push([now().id, now().n]);
    expect(seen).toEqual([1, 0, 1, 2, 3].map((n) => ['b', n]));
    applyDoc(h, [{ op: 'set', path: ['n'], value: 4 }]);
    undoDoc(h);
    expect(now()).toMatchObject({ id: 'b', n: 3 });
    expect(h.bytes).toBe([...h.undo, ...h.redo].reduce((n, s) => n + s.bytes, 0));
  });
});

function apply(doc: unknown, ops: readonly DocOp[]): unknown {
  const r = applyDocOps(doc, ops);
  if (!r.ok) throw new Error(r.error.message);
  return r.doc;
}
