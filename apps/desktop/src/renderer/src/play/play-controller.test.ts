import { describe, expect, it, vi } from 'vitest';
import type { Entity, OverridePatch, Scene, SceneOp } from '@render-riff/scene';
import type { EngineCommand } from '../host/protocol';
import {
  applyEditorScene,
  createEditorScene,
  loadEditorScene,
  playingEditorScene,
  setKeepEditorScene,
} from '../scene/scene-store';
import {
  adoptLinkPlayController,
  createPlayController,
  linkPlayController,
  runPlayController,
  watchStorePlayController,
} from './play-controller';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';

const ent = (id: string): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components: [],
  });
const scene = (...entities: Entity[]): Scene => ({ version: 6, entities });
const setX = (x: number): SceneOp => ({
  op: 'set',
  id: 'a',
  path: ['transform', 't', 0],
  value: x,
});

function setup() {
  const store = createEditorScene('main', scene(ent('a')));
  const sent: EngineCommand[] = [];
  const showOutput = vi.fn();
  const showGameTab = vi.fn();
  let patch: OverridePatch | null = null;
  const c = createPlayController({
    store: () => store,
    send: (cmd) => void sent.push(cmd),
    showOutput,
    showGameTab,
    scriptPatch: () => patch,
  });
  watchStorePlayController(c, store);
  return {
    c,
    store,
    sent,
    showOutput,
    showGameTab,
    setPatch: (p: OverridePatch | null) => void (patch = p),
  };
}

describe('Play controller (P404)', () => {
  it('Play (PIE): override on, output restarted into Play, Game view tab forward; Stop: back', () => {
    const { c, store, sent, showGameTab, showOutput } = setup();
    runPlayController(c, 'toggle');
    expect(playingEditorScene(store)).toBe(true);
    expect(sent).toEqual([
      {
        type: 'play.set',
        playing: true,
        restart: true,
        target: 'pie',
        authored: { name: 'main', scene: store.play!.authored },
      },
    ]);
    expect(showGameTab).toHaveBeenCalledTimes(1);
    expect(showOutput).not.toHaveBeenCalled();
    applyEditorScene(store, setX(5));
    runPlayController(c, 'stop');
    expect(playingEditorScene(store)).toBe(false);
    expect(store.doc.scene.entities[0]!.transform.t[0]).toBe(0);
    expect(sent.at(-1)).toEqual({ type: 'play.set', playing: false, restart: true });
  });

  it('PF02 C4: a Stop for a scene open does not restart the output; the load after it sends nothing more', () => {
    const { c, store, sent } = setup();
    runPlayController(c, 'standalone');
    sent.length = 0;
    runPlayController(c, 'stop', { restartOutput: false });
    loadEditorScene(store, 'two', scene(ent('b')));
    // one play.set, no restart: the snapshot of 'two' restarts the output (engine-service)
    expect(sent).toEqual([{ type: 'play.set', playing: false, restart: false }]);
  });

  it('Standalone shows the output window; from PIE it does not restart (one world)', () => {
    const { c, sent, showOutput } = setup();
    runPlayController(c, 'toggle');
    runPlayController(c, 'standalone');
    expect(showOutput).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1); // no second play.set
    expect(c.state).toEqual({ mode: 'play', target: 'standalone' });
  });

  it('Restart while playing = Stop + Play: the Play edits are discarded, the output restarted', () => {
    const { c, store, sent } = setup();
    runPlayController(c, 'standalone');
    applyEditorScene(store, setX(3));
    runPlayController(c, 'restart');
    expect(playingEditorScene(store)).toBe(true);
    expect(store.doc.scene.entities[0]!.transform.t[0]).toBe(0);
    // RV02: ONE play.set for the Restart (the output restarts once)
    expect(sent).toHaveLength(2);
    expect(sent.at(-1)).toEqual({
      type: 'play.set',
      playing: true,
      restart: true,
      target: 'standalone',
      authored: { name: 'main', scene: store.play!.authored },
    });
    expect(c.state.target).toBe('standalone');
  });

  it('a new link re-sends the state without a restart; a scene load while playing goes to Edit', () => {
    const { c, store, sent } = setup();
    linkPlayController(c);
    expect(sent.at(-1)).toEqual({ type: 'play.set', playing: false, restart: false });
    runPlayController(c, 'toggle');
    linkPlayController(c);
    // RV02: with the authored scene (the output's last-good keeps it, never the override)
    expect(sent.at(-1)).toEqual({
      type: 'play.set',
      playing: true,
      restart: false,
      target: 'pie',
      authored: { name: 'main', scene: store.play!.authored },
    });
    loadEditorScene(store, 'other', scene(ent('z')));
    expect(c.state.mode).toBe('edit');
    expect(sent.at(-1)).toEqual({ type: 'play.set', playing: false, restart: true });
  });

  it('a Play started before the scene loaded: the store joins it when watched', () => {
    const sent: EngineCommand[] = [];
    let store: ReturnType<typeof createEditorScene> | null = null;
    const c = createPlayController({
      store: () => store,
      send: (cmd) => void sent.push(cmd),
      showOutput: () => {},
      showGameTab: () => {},
    });
    runPlayController(c, 'standalone');
    store = createEditorScene('main', scene(ent('a')));
    watchStorePlayController(c, store);
    expect(playingEditorScene(store)).toBe(true);
  });

  it('RV02: a new link to an output that plays while this editor is in Edit (editor reload) adopts that Play', () => {
    const { c, store, sent, showOutput, showGameTab } = setup();
    const override = scene({ ...ent('a'), transform: { ...ent('a').transform, t: [7, 0, 0] } });
    const runtime = scene(ent('r'));
    adoptLinkPlayController(c, {
      playing: true,
      target: 'standalone',
      relinked: true,
      scene: { name: 'main', scene: override, runtime },
    });
    expect(c.state).toEqual({ mode: 'play', target: 'standalone' });
    expect(playingEditorScene(store)).toBe(true);
    expect(store.doc.scene.entities[0]!.transform.t[0]).toBe(7); // the output's override
    expect(store.doc.runtime.entities.map((e) => e.id)).toEqual(['r']);
    expect(store.play!.authored.entities[0]!.transform.t[0]).toBe(0); // the page's authored scene
    expect(sent).toEqual([]); // no Stop, no restart
    expect(showOutput).not.toHaveBeenCalled();
    expect(showGameTab).not.toHaveBeenCalled();
    linkPlayController(c);
    expect(sent).toEqual([
      {
        type: 'play.set',
        playing: true,
        restart: false,
        target: 'standalone',
        authored: { name: 'main', scene: store.play!.authored },
      },
    ]);
    // Stop discards the adopted override: the authored scene is back
    runPlayController(c, 'stop');
    expect(store.doc.scene.entities[0]!.transform.t[0]).toBe(0);
    expect(sent.at(-1)).toEqual({ type: 'play.set', playing: false, restart: true });
  });

  it('RV02: an output in Edit, or an editor already playing (output reload), changes nothing on the editor', () => {
    const { c, store } = setup();
    adoptLinkPlayController(c, { playing: false, target: null, relinked: true, scene: null });
    adoptLinkPlayController(c, null); // no answer
    expect(c.state.mode).toBe('edit');
    expect(playingEditorScene(store)).toBe(false);
    runPlayController(c, 'toggle');
    applyEditorScene(store, setX(4));
    adoptLinkPlayController(c, {
      playing: true,
      target: 'standalone',
      relinked: false,
      scene: { name: 'main', scene: scene(ent('a')), runtime: scene() },
    });
    expect(c.state).toEqual({ mode: 'play', target: 'pie' });
    expect(store.doc.scene.entities[0]!.transform.t[0]).toBe(4); // the editor's override kept
  });

  it('RV02: an adopted Play before the scene loaded joins the store with the override; a foreign / bad override is not taken', () => {
    let store: ReturnType<typeof createEditorScene> | null = null;
    const c = createPlayController({
      store: () => store,
      send: () => {},
      showOutput: () => {},
      showGameTab: () => {},
    });
    const override = scene({ ...ent('a'), transform: { ...ent('a').transform, t: [2, 0, 0] } });
    adoptLinkPlayController(c, {
      playing: true,
      target: 'pie',
      relinked: true,
      scene: { name: 'main', scene: override, runtime: scene() },
    });
    store = createEditorScene('main', scene(ent('a')));
    watchStorePlayController(c, store);
    expect(playingEditorScene(store)).toBe(true);
    expect(store.doc.scene.entities[0]!.transform.t[0]).toBe(2);
    // another scene's override (or one that does not validate): Play from the authored scene
    for (const running of [
      { name: 'other', scene: override, runtime: scene() },
      { name: 'main', scene: { version: 6, entities: [{ id: 1 }] }, runtime: scene() },
      { name: 'main', scene: override, runtime: scene(ent('a')) }, // id clash across layers
    ]) {
      const s2 = createEditorScene('main', scene(ent('a')));
      const c2 = createPlayController({
        store: () => s2,
        send: () => {},
        showOutput: () => {},
        showGameTab: () => {},
      });
      adoptLinkPlayController(c2, {
        playing: true,
        target: 'pie',
        relinked: true,
        scene: running as never,
      });
      expect(playingEditorScene(s2)).toBe(true);
      expect(s2.doc.scene.entities[0]!.transform.t[0]).toBe(0);
      expect(s2.doc.runtime.entities).toEqual([]);
    }
  });

  it('RV02: the absolute play request: Edit -> Play (PIE); while playing nothing', () => {
    const { c, sent } = setup();
    runPlayController(c, 'play');
    expect(c.state).toEqual({ mode: 'play', target: 'pie' });
    runPlayController(c, 'play'); // a second source asking the same: no Stop
    expect(c.state).toEqual({ mode: 'play', target: 'pie' });
    expect(sent).toHaveLength(1);
  });
});

describe('Keep after Stop through the Play controller (SA07)', () => {
  const mark = { id: 'a', path: ['transform', 't'] };

  it('Stop writes the kept Play edit; a driven value comes from the last script patch', () => {
    const { c, store, setPatch } = setup();
    runPlayController(c, 'toggle');
    applyEditorScene(store, setX(3));
    setKeepEditorScene(store, mark);
    setKeepEditorScene(store, { id: 'a', path: ['transform', 's'] });
    setPatch({ a: { transform: { s: [2, 2, 2] } } });
    runPlayController(c, 'toggle'); // Stop
    expect(playingEditorScene(store)).toBe(false);
    const a = store.doc.scene.entities[0]!;
    expect(a.transform.t[0]).toBe(3);
    expect(a.transform.s).toEqual([2, 2, 2]);
    expect(store.doc.undo).toHaveLength(1); // one transaction
    expect(store.keeps).toEqual([]);
  });

  it('Restart keeps too, and the new Play starts with no marks', () => {
    const { c, store } = setup();
    runPlayController(c, 'toggle');
    applyEditorScene(store, setX(5));
    setKeepEditorScene(store, mark);
    runPlayController(c, 'restart');
    expect(playingEditorScene(store)).toBe(true);
    expect(store.play!.authored.entities[0]!.transform.t[0]).toBe(5);
    expect(store.doc.scene.entities[0]!.transform.t[0]).toBe(5);
    expect(store.keeps).toEqual([]);
  });

  it('RV02: a new link while playing re-sends the keeps after the Play state', () => {
    const { c, store, sent } = setup();
    runPlayController(c, 'toggle');
    setKeepEditorScene(store, mark);
    linkPlayController(c);
    expect(sent.at(-2)).toMatchObject({ type: 'play.set', playing: true });
    expect(sent.at(-1)).toEqual({
      type: 'script.keep',
      fields: [{ id: 'a', field: 'transform.t' }],
    });
    runPlayController(c, 'toggle');
    linkPlayController(c);
    expect(sent.at(-1)).toMatchObject({ type: 'play.set', playing: false });
  });

  it('unmarked Play edits are still dropped on Stop', () => {
    const { c, store } = setup();
    runPlayController(c, 'toggle');
    applyEditorScene(store, setX(5));
    runPlayController(c, 'toggle');
    expect(store.doc.scene.entities[0]!.transform.t[0]).toBe(0);
    expect(store.doc.undo).toHaveLength(0);
  });
});
