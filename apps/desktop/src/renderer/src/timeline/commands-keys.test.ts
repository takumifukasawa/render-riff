import { describe, expect, it } from 'vitest';
import {
  TIMELINE_DIRECTOR_COMPONENT,
  defaultTimelineDirectorData,
  type Entity,
  type Scene,
  type SceneOp,
} from '@render-riff/scene';
import { createTimelineAsset, type PropertyTrack } from '@render-riff/timeline';
import { listCommandInfos, runCommandFromApi } from '../api/commands-api';
import type { TimelineTransport } from '../api/timeline-transport';
import { createCommandRegistry, registerCommands } from '../commands/registry';
import { appSceneRegistry } from '../scene/app-registry';
import { createEditorScene, subscribeEditorScene } from '../scene/scene-store';
import { entityOfPreset } from '../scene/scene-tree';
import { timelineEditCommands } from './commands';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc, timelineDocFile } from './docs';
import { createRecorder } from './record-session';
import { createRecordState, type RecordEnv } from './record-state';

/** TBK2 (decision 0032 D13): `timeline.keyField` / `timeline.removeFieldKey` through commands.run. */

const RES = 24000;
const TPF = 400; // 60 fps
const DIRECTOR = { entity: 'dir', component: 'c-dir' };

function fixture(opts: { shown?: boolean } = {}) {
  const dir = entityOfPreset('empty', 'dir', 'Director', null);
  dir.components = [
    ...dir.components,
    {
      id: 'c-dir',
      type: TIMELINE_DIRECTOR_COMPONENT,
      data: { ...defaultTimelineDirectorData(), timeline: 'main' },
    },
  ];
  const cube: Entity = entityOfPreset('cube', 'cube', 'Cube', null);
  cube.transform = { ...cube.transform, t: [1, 2, 3] };
  const scene: Scene = { version: 8, entities: [dir, cube] };
  const store = createEditorScene('main', scene);
  const sceneOps: SceneOp[] = [];
  subscribeEditorScene(store, (c) => {
    if (c.kind === 'ops' && c.layer === 'scene') sceneOps.push(...c.ops);
  });
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'main', status: 'ok', timeline: createTimelineAsset(RES * 10), rev: 1 }],
  });
  const seeks: number[] = [];
  const env: RecordEnv = {
    shown: () => (opts.shown === false ? null : { file: 'main', director: DIRECTOR }),
    directorView: () => ({
      director: {
        ...DIRECTOR,
        timeline: 'main',
        tick: 12 * TPF + 100,
        playing: false,
        wrap: 'loop',
        duration: RES * 10,
        tickResolution: RES,
      },
      previewing: true,
      at: 0,
    }),
    linked: () => true,
    playing: () => false,
    now: () => 0,
    setPreview: () => {},
  };
  const logs: string[] = [];
  const rec = createRecorder({
    state: createRecordState({ set: () => 0, clear: () => {} }),
    env: () => env,
    docs: () => docs,
    registry: appSceneRegistry,
    log: (m) => logs.push(m),
    seek: (_d, tick) => seeks.push(tick),
  });
  let seq = 41;
  const reg = createCommandRegistry();
  registerCommands(
    reg,
    timelineEditCommands({
      docs: () => docs,
      transport: () => ({}) as TimelineTransport,
      panel: () => null,
      focused: () => false,
      keys: { recorder: () => rec, store: () => store, seq: () => ++seq },
    }),
  );
  const run = (id: string, args: unknown) => runCommandFromApi(reg, { id, args });
  const track = () =>
    timelineDoc(docs, 'main')!.tracks.find((t) => t.id === 'Cube.t') as PropertyTrack | undefined;
  return { reg, docs, run, track, seeks, logs, sceneOps };
}

const T = ['transform', 't'];

describe('timeline.keyField / timeline.removeFieldKey (0032 D13)', () => {
  it('are listed for the API only; removeFieldKey is destructive', () => {
    const f = fixture();
    const infos = listCommandInfos(f.reg, 'editor');
    const key = infos.find((i) => i.id === 'timeline.keyField')!;
    const remove = infos.find((i) => i.id === 'timeline.removeFieldKey')!;
    expect(key).toMatchObject({ enabled: true, effects: [] });
    expect(remove).toMatchObject({ enabled: true, effects: ['destructive'] });
    // the palette (no source) cannot run them
    expect(f.reg.commands.get('timeline.keyField')!.enabled!({ entity: 'cube', path: T })).toBe(
      false,
    );
  });

  it('keys at the director key frame without seeking: one undo step, the answer, no scene write', async () => {
    const f = fixture();
    const out = await f.run('timeline.keyField', { entity: 'cube', path: T });
    expect(out).toMatchObject({
      result: {
        seq: 42,
        file: 'main',
        director: DIRECTOR,
        tick: 12 * TPF,
        frame: 12,
        action: 'add',
      },
    });
    expect((out as { result: { keys: unknown[] } }).result.keys).toHaveLength(3);
    expect(f.seeks).toEqual([]);
    expect(f.sceneOps).toEqual([]);
    expect(f.track()!.clips[0]!.curves.map((c) => c.keys[0]!.value)).toEqual([1, 2, 3]);
    expect(timelineDocFile(f.docs, 'main')!.history!.undo).toHaveLength(1);
  });

  it('frame + value: the value as is, an existing key replaced; then removeFieldKey', async () => {
    const f = fixture();
    await f.run('timeline.keyField', { entity: 'cube', path: T, frame: 30 });
    await f.run('timeline.keyField', { entity: 'cube', path: T, frame: 30, value: [7, 8, 9] });
    expect(f.track()!.clips[0]!.curves.map((c) => c.keys.map((k) => [k.tick, k.value]))).toEqual([
      [[30 * TPF, 7]],
      [[30 * TPF, 8]],
      [[30 * TPF, 9]],
    ]);
    expect(
      await f.run('timeline.removeFieldKey', { entity: 'cube', path: T, frame: 30 }),
    ).toMatchObject({ result: { action: 'remove', frame: 30 } });
    expect(f.track()!.clips).toHaveLength(1); // U3 a: the clip and the track stay
    // UX4: the emptied channels stay as empty curves
    expect(f.track()!.clips[0]!.curves.map((c) => c.keys)).toEqual([[], [], []]);
    await expect(
      f.run('timeline.removeFieldKey', { entity: 'cube', path: T, frame: 30 }),
    ).rejects.toMatchObject({ apiError: { code: 'invalid', data: { reason: 'no-key' } } });
  });

  it('`director` is required when no panel shows a timeline; given, it names the file', async () => {
    const f = fixture({ shown: false });
    await expect(f.run('timeline.keyField', { entity: 'cube', path: T })).rejects.toMatchObject({
      apiError: { code: 'disabled', data: { reason: 'noTarget' } },
    });
    expect(
      await f.run('timeline.keyField', { entity: 'cube', path: T, director: DIRECTOR }),
    ).toMatchObject({ result: { file: 'main', frame: 12 } });
    await expect(
      f.run('timeline.keyField', {
        entity: 'cube',
        path: T,
        director: { ...DIRECTOR, timeline: 'other' },
      }),
    ).rejects.toMatchObject({ apiError: { code: 'invalid' } });
    await expect(
      f.run('timeline.keyField', {
        entity: 'cube',
        path: T,
        director: { entity: 'x', component: 'y' },
      }),
    ).rejects.toMatchObject({ apiError: { code: 'invalid' } });
  });

  it('bad args and fields that cannot key are `invalid`', async () => {
    const f = fixture();
    await expect(f.run('timeline.keyField', { entity: 'cube' })).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
    await expect(
      f.run('timeline.removeFieldKey', { entity: 'cube', path: T, value: 1 }),
    ).rejects.toMatchObject({ apiError: { code: 'invalid' } });
    await expect(
      f.run('timeline.keyField', { entity: 'cube', path: ['name'] }),
    ).rejects.toMatchObject({ apiError: { code: 'invalid' } });
    await expect(f.run('timeline.keyField', { entity: 'nope', path: T })).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
  });
});
