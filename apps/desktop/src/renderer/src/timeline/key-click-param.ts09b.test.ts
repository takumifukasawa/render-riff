import { describe, expect, it } from 'vitest';
import {
  TIMELINE_DIRECTOR_COMPONENT,
  defaultTimelineDirectorData,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { createTimelineAsset, type TimelineAsset, type TimelineTrack } from '@render-riff/timeline';
import { runCommandFromApi } from '../api/commands-api';
import type { TimelineTransport } from '../api/timeline-transport';
import { createCommandRegistry, registerCommands } from '../commands/registry';
import {
  createKeyMarkerSource,
  createKeyMarkerStore,
  keyMarkerView,
  markerFieldOfParam,
} from '../inspector/key-marker-rows';
import { appSceneRegistry } from '../scene/app-registry';
import { createEditorScene } from '../scene/scene-store';
import { entityOfPreset } from '../scene/scene-tree';
import { timelineEditCommands } from './commands';
import {
  applyTimelineSnapshot,
  createTimelineDocs,
  subscribeTimelineDocs,
  timelineDoc,
} from './docs';
import { markerField, type MarkerField } from './key-field';
import { createRecorder, keyFieldAtPlayhead } from './record-session';
import { createRecordState, subscribeRecord, type RecordEnv } from './record-state';

/**
 * TS09b: the editor-only checks of e2e/timeline-keys.spec.ts "a param row with a track keys and
 * removes; timeline.keyField gives the same file result" (TBK7 c), wired as the page wires them:
 * the marker source / store of the Inspector, the click (`keyFieldAtPlayhead`, as
 * `key-marker-wiring` calls it), `commands.run` and the autosave text (the file on disk).
 */

const RES = 24000;
const TPF = 400; // ticks per display frame (24000 ticks/s at 60 fps)
const ID = 'tbk7-cube';
const NAME = 'tbk7c';
const DIRECTOR = { entity: `${NAME}-director`, component: 'dir' };

const key = (frame: number, value: number) => ({
  tick: frame * TPF,
  value,
  interpolation: 'linear' as const,
});

/** The e2e `fileOf('param')`: a `fullpass.p0` track keyed at frames 0 / 60. */
function paramAsset(): TimelineAsset {
  const asset = createTimelineAsset(240 * TPF);
  asset.tracks = [
    {
      id: 'p0-track',
      kind: 'param',
      param: 'fullpass.p0',
      clips: [
        {
          id: 'pc1',
          start: 0,
          duration: asset.duration,
          curves: [{ keys: [key(0, 0.25), key(60, 0.75)] }],
        },
      ],
    } as TimelineTrack,
  ];
  return asset;
}

type Curve = { property: string; channel: number; keys: Array<{ tick: number; value: number }> };
const curvesOf = (a: TimelineAsset, property: string): Curve[] =>
  a.tracks
    .filter((t) => t.kind === 'property')
    .flatMap((t) =>
      (t as { clips: Array<{ curves: Curve[] }> }).clips.flatMap((c) =>
        c.curves.filter((cv) => cv.property === property),
      ),
    );
const shapeOf = (a: TimelineAsset, property: string) =>
  curvesOf(a, property)
    .map((c) => ({ channel: c.channel, ticks: c.keys.map((k) => k.tick) }))
    .sort((x, y) => x.channel - y.channel);

function fixture() {
  const dir = entityOfPreset('empty', DIRECTOR.entity, 'Director', null);
  dir.components = [
    ...dir.components,
    {
      id: DIRECTOR.component,
      type: TIMELINE_DIRECTOR_COMPONENT,
      data: { ...defaultTimelineDirectorData(), timeline: NAME, playOnAwake: false, wrap: 'hold' },
    },
  ];
  const cube: Entity = entityOfPreset('cube', ID, 'Cube', null);
  cube.transform = { ...cube.transform, t: [0.5, 0, 0] };
  const scene: Scene = { version: 8, entities: [dir, cube] };
  const store = createEditorScene('main', scene);

  // the file on disk: the last autosave text
  const timers: Array<() => void> = [];
  let disk = '';
  let rev = 1;
  const docs = createTimelineDocs({
    save: (_name, text) => {
      disk = text;
      return Promise.resolve({ rev: ++rev });
    },
    log: () => {},
    setTimer: (cb) => timers.push(cb),
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: NAME, status: 'ok', timeline: paramAsset(), rev: 1 }],
  });
  const onDisk = (): TimelineAsset => {
    for (const t of timers.splice(0)) t();
    return JSON.parse(disk) as TimelineAsset;
  };

  // the playhead (timeline.state) at `frame`, Edit Preview on, the panel showing the file
  let tick = 0;
  const env: RecordEnv = {
    shown: () => ({ file: NAME, director: DIRECTOR }),
    directorView: () => ({
      director: {
        ...DIRECTOR,
        timeline: NAME,
        tick,
        playing: false,
        wrap: 'hold',
        duration: 240 * TPF,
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
  const state = createRecordState({ set: () => 0, clear: () => {} });
  const rec = createRecorder({
    state,
    env: () => env,
    docs: () => docs,
    registry: appSceneRegistry,
    log: () => {},
    seek: () => {},
  });

  // the Inspector's markers (selection: `page.primary`)
  const page = { primary: null as string | null };
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const cb of [...listeners]) cb();
  };
  subscribeTimelineDocs(docs, notify);
  subscribeRecord(state, notify);
  const markers = createKeyMarkerStore(
    createKeyMarkerSource({
      record: state,
      env: () => env,
      docs: () => docs,
      scene: () => store.doc.scene,
      primary: () => page.primary,
      subscribe: (cb) => {
        listeners.add(cb);
        return () => void listeners.delete(cb);
      },
    }),
  );
  const seek = (frame: number) => {
    tick = frame * TPF;
    notify();
  };

  let seq = 1;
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
  const asset = () => timelineDoc(docs, NAME)!;
  return { store, rec, page, markers, seek, run, asset, onDisk };
}

describe('timeline keys (moved from e2e/timeline-keys.spec.ts, TBK7 c)', () => {
  it('a param row with a track keys and removes; timeline.keyField gives the same file result', async () => {
    const f = fixture();
    // nothing selected: the global param rows are listed only then (decision 0034)
    const param = markerFieldOfParam('fullpass.p0');
    const paramView = () => keyMarkerView(f.markers, param, '')!;
    /** A click on the param row, as the page wiring sends it (an authored entity carries it). */
    const clickParam = () =>
      keyFieldAtPlayhead(f.rec, {
        store: f.store,
        entity: ID,
        row: { kind: 'param', param: 'fullpass.p0' },
        action: paramView().action!,
        label: 'p0',
        shown: null,
      });

    // ---- the param row (a track exists): animated at frame 30 -> click keys -> click removes
    f.seek(30);
    expect(paramView().state).toBe('animated');
    const paramTicks = () =>
      (
        f.asset().tracks.find((t) => t.kind === 'param') as TimelineTrack & {
          clips: Array<{ curves: Array<{ keys: Array<{ tick: number }> }> }>;
        }
      ).clips[0]!.curves[0]!.keys.map((k) => k.tick);
    expect(paramTicks()).toEqual([0, 60 * TPF]);
    expect(clickParam()).toMatchObject({ ok: true, action: 'add' });
    expect(paramTicks()).toEqual([0, 30 * TPF, 60 * TPF]);
    expect(paramView().state).toBe('keyed');
    expect(clickParam()).toMatchObject({ ok: true, action: 'remove' });
    expect(paramTicks()).toEqual([0, 60 * TPF]);
    expect(f.asset().tracks.filter((t) => t.kind === 'param')).toHaveLength(1);

    // the transform marker below is the cube's own row: select it now
    f.page.primary = ID;
    const cube = f.store.doc.scene.entities.find((e) => e.id === ID)!;
    const pos = markerField({
      kind: 'path',
      entity: cube,
      registry: appSceneRegistry,
      path: ['transform', 't'],
    }) as MarkerField;
    const posView = () => keyMarkerView(f.markers, pos, ID)!;

    // ---- commands.run timeline.keyField: the same file result as the marker click (frame 30)
    const answer = await f.run('timeline.keyField', {
      entity: ID,
      path: ['transform', 't'],
      director: DIRECTOR,
      frame: 30,
    });
    expect(JSON.stringify(answer)).toContain('add');
    expect(shapeOf(f.asset(), 'transform.t')).toEqual(
      [0, 1, 2].map((channel) => ({ channel, ticks: [30 * TPF] })),
    );
    expect(curvesOf(f.asset(), 'transform.t')[0]!.keys[0]!.value).toBe(0.5);
    // the playhead is still at frame 30: the marker follows the API edit
    expect(posView().state).toBe('keyed');
    await f.run('timeline.removeFieldKey', {
      entity: ID,
      path: ['transform', 't'],
      director: DIRECTOR,
      frame: 30,
    });
    expect(curvesOf(f.asset(), 'transform.t').flatMap((cv) => cv.keys)).toHaveLength(0);
    expect(curvesOf(f.onDisk(), 'transform.t').flatMap((cv) => cv.keys)).toHaveLength(0);
  });
});
