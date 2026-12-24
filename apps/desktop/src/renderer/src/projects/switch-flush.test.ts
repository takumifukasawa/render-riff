// @vitest-environment jsdom
// PF04 (decision 0016 "Review fixes PF04"): the project switch's scene flush against the real
// autosave (the PF02 C2 repro, for the project switch): an edit made while the flush's write is in
// flight is no failure (no "could not be saved" question) and is saved before main switches.
import { describe, expect, it, vi } from 'vitest';
import type { Scene } from '@render-riff/scene';
import type { SceneApi } from '../../../shared/preload-api';
import type { EngineClient } from '../host/transport';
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

/** A fresh page (scene-boot holds the page's one scene) with a fake main whose saves wait. */
async function boot(failing = false) {
  vi.resetModules();
  const sceneBoot = await import('./../scene/scene-boot');
  const store = await import('../scene/scene-store');
  const commands = await import('./project-commands');
  const flow = await import('./switch-flow');
  const saves: { name: string; scene: Scene }[] = [];
  const releases: (() => void)[] = [];
  const api: SceneApi = {
    load: async (name) => ({ name, scene: scene('m'), origin: 'file' }),
    save: (name, s) =>
      new Promise((resolve, reject) => {
        saves.push({ name, scene: s });
        releases.push(failing ? () => reject(new Error('disk full')) : () => resolve({}));
      }),
    list: async () => ['main'],
    openName: async () => ({ name: 'main' }),
    remember: async () => {},
    create: async () => {},
    onFlush: () => () => {},
  };
  const client = {
    send: (): boolean => true,
    on: () => () => {},
  } as unknown as EngineClient;
  const rt = (await sceneBoot.bootEditorScene({ api, client, onLink: (cb) => cb(true) }))!;
  const asked: string[] = [];
  const deps = {
    ...commands.pageSwitchDeps(() => []),
    playing: () => false,
    recording: () => false,
    ask: async (m: string) => {
      asked.push(m);
      return false;
    },
  };
  const edit = (id: string) =>
    store.applyEditorScene(rt.store, [{ op: 'add', entities: scene(id).entities }]);
  const savedIds = () => saves.flatMap((s) => s.scene.entities.map((e) => e.id));
  return { flow, deps, asked, edit, saves, releases, savedIds };
}

describe('project switch flush (PF04)', () => {
  it('an edit made during the flush round trip asks nothing and is saved before the switch', async () => {
    const b = await boot();
    b.edit('a');
    const p = b.flow.prepareProjectSwitch(b.deps);
    await vi.waitFor(() => expect(b.releases.length).toBe(1)); // the flush's write is in flight
    b.edit('b');
    b.releases[0]!();
    await vi.waitFor(() => expect(b.releases.length).toBe(2)); // flushed again before the switch
    b.releases[1]!();
    expect(await p).toBe(true);
    expect(b.asked).toEqual([]);
    expect(b.savedIds()).toContain('b');
  });

  it('a write that really failed still asks (no = stay)', async () => {
    const b = await boot(true);
    b.edit('a');
    const p = b.flow.prepareProjectSwitch(b.deps);
    await vi.waitFor(() => expect(b.releases.length).toBe(1));
    b.releases[0]!();
    expect(await p).toBe(false);
    expect(b.asked).toHaveLength(1);
    expect(b.asked[0]).toContain('could not be saved');
  });
});
