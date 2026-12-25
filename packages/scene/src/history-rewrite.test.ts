import { describe, expect, it } from 'vitest';
import {
  applySceneDoc,
  applySceneDocUntracked,
  beginSceneTx,
  cancelSceneTx,
  commitSceneTx,
  createSceneDoc,
  redoSceneDoc,
  rewriteSceneHistory,
  undoSceneDoc,
  type Entity,
  type SceneDoc,
} from './index';
import { rot, testEntity } from './test-builders';

const ent = (id: string, name: string): Entity =>
  testEntity({
    id,
    name,
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components: [],
  });
const setName = (id: string, value: string) => ({ op: 'set', id, path: ['name'], value }) as const;
const nameOf = (doc: SceneDoc, id: string) => doc.scene.entities.find((e) => e.id === id)?.name;
/** old -> new, as a rename does. */
const rename = (e: Entity): Entity => (e.name === 'old' ? { ...e, name: 'new' } : e);
const renameNow = (doc: SceneDoc) => {
  if (nameOf(doc, 'a') === 'old') applySceneDocUntracked(doc, [setName('a', 'new')]);
  rewriteSceneHistory(doc.scene, doc, rename);
};

describe('rewriteSceneHistory (DA2)', () => {
  it('recorded sets, adds and removals carry the new value both ways', () => {
    const doc = createSceneDoc({ version: 8, entities: [ent('a', 'first')] });
    applySceneDoc(doc, setName('a', 'old'));
    applySceneDoc(doc, { op: 'add', entities: [ent('b', 'old')] });
    applySceneDoc(doc, { op: 'remove', id: 'b' });
    undoSceneDoc(doc);
    undoSceneDoc(doc);
    renameNow(doc);
    expect(doc.undo).toHaveLength(1);
    expect(doc.redo).toHaveLength(2);
    undoSceneDoc(doc);
    expect(nameOf(doc, 'a')).toBe('first');
    redoSceneDoc(doc);
    expect(nameOf(doc, 'a')).toBe('new');
    redoSceneDoc(doc);
    expect(nameOf(doc, 'b')).toBe('new');
    redoSceneDoc(doc);
    expect(nameOf(doc, 'b')).toBeUndefined();
    undoSceneDoc(doc);
    expect(nameOf(doc, 'b')).toBe('new');
  });

  it('steps that do not name it stay the same ops', () => {
    const doc = createSceneDoc({ version: 8, entities: [ent('a', 'old')] });
    applySceneDoc(doc, { op: 'set', id: 'a', path: ['transform', 't', 0], value: 3 });
    const before = JSON.parse(JSON.stringify(doc.undo)) as SceneDoc['undo'];
    renameNow(doc);
    expect(doc.undo).toEqual(before);
  });

  it('an open transaction keeps its identity; its cancel and its step carry the new value', () => {
    const open = () => {
      const doc = createSceneDoc({ version: 8, entities: [ent('a', 'old'), ent('b', 'x')] });
      beginSceneTx(doc, 'drag', { coalesce: true });
      applySceneDoc(doc, setName('a', 'mid'));
      const tx = doc.open!.tx;
      renameNow(doc);
      expect(doc.open!.tx).toBe(tx);
      return doc;
    };
    const cancelled = open();
    cancelSceneTx(cancelled);
    expect(nameOf(cancelled, 'a')).toBe('new');
    const kept = open();
    commitSceneTx(kept);
    undoSceneDoc(kept);
    expect(nameOf(kept, 'a')).toBe('new');
  });

  it('passes over a step that no longer applies (undo drops it); the others are rewritten', () => {
    const doc = createSceneDoc({ version: 8, entities: [ent('a', 'first'), ent('b', 'x')] });
    applySceneDoc(doc, setName('a', 'old'));
    applySceneDoc(doc, setName('a', 'mid0'));
    applySceneDoc(doc, setName('a', 'old'));
    applySceneDoc(doc, setName('b', 'y'));
    applySceneDoc(doc, setName('a', 'mid'));
    applySceneDocUntracked(doc, [{ op: 'remove', id: 'b' }]);
    expect(() => renameNow(doc)).not.toThrow();
    undoSceneDoc(doc);
    expect(nameOf(doc, 'a')).toBe('new');
    expect(undoSceneDoc(doc)).toBeNull(); // b's step: dropped
    undoSceneDoc(doc);
    undoSceneDoc(doc);
    expect(nameOf(doc, 'a')).toBe('new');
  });
});
