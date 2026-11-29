import { describe, expect, it, vi } from 'vitest';
import type { Entity, Scene, SceneOp } from '@render-riff/scene';
import type { EngineCommand } from '../host/protocol';
import {
  applyEditorScene,
  createEditorScene,
  loadEditorScene,
  playingEditorScene,
} from '../scene/scene-store';
import {
  createPlayController,
  linkPlayController,
  runPlayController,
  watchStorePlayController,
} from './play-controller';

const ent = (id: string): Entity => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type: 'empty', data: {} },
  components: {},
});
const scene = (...entities: Entity[]): Scene => ({ version: 4, entities });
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
  const c = createPlayController({
    store: () => store,
    send: (cmd) => void sent.push(cmd),
    showOutput,
    showGameTab,
  });
  watchStorePlayController(c, store);
  return { c, store, sent, showOutput, showGameTab };
}

describe('Play controller (P404)', () => {
  it('Play (PIE): override on, output restarted into Play, Game view tab forward; Stop: back', () => {
    const { c, store, sent, showGameTab, showOutput } = setup();
    runPlayController(c, 'toggle');
    expect(playingEditorScene(store)).toBe(true);
    expect(sent).toEqual([{ type: 'play.set', playing: true, restart: true }]);
    expect(showGameTab).toHaveBeenCalledTimes(1);
    expect(showOutput).not.toHaveBeenCalled();
    applyEditorScene(store, setX(5));
    runPlayController(c, 'stop');
    expect(playingEditorScene(store)).toBe(false);
    expect(store.doc.scene.entities[0]!.transform.t[0]).toBe(0);
    expect(sent.at(-1)).toEqual({ type: 'play.set', playing: false, restart: true });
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
    expect(sent.slice(-2)).toEqual([
      { type: 'play.set', playing: false, restart: true },
      { type: 'play.set', playing: true, restart: true },
    ]);
    expect(c.state.target).toBe('standalone');
  });

  it('a new link re-sends the state without a restart; a scene load while playing goes to Edit', () => {
    const { c, store, sent } = setup();
    linkPlayController(c);
    expect(sent.at(-1)).toEqual({ type: 'play.set', playing: false, restart: false });
    runPlayController(c, 'toggle');
    linkPlayController(c);
    expect(sent.at(-1)).toEqual({ type: 'play.set', playing: true, restart: false });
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
});
