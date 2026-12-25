// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { Scene } from '@render-riff/scene';
import type { SceneApi, SceneLoadResult } from '../../../shared/preload-api';
import type { EngineCommand } from '../host/protocol';
import type { EngineClient } from '../host/transport';
import type { SceneOpenDeps } from './scene-open';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';

const scene = (...ids: string[]): Scene => ({
  version: 8,
  entities: ids.map((id) =>
    testEntity({
      id,
      name: id,
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'empty',
      data: {},
      components: [],
    }),
  ),
});

/** A fresh scene-boot module (it holds the page's one scene) with fake main + output. */
async function boot(
  open: { name: string; problem?: string },
  files: Record<string, Scene>,
  stopPlay?: (opts?: { restartOutput?: boolean }) => void,
) {
  vi.resetModules();
  const mod = await import('./scene-boot');
  const store = await import('./scene-store');
  const autosave = await import('./scene-autosave');
  const consoleLog = await import('../console/console-log');
  const saves: { name: string; scene: Scene }[] = [];
  let flush: () => unknown = () => {};
  const api: SceneApi = {
    load: async (name) => ({ name, scene: files[name] ?? scene(), origin: 'file' }),
    save: async (name, s) => {
      saves.push({ name, scene: s });
      return {};
    },
    list: async () => Object.keys(files),
    openName: async () => open,
    remember: async () => {},
    create: async () => {},
    onFlush: (f) => {
      flush = f;
      return () => {};
    },
  };
  const sent: EngineCommand[] = [];
  const client = {
    send: (cmd: EngineCommand) => {
      sent.push(cmd);
      return true;
    },
    on: () => () => {},
  } as unknown as EngineClient;
  const rt = await mod.bootEditorScene({ api, client, onLink: (cb) => cb(true), stopPlay });
  return { mod, store, autosave, consoleLog, rt: rt!, saves, sent, api, flush };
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

  it('DA2: a quit during Play writes the values marked "Keep after Stop"; the other Play edits go', async () => {
    let onStop: (opts?: { restartOutput?: boolean }) => void = () => {};
    const stops: unknown[] = [];
    const { store, rt, saves, flush } = await boot(
      { name: 'main' },
      { main: scene('m', 'n') },
      (opts) => onStop(opts),
    );
    onStop = (opts) => {
      stops.push(opts);
      store.endPlayEditorScene(rt.store);
    };
    const x = (id: string, v: number) =>
      store.applyEditorScene(rt.store, {
        op: 'set',
        id,
        path: ['transform', 't', 0],
        value: v,
      });
    store.beginPlayEditorScene(rt.store);
    x('m', 5);
    x('n', 6);
    // nothing marked: Play is left alone and nothing is written
    expect(await flush()).toBe(true);
    expect([stops, saves]).toEqual([[], []]);
    store.setKeepEditorScene(rt.store, { id: 'm', path: ['transform', 't'] }, true);
    expect(await flush()).toBe(true);
    expect(stops).toEqual([{ restartOutput: false }]);
    expect(saves).toHaveLength(1);
    expect(saves[0]!.scene.entities.map((e) => e.transform.t[0])).toEqual([5, 0]);
  });

  it('DA2: a page that goes away without a quit (a reload) does not end Play', async () => {
    const stop = vi.fn();
    const { store, rt } = await boot({ name: 'main' }, { main: scene('m') }, stop);
    store.beginPlayEditorScene(rt.store);
    store.setKeepEditorScene(rt.store, { id: 'm', path: ['transform', 't'] }, true);
    window.dispatchEvent(new Event('pagehide'));
    expect(stop).not.toHaveBeenCalled();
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

  // PF02 C1 / C2 (review-pb-concurrency; ported from the reviewer's failing repro): the open flow
  // against the real autosave, with the main side held open at the right moment
  async function flowDeps(b: Awaited<ReturnType<typeof boot>>, over: Partial<SceneOpenDeps>) {
    const open = await import('./scene-open');
    const asked: string[] = [];
    const d: SceneOpenDeps = {
      current: () => b.rt.store.name,
      busy: () => null,
      playing: () => false,
      stop: () => {},
      flushScene: () => b.mod.flushEditorScene(),
      confirm: async (m) => {
        asked.push(m);
        return false;
      },
      list: async () => ['main', 'two'],
      load: async (name) => ({ name, scene: scene('t'), origin: 'file' }),
      apply: (l) => void b.mod.openLoadedEditorScene(l),
      remember: async () => {},
      create: async () => {},
      guard: open.createSceneFlowGuard(),
      ...over,
    };
    return { open, d, asked };
  }
  const savedIds = (saves: { name: string; scene: Scene }[], name: string) =>
    saves.filter((s) => s.name === name).flatMap((s) => s.scene.entities.map((e) => e.id));

  it('PF02 C1: an edit made while scene:load is in flight is saved into the old file', async () => {
    const b = await boot({ name: 'main' }, { main: scene('m'), two: scene('t') });
    let releaseLoad = () => {};
    const loadGate = new Promise<void>((r) => (releaseLoad = r));
    let loading = false;
    const { open, d } = await flowDeps(b, {
      load: async (name) => {
        loading = true;
        await loadGate;
        return { name, scene: scene('t'), origin: 'file' };
      },
    });
    const p = open.runSceneOpen(d, 'scenes/two.scene.json');
    await vi.waitFor(() => expect(loading).toBe(true)); // flush done, load in flight
    b.store.applyEditorScene(b.rt.store, [{ op: 'add', entities: scene('late').entities }]);
    releaseLoad();
    expect(await p).toEqual({ ok: true, name: 'two' });
    await vi.waitFor(() => expect(savedIds(b.saves, 'main')).toContain('late'));
    expect(b.rt.store.name).toBe('two');
  });

  it('PF02 C2: an edit made during the flush round trip is no failure (no question) and is saved', async () => {
    const b = await boot({ name: 'main' }, { main: scene('m'), two: scene('t') });
    const releases: (() => void)[] = [];
    b.api.save = (name, s) =>
      new Promise((r) => {
        b.saves.push({ name, scene: s });
        releases.push(() => r({}));
      });
    b.store.applyEditorScene(b.rt.store, [{ op: 'add', entities: scene('a').entities }]);
    const { open, d, asked } = await flowDeps(b, {});
    const p = open.runSceneOpen(d, 'scenes/two.scene.json');
    await vi.waitFor(() => expect(releases.length).toBe(1)); // the flush is in flight
    b.store.applyEditorScene(b.rt.store, [{ op: 'add', entities: scene('b').entities }]);
    releases[0]!();
    await vi.waitFor(() => expect(releases.length).toBe(2)); // the edit is flushed at the switch
    releases[1]!();
    expect(await p).toEqual({ ok: true, name: 'two' });
    expect(asked).toEqual([]);
    expect(savedIds(b.saves, 'main')).toContain('b');
  });

  it('PF02 C2: a write that really failed still asks', async () => {
    const b = await boot({ name: 'main' }, { main: scene('m'), two: scene('t') });
    b.api.save = async () => {
      throw new Error('disk full');
    };
    b.store.applyEditorScene(b.rt.store, [{ op: 'add', entities: scene('a').entities }]);
    const { open, d, asked } = await flowDeps(b, {});
    expect(await open.runSceneOpen(d, 'scenes/two.scene.json')).toEqual({
      ok: false,
      reason: 'cancelled: the open scene could not be saved',
    });
    expect(asked).toHaveLength(1);
    expect(b.rt.store.name).toBe('main');
  });

  it('PF02 C1: a drag opened while the load ran is cancelled, not saved half-way', async () => {
    const b = await boot({ name: 'main' }, { main: scene('m'), two: scene('t') });
    b.store.beginEditorScene(b.rt.store, 'Move');
    b.store.applyEditorScene(b.rt.store, [{ op: 'add', entities: scene('half').entities }]);
    b.mod.openLoadedEditorScene({ name: 'two', scene: scene('t'), origin: 'file' });
    await vi.waitFor(() => expect(b.rt.store.name).toBe('two'));
    await new Promise((r) => setTimeout(r, 0));
    expect(savedIds(b.saves, 'main')).not.toContain('half');
  });

  it('SV1 M4: a failed save is an error in the Console, with the time of the retry', async () => {
    const b = await boot({ name: 'main' }, { main: scene('m') });
    b.api.save = async () => {
      throw new Error("Error invoking remote method 'scene:save': Error: disk full");
    };
    b.store.applyEditorScene(b.rt.store, [{ op: 'add', entities: scene('a').entities }]);
    expect(await b.mod.flushEditorScene()).toBe(false);
    expect(b.consoleLog.getConsoleLog().lines.at(-1)).toMatchObject({
      level: 'error',
      message: 'Could not save scenes/main.scene.json: disk full; retrying in 1 s',
    });
    b.autosave.disposeSceneAutosave(b.rt.autosave!);
  });

  it('SV1 M3: main can ask for the edit that is still in the debounce', async () => {
    const b = await boot({ name: 'main' }, { main: scene('m') });
    b.store.applyEditorScene(b.rt.store, [{ op: 'add', entities: scene('a').entities }]);
    expect(b.saves).toEqual([]);
    await b.flush();
    expect(savedIds(b.saves, 'main')).toContain('a');
  });
});
