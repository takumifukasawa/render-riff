import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Scene } from '@render-riff/scene';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';
import type { SceneLoadResult } from '../../../shared/preload-api';
import type { SceneSaveAnswer, SceneSaveMode } from '../../../shared/scene-save';
import {
  createSceneAutosave,
  disposeSceneAutosave,
  flushSceneAutosave,
  leaveSceneAutosave,
  sceneAutosaveFailed,
} from './scene-autosave';
import { resolveSceneConflict } from './scene-conflict';
import { createSceneNotices } from './scene-notice';
import { sceneReplaceOps } from './scene-replace';
import {
  applyEditorScene,
  beginPlayEditorScene,
  createEditorScene,
  undoEditorScene,
} from './scene-store';

const FILE = 'scenes/main.scene.json';
const ent = (id: string, name = id, parent: string | null = null) =>
  testEntity({
    id,
    name,
    parent,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components: [],
  });
const scene = (...entities: ReturnType<typeof ent>[]): Scene => ({ version: 8, entities });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** An editor over a fake main that compares like main/scene-save.ts. */
function rig(first = scene(ent('a'))) {
  const main = {
    file: first as Scene,
    known: first as Scene,
    problem: null as string | null,
    sent: [] as SceneSaveMode[],
    copies: [] as Scene[],
    fail: false,
  };
  const save = async (_n: string, s: Scene, mode: SceneSaveMode): Promise<SceneSaveAnswer> => {
    main.sent.push(mode);
    if (main.fail) throw new Error('disk full');
    if (main.file !== main.known && mode !== 'overwrite') {
      const conflict = { file: FILE, problem: main.problem };
      if (mode === 'save') return { conflict };
      main.copies.push(s);
      return { conflict, kept: `${FILE}.mine1` };
    }
    main.file = main.known = s;
    return {};
  };
  const load = vi.fn(async (name: string): Promise<SceneLoadResult> => {
    main.known = main.file;
    return { name, scene: main.file, origin: 'file' };
  });
  const store = createEditorScene('main', first);
  const notices = createSceneNotices();
  const log: string[] = [];
  const errors: (number | null)[] = [];
  const deps = {
    notices,
    load,
    stopPlay: vi.fn(),
    log: (level: string, m: string) => void log.push(`${level} ${m}`),
  };
  const a = createSceneAutosave(store, {
    save,
    onError: (_e, retryMs) => void errors.push(retryMs),
    onConflict: () => void resolveSceneConflict(deps, a),
  });
  const rename = (name: string) =>
    applyEditorScene(store, { op: 'set', id: 'a', path: ['name'], value: name });
  const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  const names = (s: Scene) => s.entities.map((e) => e.name);
  const outside = (s: Scene) => void (main.file = s);
  const choose = async (v: string) => {
    notices.choice!.answer(v);
    await wait();
  };
  return { main, store, notices, log, errors, deps, a, rename, wait, names, outside, choose };
}

describe('a scene file changed outside the app (SV1)', () => {
  it('asks once; edits go on and nothing is written while the question is open', async () => {
    const r = rig();
    const theirs = scene(ent('a', 'theirs'));
    r.outside(theirs);
    r.rename('mine');
    await r.wait(400);
    const question = r.notices.current;
    expect(question).toMatchObject({
      kind: 'choose',
      choices: [{ value: 'reload' }, { value: 'mine' }],
    });
    r.rename('mine2');
    await r.wait(60_000);
    expect(r.notices.current).toBe(question);
    expect(r.main.sent).toEqual(['save']);
    expect(r.main.file).toBe(theirs);
    expect(r.names(r.store.doc.scene)).toEqual(['mine2']);
  });

  it('Reload takes the file as one undo step and does not write it back; Undo is saved', async () => {
    const r = rig();
    r.outside(scene(ent('a', 'theirs'), ent('b')));
    r.rename('mine');
    await r.wait(400);
    await r.choose('reload');
    expect(r.names(r.store.doc.scene)).toEqual(['theirs', 'b']);
    expect(r.store.doc.undo).toHaveLength(2);
    await r.wait(60_000);
    expect(r.main.sent).toEqual(['save']);
    expect(r.notices.current).toBeNull();
    undoEditorScene(r.store);
    await r.wait(400);
    expect(r.names(r.main.file)).toEqual(['mine']);
  });

  it('Reload during Play ends it: the file is the authored scene', async () => {
    const r = rig();
    r.outside(scene(ent('a', 'theirs')));
    r.rename('mine');
    beginPlayEditorScene(r.store);
    r.rename('play');
    await r.wait(400);
    await r.choose('reload');
    expect(r.deps.stopPlay).toHaveBeenCalled();
    expect(r.store.play).toBeNull();
    expect(r.names(r.store.doc.scene)).toEqual(['theirs']);
  });

  it('Keep mine writes the latest edits; the next save is an ordinary one', async () => {
    const r = rig();
    r.outside(scene(ent('a', 'theirs')));
    r.rename('mine');
    await r.wait(400);
    r.rename('mine2');
    await r.choose('mine');
    expect(r.names(r.main.file)).toEqual(['mine2']);
    r.rename('mine3');
    await r.wait(400);
    expect(r.main.sent).toEqual(['save', 'overwrite', 'save']);
    expect(r.names(r.main.file)).toEqual(['mine3']);
  });

  it('an outside text that is no scene cannot be reloaded', async () => {
    const r = rig();
    r.outside(scene());
    r.main.problem = '$: not JSON';
    r.rename('mine');
    await r.wait(400);
    expect(r.notices.choice).toMatchObject({
      message: expect.stringContaining('not JSON'),
      choices: [{ value: 'mine' }],
    });
  });

  it('a Reload that finds no usable file keeps the scene and saves it', async () => {
    const r = rig();
    r.outside(scene(ent('a', 'theirs')));
    r.rename('mine');
    await r.wait(400);
    r.deps.load.mockImplementation(async (name) => {
      r.main.known = r.main.file; // main made a new file
      return { name, scene: scene(), origin: 'created' };
    });
    await r.choose('reload');
    expect(r.names(r.store.doc.scene)).toEqual(['mine']);
    expect(r.names(r.main.file)).toEqual(['mine']);
    expect(r.log.at(-1)).toMatch(/^error .*could not be reloaded/);
  });

  it('leaving keeps the scene in a copy, the question goes with the autosave', async () => {
    const r = rig();
    const theirs = scene(ent('a', 'theirs'));
    r.outside(theirs);
    r.rename('mine');
    await r.wait(400);
    r.rename('last');
    expect(await leaveSceneAutosave(r.a)).toBe(true);
    expect(r.main.copies.map(r.names)).toEqual([['last']]);
    expect(r.main.file).toBe(theirs);
    disposeSceneAutosave(r.a);
    expect(r.notices.current).toBeNull();
  });

  it('leaving inside the debounce, or while a save is on its way, loses nothing either', async () => {
    const r = rig();
    r.outside(scene(ent('a', 'theirs')));
    r.rename('mine');
    void flushSceneAutosave(r.a); // not answered yet
    void leaveSceneAutosave(r.a); // pagehide: must be sent at once
    expect(r.main.sent).toEqual(['save', 'leave']);
    await r.wait();
    expect(r.main.copies.map(r.names)).toEqual([['mine']]);
  });
});

describe('a scene save that fails (SV1, M4)', () => {
  it('is retried with backoff without a new edit; a success clears the state', async () => {
    const r = rig();
    r.main.fail = true;
    r.rename('x');
    await r.wait(400);
    expect(r.errors).toEqual([1000]);
    await r.wait(1000);
    expect(r.errors).toEqual([1000, 2000]);
    expect(sceneAutosaveFailed(r.a)).toBe(true);
    r.main.fail = false;
    await r.wait(2000);
    expect(r.names(r.main.file)).toEqual(['x']);
    expect([sceneAutosaveFailed(r.a), r.a.pending, r.a.failures]).toEqual([false, false, 0]);
    await r.wait(60_000);
    expect(r.main.sent).toHaveLength(3);
  });

  it('is not retried once the scene is gone from the page', async () => {
    const r = rig();
    r.main.fail = true;
    r.rename('x');
    void leaveSceneAutosave(r.a);
    disposeSceneAutosave(r.a);
    await r.wait(60_000);
    expect(r.main.sent).toEqual(['leave']);
  });
});

describe('sceneReplaceOps', () => {
  it('sets only the changed fields when the tree is the same, else replaces all', () => {
    const from = scene(ent('a'), ent('b', 'b', 'a'));
    expect(sceneReplaceOps(from, scene(ent('a'), ent('b', 'B', 'a')))).toEqual([
      { op: 'set', id: 'b', path: ['name'], value: 'B' },
    ]);
    const to = scene(ent('b'), ent('a', 'A', 'b'));
    const store = createEditorScene('main', from);
    applyEditorScene(store, sceneReplaceOps(from, to));
    expect(store.doc.scene).toEqual(to);
    undoEditorScene(store);
    expect(store.doc.scene).toEqual(from);
    applyEditorScene(store, sceneReplaceOps(from, scene()));
    expect(store.doc.scene.entities).toEqual([]);
  });
});
