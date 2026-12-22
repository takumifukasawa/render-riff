// RR2 (decision 0031 B2-2 / D5, review M3): Align to View on a transform the timeline holds follows
// the record rules: it records keys while Record is active and the field can record, else it is
// refused with the lock note; it never writes the authored scene for a held field.
import { describe, expect, it } from 'vitest';
import {
  TIMELINE_DIRECTOR_COMPONENT,
  defaultTimelineDirectorData,
  type Entity,
  type Scene,
  type SceneOp,
} from '@render-riff/scene';
import { createTimelineAsset, type PropertyTrack } from '@render-riff/timeline';
import { appSceneRegistry } from '../scene/app-registry';
import { createEditorScene, subscribeEditorScene } from '../scene/scene-store';
import { entityOfPreset } from '../scene/scene-tree';
import type { TimelineDirectorState } from '../host/protocol';
import { applyTimelineSnapshot, createTimelineDocs, timelineDoc } from '../timeline/docs';
import { createRecorder, type Recorder } from '../timeline/record-session';
import {
  createRecordState,
  setRecord,
  type RecordEnv,
  type RecordState,
} from '../timeline/record-state';
import type { SceneFrameCamera } from '../host/scene-tab-stream';
import { invert, lookAtCameraToWorld } from '../stage3/camera/mat4';
import { alignHeldNote, alignToView } from './pilot';

const RES = 24000;
const TPF = 400;
const KEY_TICK = 10 * TPF;
const DIRECTOR = { entity: 'dir', component: 'c-dir' };
const HELD = [{ id: 'cube', fields: ['transform.t', 'transform.r'] }];

const camAt = (eye: [number, number, number], target: [number, number, number]) =>
  ({
    view: Array.from(invert(lookAtCameraToWorld(eye, target))),
    proj: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.1, 0],
    width: 800,
    height: 450,
  }) as SceneFrameCamera;

function setup(recordOn: boolean) {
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
  const scene: Scene = { version: 8, entities: [dir, cube] };
  const store = createEditorScene('main', scene);
  const docs = createTimelineDocs({
    save: () => Promise.resolve({ rev: 1 }),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'main', status: 'ok', timeline: createTimelineAsset(RES * 10), rev: 1 }],
  });
  const view: TimelineDirectorState = {
    ...DIRECTOR,
    timeline: 'main',
    tick: KEY_TICK,
    playing: false,
    wrap: 'loop',
    duration: RES * 10,
    tickResolution: RES,
  };
  const env: RecordEnv = {
    shown: () => ({ file: 'main', director: DIRECTOR }),
    directorView: () => ({ director: view, previewing: true, at: 0 }),
    linked: () => true,
    playing: () => false,
    now: () => 0,
    setPreview: () => {},
  };
  const state: RecordState = createRecordState();
  const frames: (() => void)[] = [];
  const rec: Recorder = createRecorder({
    state,
    env: () => env,
    docs: () => docs,
    registry: appSceneRegistry,
    log: () => {},
    frame: (cb) => frames.push(cb),
    cancelFrame: () => {},
  });
  if (recordOn) expect(setRecord(state, env, true)).toBeNull();
  const sceneOps: SceneOp[] = [];
  subscribeEditorScene(store, (c) => {
    if (c.kind === 'ops' && c.layer === 'scene') sceneOps.push(...c.ops);
  });
  const track = (id: string) =>
    timelineDoc(docs, 'main')!.tracks.find((t) => t.id === id) as PropertyTrack | undefined;
  return { store, rec, sceneOps, track, frames };
}

describe('Align to View on a timeline-held transform (RR2 M3)', () => {
  it('Record off: refused with the lock note, the scene is not written', () => {
    const s = setup(false);
    const o = { timelineHeld: HELD, recorder: s.rec };
    expect(alignHeldNote(s.store, 'cube', o)).toBe('Driven by timeline: position');
    expect(alignToView(s.store, appSceneRegistry, 'cube', camAt([1, 2, 3], [1, 2, 0]), o)).toBe(
      false,
    );
    expect(s.sceneOps).toEqual([]);
  });

  it('Record active: keys the held fields at the playhead and never writes the scene', () => {
    const s = setup(true);
    const o = { timelineHeld: HELD, recorder: s.rec };
    expect(alignHeldNote(s.store, 'cube', o)).toBeNull();
    expect(alignToView(s.store, appSceneRegistry, 'cube', camAt([1, 2, 3], [1, 2, 0]), o)).toBe(
      true,
    );
    expect(s.sceneOps).toEqual([]);
    const keys = s.track('Cube.t')!.clips[0]!.curves.find((c) => c.channel === 0)!.keys;
    expect(keys).toEqual([expect.objectContaining({ tick: KEY_TICK, value: 1 })]);
  });

  it('nothing held: the scene is written as before', () => {
    const s = setup(true);
    const o = { timelineHeld: [], recorder: s.rec };
    expect(alignHeldNote(s.store, 'cube', o)).toBeNull();
    expect(alignToView(s.store, appSceneRegistry, 'cube', camAt([1, 2, 3], [1, 2, 0]), o)).toBe(
      true,
    );
    expect(s.sceneOps.length).toBeGreaterThan(0);
    expect(s.track('Cube.t')).toBeUndefined();
  });
});
