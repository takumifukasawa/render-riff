// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { Scene } from '@render-riff/scene';
import type { SceneApi, SceneLoadResult } from '../../../shared/preload-api';
import type { EngineCommand } from '../host/protocol';
import type { EngineClient } from '../host/transport';

const scene = (...ids: string[]): Scene => ({
  version: 4,
  entities: ids.map((id) => ({
    id,
    name: id,
    parent: null,
    transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
    actor: { type: 'empty', data: {} },
    components: {},
  })),
});

/** A fresh scene-boot module (it holds the page's one scene) with fake main + output. */
async function boot(open: { name: string; problem?: string }, files: Record<string, Scene>) {
  vi.resetModules();
  const mod = await import('./scene-boot');
  const store = await import('./scene-store');
  const autosave = await import('./scene-autosave');
  const consoleLog = await import('../console/console-log');
  const saves: { name: string; scene: Scene }[] = [];
  const api: SceneApi = {
    load: async (name) => ({ name, scene: files[name] ?? scene(), origin: 'file' }),
    save: async (name, s) => {
      saves.push({ name, scene: s });
    },
    list: async () => Object.keys(files),
    openName: async () => open,
    remember: async () => {},
    create: async () => {},
  };
  const sent: EngineCommand[] = [];
  const client = {
    send: (cmd: EngineCommand) => {
      sent.push(cmd);
      return true;
    },
    on: () => () => {},
  } as unknown as EngineClient;
  const rt = await mod.bootEditorScene({ api, client, onLink: (cb) => cb(true) });
  return { mod, store, autosave, consoleLog, rt: rt!, saves, sent, api };
}

describe('scene boot + open (PB03)', () => {
  it('boots on the remembered scene; a missing one falls back with a Console line', async () => {
    const a = await boot({ name: 'two' }, { main: scene('m'), two: scene('t') });
    expect(a.rt.store.name).toBe('two');
    const b = await boot(
      { name: 'main', problem: 'scene file scenes/gone.scene.json is missing: opened main' },
      { main: scene('m') },
    );
    expect(b.rt.store.name).toBe('main');
    const lines = b.consoleLog.getConsoleLog().lines.map((l) => l.message);
    expect(lines).toContain('scene file scenes/gone.scene.json is missing: opened main');
  });

  it('opening another scene resets the store (history cleared), sends a snapshot, autosaves the new file', async () => {
    const { mod, store, autosave, rt, saves, sent } = await boot(
      { name: 'main' },
      { main: scene('m'), two: scene('t') },
    );
    store.applyEditorScene(rt.store, [{ op: 'add', entities: scene('x').entities }]);
    expect(rt.store.doc.undo.length).toBe(1);
    const old = rt.autosave!;
    await autosave.flushSceneAutosave(old);
    expect(saves.map((s) => s.name)).toEqual(['main']);
    sent.length = 0;
    const loaded: SceneLoadResult = { name: 'two', scene: scene('t'), origin: 'file' };
    expect(mod.openLoadedEditorScene(loaded)).toBe(true);
    expect(rt.store.name).toBe('two');
    expect(rt.store.doc.undo).toEqual([]);
    expect(rt.store.doc.scene).toEqual(scene('t'));
    expect(rt.loaded).toBe(loaded);
    expect(sent).toEqual([expect.objectContaining({ type: 'sceneDoc.snapshot', name: 'two' })]);
    // the old autosave is gone; the new one saves into two
    expect(rt.autosave).not.toBe(old);
    store.applyEditorScene(rt.store, [{ op: 'add', entities: scene('y').entities }]);
    await autosave.flushSceneAutosave(rt.autosave!);
    expect(saves.map((s) => s.name)).toEqual(['main', 'two']);
    expect(old.pending).toBe(false);
  });

  it('an unreadable scene opens without an autosave (never saved over)', async () => {
    const { mod, rt } = await boot({ name: 'main' }, { main: scene('m') });
    mod.openLoadedEditorScene({
      name: 'bad',
      scene: scene(),
      origin: 'unreadable',
      problem: 'could not be read',
    });
    expect(rt.store.name).toBe('bad');
    expect(rt.autosave).toBeNull();
  });
});
