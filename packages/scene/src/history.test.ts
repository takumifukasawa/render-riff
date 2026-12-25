import { describe, expect, it } from 'vitest';
import {
  applySceneDoc,
  applySceneDocUntracked,
  beginSceneTx,
  cancelSceneTx,
  canRedoSceneDoc,
  canUndoSceneDoc,
  clearRuntimeSceneDoc,
  commitSceneTx,
  createSceneDoc,
  loadSceneDoc,
  beginPlaySceneDoc,
  endPlaySceneDoc,
  redoSceneDoc,
  isSceneOpError,
  undoSceneDoc,
  type Entity,
  type Scene,
  type SceneDoc,
  type SceneOp,
} from './index';
import { rolePathOf, roleSpec, rot, testEntity } from './test-builders';

const ent = (id: string, parent: string | null = null): Entity =>
  testEntity({
    id,
    name: id,
    parent,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components: [],
  });
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });
const setX = (id: string, x: number): SceneOp => ({
  op: 'set',
  id,
  path: ['transform', 't', 0],
  value: x,
});
const xOf = (doc: SceneDoc, id: string) =>
  doc.scene.entities.find((e) => e.id === id)!.transform.t[0];

describe('applySceneDocUntracked (PB07)', () => {
  it('changes the scene but leaves undo and redo exactly as they were', () => {
    const doc = createSceneDoc(scene(ent('a'), ent('b')));
    applySceneDoc(doc, setX('a', 1));
    undoSceneDoc(doc);
    expect(doc.redo).toHaveLength(1);
    const rev = doc.revision;
    const ops = applySceneDocUntracked(doc, [setX('b', 7)]);
    expect(ops).toEqual([setX('b', 7)]);
    expect(xOf(doc, 'b')).toBe(7);
    expect(doc.revision).toBeGreaterThan(rev);
    expect(doc.undo).toHaveLength(0);
    expect(doc.redo).toHaveLength(1); // a tracked edit would have cleared it
  });
  it('is all or nothing and refused inside a transaction', () => {
    const doc = createSceneDoc(scene(ent('a')));
    expect(() => applySceneDocUntracked(doc, [setX('a', 1), setX('missing', 2)])).toThrow(
      expect.objectContaining({ name: 'SceneOpError' }),
    );
    expect(xOf(doc, 'a')).toBe(0);
    beginSceneTx(doc, 'drag');
    expect(() => applySceneDocUntracked(doc, [setX('a', 1)])).toThrow(/transaction is open/);
  });
});

describe('a step that no longer applies (DA2)', () => {
  /** Two older steps, then one of two entries whose second one no longer applies. */
  const broken = () => {
    const doc = createSceneDoc(scene(ent('a'), ent('b')));
    applySceneDoc(doc, setX('a', 1), 'scene', 'one');
    applySceneDoc(doc, setX('b', 2), 'scene', 'gone 1');
    applySceneDoc(doc, [setX('b', 3), setX('a', 4)], 'scene', 'gone 2');
    applySceneDocUntracked(doc, [{ op: 'remove', id: 'b' }]);
    return doc;
  };

  it('undo drops it whole and names it; the next undo takes the one below', () => {
    const doc = broken();
    const dropped: string[] = [];
    const undo = () => undoSceneDoc(doc, (tx, reason) => dropped.push(`${tx.label}: ${reason}`));
    expect(undo()).toBeNull();
    expect(xOf(doc, 'a')).toBe(4); // not half applied
    expect(undo()).toBeNull();
    expect(dropped).toEqual(['gone 2: no entity b', 'gone 1: no entity b']);
    expect(doc.redo).toHaveLength(0);
    expect(undo()).not.toBeNull();
    expect(xOf(doc, 'a')).toBe(0);
    expect(dropped).toHaveLength(2);
    expect(canUndoSceneDoc(doc)).toBe(false);
  });

  it('redo does the same', () => {
    const doc = createSceneDoc(scene(ent('a'), ent('b')));
    applySceneDoc(doc, [setX('a', 1), setX('b', 2)], 'scene', 'both');
    applySceneDoc(doc, setX('a', 3), 'scene', 'three');
    undoSceneDoc(doc);
    undoSceneDoc(doc);
    applySceneDocUntracked(doc, [{ op: 'remove', id: 'b' }]);
    const dropped: string[] = [];
    const redo = () => redoSceneDoc(doc, (tx) => dropped.push(tx.label));
    expect(redo()).toBeNull();
    expect([dropped, xOf(doc, 'a'), doc.undo.length]).toEqual([['both'], 0, 0]);
    expect(redo()).not.toBeNull();
    expect(xOf(doc, 'a')).toBe(3);
    expect(canRedoSceneDoc(doc)).toBe(false);
  });
});

describe('transactions', () => {
  it('an apply outside a transaction is one undo step', () => {
    const doc = createSceneDoc(scene(ent('a')));
    applySceneDoc(doc, setX('a', 1));
    applySceneDoc(doc, setX('a', 2));
    expect(doc.undo).toHaveLength(2);
    undoSceneDoc(doc);
    expect(xOf(doc, 'a')).toBe(1);
  });
  it('begin / commit groups ops into one step; nested pairs fold into the outer', () => {
    const doc = createSceneDoc(scene(ent('a')));
    beginSceneTx(doc, 'Add cube');
    applySceneDoc(doc, { op: 'add', entities: [ent('b')] });
    beginSceneTx(doc, 'inner');
    applySceneDoc(doc, { op: 'reparent', id: 'b', parent: 'a' });
    expect(commitSceneTx(doc)).toBeNull(); // inner
    applySceneDoc(doc, setX('b', 3));
    const tx = commitSceneTx(doc);
    expect(tx?.label).toBe('Add cube');
    expect(tx?.entries).toHaveLength(3);
    expect(doc.undo).toHaveLength(1);
    undoSceneDoc(doc);
    expect(doc.scene).toEqual(scene(ent('a')));
  });
  it('an empty transaction records nothing', () => {
    const doc = createSceneDoc(scene(ent('a')));
    beginSceneTx(doc, 'nothing');
    expect(commitSceneTx(doc)).toBeNull();
    expect(canUndoSceneDoc(doc)).toBe(false);
  });
  it('cancel rolls the open transaction back', () => {
    const doc = createSceneDoc(scene(ent('a')));
    beginSceneTx(doc, 'drag');
    applySceneDoc(doc, setX('a', 5));
    applySceneDoc(doc, { op: 'add', entities: [ent('b')] });
    const ops = cancelSceneTx(doc);
    expect(ops.length).toBeGreaterThan(0);
    expect(doc.scene).toEqual(scene(ent('a')));
    expect(doc.undo).toHaveLength(0);
  });
  it('a failing op changes nothing and is not recorded', () => {
    const doc = createSceneDoc(scene(ent('a')));
    beginSceneTx(doc, 'bad');
    expect(() => applySceneDoc(doc, [setX('a', 1), { op: 'remove', id: 'x' }])).toThrow(
      expect.objectContaining({ name: 'SceneOpError' }),
    );
    expect(xOf(doc, 'a')).toBe(0);
    expect(commitSceneTx(doc)).toBeNull();
  });
});

describe('coalescing (drags)', () => {
  it('many sets to one path become one entry; undo returns to the value before the drag', () => {
    const doc = createSceneDoc(scene(ent('a')));
    beginSceneTx(doc, 'Move', { coalesce: true });
    for (let i = 1; i <= 50; i++) {
      applySceneDoc(doc, setX('a', i));
      applySceneDoc(doc, { op: 'set', id: 'a', path: ['transform', 't', 1], value: -i });
    }
    const tx = commitSceneTx(doc)!;
    expect(tx.entries).toHaveLength(2);
    expect(xOf(doc, 'a')).toBe(50);
    undoSceneDoc(doc);
    expect(doc.scene.entities[0]!.transform.t).toEqual([0, 0, 0]);
    redoSceneDoc(doc);
    expect(doc.scene.entities[0]!.transform.t).toEqual([50, -50, 0]);
  });
  it('does not merge across an overlapping set (order matters there)', () => {
    const doc = createSceneDoc(scene(ent('a')));
    beginSceneTx(doc, 'Move', { coalesce: true });
    applySceneDoc(doc, setX('a', 1));
    applySceneDoc(doc, { op: 'set', id: 'a', path: ['transform', 't'], value: [7, 7, 7] });
    applySceneDoc(doc, setX('a', 2));
    expect(commitSceneTx(doc)!.entries).toHaveLength(3);
    undoSceneDoc(doc);
    expect(doc.scene.entities[0]!.transform.t).toEqual([0, 0, 0]);
  });
});

describe('undo / redo', () => {
  it('redo re-applies; a new step clears redo', () => {
    const doc = createSceneDoc(scene(ent('a')));
    applySceneDoc(doc, setX('a', 1));
    undoSceneDoc(doc);
    expect(canRedoSceneDoc(doc)).toBe(true);
    expect(redoSceneDoc(doc)).toEqual([setX('a', 1)]);
    expect(xOf(doc, 'a')).toBe(1);
    undoSceneDoc(doc);
    applySceneDoc(doc, setX('a', 9));
    expect(canRedoSceneDoc(doc)).toBe(false);
    expect(redoSceneDoc(doc)).toBeNull();
  });
  it('nothing to undo -> null', () => {
    expect(undoSceneDoc(createSceneDoc())).toBeNull();
  });
  it('undo / redo are refused while a transaction is open (a drag in progress, R412)', () => {
    const doc = createSceneDoc(scene(ent('a')));
    applySceneDoc(doc, setX('a', 1));
    applySceneDoc(doc, setX('a', 2));
    undoSceneDoc(doc); // x = 1: one undo, one redo entry
    beginSceneTx(doc, 'drag', { coalesce: true });
    applySceneDoc(doc, setX('a', 4));
    expect(canUndoSceneDoc(doc)).toBe(false);
    expect(undoSceneDoc(doc)).toBeNull();
    expect(redoSceneDoc(doc)).toBeNull();
    // the drag is untouched: still open, still one coalesced entry, the history as before
    expect(doc.open?.tx.entries).toHaveLength(1);
    expect([doc.undo.length, doc.redo.length]).toEqual([1, 1]);
    applySceneDoc(doc, setX('a', 5));
    expect([doc.undo.length, doc.redo.length]).toEqual([1, 1]);
    cancelSceneTx(doc); // Escape still restores
    expect(xOf(doc, 'a')).toBe(1);
    expect(canUndoSceneDoc(doc)).toBe(true);
    expect(canRedoSceneDoc(doc)).toBe(true);
  });
  it('keeps at most `limit` steps (the oldest go)', () => {
    const doc = createSceneDoc(scene(ent('a')), { limit: 3 });
    for (let i = 1; i <= 5; i++) applySceneDoc(doc, setX('a', i));
    expect(doc.undo).toHaveLength(3);
    while (undoSceneDoc(doc));
    expect(xOf(doc, 'a')).toBe(2);
  });
  it('the ops given are copied (a caller mutating them later changes nothing)', () => {
    const doc = createSceneDoc(scene(ent('a')));
    const op = { op: 'set', id: 'a', path: ['transform', 't'], value: [1, 2, 3] } as SceneOp & {
      value: number[];
    };
    applySceneDoc(doc, op);
    op.value[0] = 99;
    undoSceneDoc(doc);
    redoSceneDoc(doc);
    expect(doc.scene.entities[0]!.transform.t).toEqual([1, 2, 3]);
  });
});

describe('layers', () => {
  it('runtime ops are not undoable and ids are unique across layers', () => {
    const doc = createSceneDoc(scene(ent('a')));
    applySceneDoc(doc, { op: 'add', entities: [ent('spark')] }, 'runtime');
    expect(doc.runtime.entities.map((e) => e.id)).toEqual(['spark']);
    expect(canUndoSceneDoc(doc)).toBe(false);
    expect(() => applySceneDoc(doc, { op: 'add', entities: [ent('spark')] })).toThrow(
      /already exists/,
    );
    expect(() => applySceneDoc(doc, { op: 'add', entities: [ent('a')] }, 'runtime')).toThrow(
      /already exists/,
    );
  });
  it('load clears the history and the runtime layer', () => {
    const doc = createSceneDoc(scene(ent('a')));
    applySceneDoc(doc, setX('a', 1));
    applySceneDoc(doc, { op: 'add', entities: [ent('r')] }, 'runtime');
    const rev = doc.revision;
    loadSceneDoc(doc, scene(ent('z')));
    expect(doc.runtime.entities).toEqual([]);
    expect(canUndoSceneDoc(doc)).toBe(false);
    expect(doc.revision).toBeGreaterThan(rev);
    applySceneDoc(doc, { op: 'add', entities: [ent('r')] }, 'runtime');
    clearRuntimeSceneDoc(doc);
    expect(doc.runtime.entities).toEqual([]);
  });
});

describe('property: random op sequences then full undo return to the start', () => {
  /** Small deterministic PRNG (mulberry32). */
  const rng = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  /** A random op: mostly valid against `s`, sometimes invalid (those must be refused cleanly). */
  const randomOp = (s: Scene, r: () => number, next: () => string): SceneOp => {
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
    const ids = s.entities.map((e) => e.id);
    const any = () => (ids.length > 0 && r() < 0.9 ? pick(ids) : 'missing');
    const k = r();
    if (k < 0.3 || ids.length === 0) {
      const n = 1 + Math.floor(r() * 3);
      const batch: Entity[] = [];
      for (let i = 0; i < n; i++) {
        const parent =
          i > 0 && r() < 0.5 ? batch[0]!.id : ids.length > 0 && r() < 0.5 ? pick(ids) : null;
        batch.push(ent(next(), parent));
      }
      const total = s.entities.length + n;
      const at =
        r() < 0.5
          ? undefined
          : [...new Set(batch.map(() => Math.floor(r() * total)))].sort((a, b) => a - b);
      return at && at.length === n
        ? { op: 'add', entities: batch, at }
        : { op: 'add', entities: batch };
    }
    if (k < 0.45) return { op: 'remove', id: any() };
    if (k < 0.65)
      return {
        op: 'reparent',
        id: any(),
        parent: r() < 0.3 ? null : any(),
        ...(r() < 0.5 ? { index: Math.floor(r() * s.entities.length) } : {}),
      };
    const paths: SceneOp[] = [
      { op: 'set', id: any(), path: ['transform', 't', Math.floor(r() * 3)], value: r() * 10 },
      { op: 'set', id: any(), path: ['transform', 's'], value: [r(), r(), r()] },
      { op: 'set', id: any(), path: ['name'], value: `n${Math.floor(r() * 100)}` },
      {
        op: 'set',
        id: any(),
        path: ['actor'],
        value: roleSpec('mesh', 'cube', { color: [r(), r(), r()] }),
      },
      { op: 'set', id: any(), path: ['actor'], value: roleSpec('empty', undefined, {}) },
      { op: 'set', id: any(), path: rolePathOf('mesh', 'color', 1), value: r() },
      {
        op: 'set',
        id: any(),
        path: ['components', 'camera'],
        value: { fov: r() + 0.1, near: 0.1, far: 10, role: 'scene' },
      },
      { op: 'set', id: any(), path: ['components', 'camera'] },
    ];
    return pick(paths);
  };

  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`seed ${seed}`, () => {
      const r = rng(seed);
      let n = 0;
      const next = () => `e${seed}-${n++}`;
      const start = scene(ent('root'), ent('child', 'root'), ent('other'));
      const doc = createSceneDoc(start, { limit: 10_000 });
      const states: string[] = [JSON.stringify(doc.scene)];
      let refused = 0;
      for (let step = 0; step < 150; step++) {
        const coalesce = r() < 0.3;
        const grouped = r() < 0.4;
        if (grouped) beginSceneTx(doc, `tx${step}`, { coalesce });
        const count = grouped ? 1 + Math.floor(r() * 5) : 1;
        for (let i = 0; i < count; i++) {
          try {
            applySceneDoc(doc, randomOp(doc.scene, r, next));
          } catch (e) {
            expect(isSceneOpError(e)).toBe(true);
            refused++;
          }
        }
        if (grouped) commitSceneTx(doc);
        const now = JSON.stringify(doc.scene);
        if (now !== states[states.length - 1]) states.push(now);
        if (r() < 0.1) {
          // a mid-run undo / redo pair is a no-op
          if (undoSceneDoc(doc)) redoSceneDoc(doc);
          expect(JSON.stringify(doc.scene)).toBe(now);
        }
      }
      expect(refused).toBeGreaterThan(0); // the generator does hit invalid ops
      expect(doc.undo.length).toBeGreaterThan(20);
      while (undoSceneDoc(doc));
      expect(doc.scene).toEqual(start);
      // and all the way forward again
      while (redoSceneDoc(doc));
      expect(JSON.stringify(doc.scene)).toBe(states[states.length - 1]);
    });
  }
});

describe('Play override (P404, decision 0015 Q110-Q112)', () => {
  it('Play keeps the authored scene aside; Stop brings it back with the Edit history', () => {
    const doc = createSceneDoc(scene(ent('a')));
    applySceneDoc(doc, setX('a', 1), 'scene', 'Move');
    const authored = doc.scene;
    const play = beginPlaySceneDoc(doc);
    expect(play.authored).toBe(authored);
    // Play starts with an empty runtime layer and no undo / redo of the Edit session
    expect(canUndoSceneDoc(doc)).toBe(false);
    applySceneDoc(doc, setX('a', 5), 'scene', 'Move');
    applySceneDoc(doc, { op: 'add', entities: [ent('r')] }, 'runtime');
    expect(xOf(doc, 'a')).toBe(5);
    expect(authored.entities[0]!.transform.t[0]).toBe(1); // copy-on-write: untouched
    expect(canUndoSceneDoc(doc)).toBe(true);
    undoSceneDoc(doc);
    expect(xOf(doc, 'a')).toBe(1);
    redoSceneDoc(doc);
    endPlaySceneDoc(doc, play);
    expect(doc.scene).toBe(authored);
    expect(xOf(doc, 'a')).toBe(1);
    expect(doc.runtime.entities).toEqual([]);
    // the Edit history from before Play is back, the Play-time steps are gone
    expect(doc.undo.map((t) => t.label)).toEqual(['Move']);
    expect(canRedoSceneDoc(doc)).toBe(false);
    undoSceneDoc(doc);
    expect(xOf(doc, 'a')).toBe(0);
  });

  it('an open transaction is cancelled on both sides (a drag across Play / Stop is dropped)', () => {
    const doc = createSceneDoc(scene(ent('a')));
    const play = beginPlaySceneDoc(doc);
    beginSceneTx(doc, 'Drag', { coalesce: true });
    applySceneDoc(doc, setX('a', 3));
    endPlaySceneDoc(doc, play);
    expect(doc.open).toBeNull();
    expect(xOf(doc, 'a')).toBe(0);
  });

  it('bumps the revision on Play and on Stop', () => {
    const doc = createSceneDoc(scene(ent('a')));
    const r0 = doc.revision;
    const play = beginPlaySceneDoc(doc);
    expect(doc.revision).toBeGreaterThan(r0);
    const r1 = doc.revision;
    endPlaySceneDoc(doc, play);
    expect(doc.revision).toBeGreaterThan(r1);
  });
});
