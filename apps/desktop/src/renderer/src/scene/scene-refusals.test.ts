// R415: refused scene edits are visible: one Console line (source `scene`) in plain words per
// refusal, busy refusals at most once per drag, and the SDF map file cap kept for the inspector.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_SDF_MAP_FILES, type Entity, type Scene } from '@render-riff/scene';
import { createConsoleLog, type ConsoleLog } from '../console/console-log';
import {
  addEntity,
  addCube,
  beginValueDrag,
  deleteEntities,
  renameEntity,
  setEntityValue,
} from './scene-edits';
import {
  explainSceneOpError,
  getSceneRefusals,
  sceneRefusalEntry,
  sdfMapRefusalOf,
  setSceneRefusalsLog,
} from './scene-refusals';
import { cubeEntity } from './scene-tree';
import {
  applyEditorSceneUntracked,
  canUndoEditorScene,
  createEditorScene,
  undoEditorScene,
  type EditorScene,
} from './scene-store';
import { roleDataOf, rolePathOf, rot, testEntity } from '@render-riff/scene/src/test-builders';

const sdf = (id: string, map: string): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'sdf',
    data: { map, size: [0.5, 0.5, 0.5], color: [1, 1, 1] },
    components: [],
  });
/** `n` SDF objects, each with its own map file (none of them the default sphere). */
const sdfScene = (n: number): Scene => ({
  version: 8,
  entities: Array.from({ length: n }, (_, i) => sdf(`s${i}`, `m${i}.glsl`)),
});
const make = (s: Scene): { store: EditorScene; log: ConsoleLog } => {
  const store = createEditorScene('main', s);
  const log = createConsoleLog();
  setSceneRefusalsLog(store, log);
  return { store, log };
};
const messages = (log: ConsoleLog) => log.lines.map((l) => l.message);

afterEach(() => vi.restoreAllMocks());

describe('refused scene edits (R415)', () => {
  it('explains the op applier messages in plain words', () => {
    expect(
      explainSceneOpError(
        'set actor.data.map: entity s3: too many SDF map files (limit 16 distinct files per scene)',
      ),
    ).toEqual({
      kind: 'sdf-map-cap',
      reason:
        'the scene already uses 16 different SDF map files, the most it can have; reuse one of ' +
        'those files or remove an SDF object that uses another one',
    });
    expect(explainSceneOpError('reparent: b is inside a (would make a cycle)')).toEqual({
      kind: 'invalid',
      reason: 'an entity cannot be moved inside itself or its own children',
    });
    expect(explainSceneOpError('add: too many entities (4097, limit 4096)').reason).toBe(
      'the scene already has the most entities it can hold (4096)',
    );
    expect(explainSceneOpError('set name: name must be a string').reason).toBe(
      'the scene would not be valid (set name: name must be a string)',
    );
    expect(
      sceneRefusalEntry({ kind: 'busy', label: 'Rename', reason: 'because', entity: null }),
    ).toEqual({ level: 'warn', source: 'scene', message: 'Rename was not applied: because' });
  });

  it('a 17th distinct SDF map file: one Console line, kept for that entity, cleared by its next edit', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // 16 files in use; one more object shares m0
    const s0 = sdfScene(MAX_SDF_MAP_FILES);
    const { store, log } = make({ ...s0, entities: [...s0.entities, sdf('x', 'm0.glsl')] });
    // a file already in use is fine, a new one would be the 17th
    expect(setEntityValue(store, 'x', rolePathOf('sdf', 'map'), 'm1.glsl', 'Set SDF map')).toBe(
      true,
    );
    expect(log.lines).toHaveLength(0);
    expect(setEntityValue(store, 'x', rolePathOf('sdf', 'map'), 'new.glsl', 'Set SDF map')).toBe(
      false,
    );
    expect(roleDataOf(store.doc.scene.entities.at(-1)!)['map']).toBe('m1.glsl');
    expect(log.lines).toHaveLength(1);
    expect(log.lines[0]).toMatchObject({ level: 'warn', source: 'scene' });
    expect(log.lines[0]!.message).toBe(
      'Set SDF map was not applied: the scene already uses 16 different SDF map files, the most ' +
        'it can have; reuse one of those files or remove an SDF object that uses another one',
    );
    const r = getSceneRefusals(store);
    expect(sdfMapRefusalOf(r.last, 'x')?.label).toBe('Set SDF map');
    expect(sdfMapRefusalOf(r.last, 's0')).toBeNull();
    // an edit of another entity keeps the note; one of this entity clears it
    expect(renameEntity(store, 's2', 'Two')).toBe(true);
    expect(sdfMapRefusalOf(r.last, 'x')).not.toBeNull();
    expect(renameEntity(store, 'x', 'X')).toBe(true);
    expect(r.last).toBeNull();
    expect(log.lines).toHaveLength(1);
  });

  it('adding an SDF object over the cap is refused with a Console line', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, log } = make(sdfScene(MAX_SDF_MAP_FILES));
    expect(addEntity(store, 'sdf', null)).toBeNull();
    expect(store.doc.scene.entities).toHaveLength(MAX_SDF_MAP_FILES);
    expect(messages(log)).toEqual([
      expect.stringMatching(/^Add SDF Object was not applied: the scene already uses 16 different/),
    ]);
    // a delete frees a file: the add goes through and the refusal is gone
    expect(deleteEntities(store, ['s0'])).toBe(true);
    expect(getSceneRefusals(store).last).toBeNull();
    expect(addEntity(store, 'sdf', null)).not.toBeNull();
    expect(log.lines).toHaveLength(1);
  });

  it('any other validation failure is a Console line too (the reason quoted)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, log } = make({ version: 8, entities: [cubeEntity('a', 'A', null)] });
    expect(setEntityValue(store, 'a', ['actor', 'sub'], 'nope')).toBe(false);
    expect(log.lines).toHaveLength(1);
    expect(log.lines[0]!.message).toMatch(/^Edit was not applied: the scene would not be valid \(/);
    // not an SDF map refusal: nothing for the inspector's SDF section
    expect(sdfMapRefusalOf(getSceneRefusals(store).last, 'a')).toBeNull();
  });

  it('edits while a drag is open: refused, one Console line per drag', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, log } = make({ version: 8, entities: [cubeEntity('a', 'A', null)] });
    const drag = beginValueDrag(store, 'a', ['transform', 't', 0], 'Drag x')!;
    expect(drag).not.toBeNull();
    drag.update(1);
    expect(renameEntity(store, 'a', 'B')).toBe(false);
    expect(addCube(store, null)).toBeNull();
    expect(setEntityValue(store, 'a', ['transform', 't', 1], 2)).toBe(false);
    expect(beginValueDrag(store, 'a', ['transform', 't', 2])).toBeNull();
    expect(messages(log)).toEqual([
      'Rename was not applied: a drag is in progress; release the mouse first',
    ]);
    drag.end();
    expect(renameEntity(store, 'a', 'B')).toBe(true);
    // the next drag reports again (once)
    const d2 = beginValueDrag(store, 'a', ['transform', 't', 0], 'Drag x')!;
    expect(deleteEntities(store, ['a'])).toBe(false);
    expect(deleteEntities(store, ['a'])).toBe(false);
    d2.cancel();
    expect(messages(log)).toEqual([
      'Rename was not applied: a drag is in progress; release the mouse first',
      'Delete entity was not applied: a drag is in progress; release the mouse first',
    ]);
  });
});

describe('an undo step that no longer applies (DA2)', () => {
  it('is dropped with one Console line that names it; the next undo takes the older step', () => {
    const { store, log } = make({ version: 8, entities: [sdf('a', 'm.glsl'), sdf('b', 'm.glsl')] });
    renameEntity(store, 'a', 'A');
    setEntityValue(store, 'b', ['transform', 't', 0], 2, 'Move b');
    applyEditorSceneUntracked(store, [{ op: 'remove', id: 'b' }]);
    expect(undoEditorScene(store)).toBe(false);
    expect(messages(log)).toEqual([
      'Undo of "Move b" was dropped, it no longer applies: the scene would not be valid (no entity b); Undo again for the next step',
    ]);
    expect(undoEditorScene(store)).toBe(true);
    expect(store.doc.scene.entities.map((e) => e.name)).toEqual(['a']);
    expect(canUndoEditorScene(store)).toBe(false);
    expect(log.lines).toHaveLength(1);
  });
});
