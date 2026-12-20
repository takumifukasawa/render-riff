// TBR3b (decision 0031): the gizmo as a record source. The stale-frame rule (a record press starts
// only from the frame stamped with the key tick, else it waits up to 2 frames, else refuses),
// start values from the shown pose, rotation continuity (V605 / D14), D4 refusal, the lock lift
// (scene-view-parts `recording`) and the Pilot refusal on a timeline-held camera (U9 a).
import { describe, expect, it, vi } from 'vitest';
import {
  TIMELINE_DIRECTOR_COMPONENT,
  defaultTimelineDirectorData,
  type Entity,
  type Scene,
  type SceneOp,
} from '@render-riff/scene';
import { createTimelineAsset, type PropertyTrack, type TimelineAsset } from '@render-riff/timeline';
import { appSceneRegistry } from '../scene/app-registry';
import { createEditorScene, editorSceneBusy, subscribeEditorScene } from '../scene/scene-store';
import { entityOfPreset } from '../scene/scene-tree';
import type { TimelineDirectorState } from '../host/protocol';
import {
  applyTimelineSnapshot,
  createTimelineDocs,
  timelineDoc,
  timelineDocFile,
} from '../timeline/docs';
import { createRecorder, type Recorder } from '../timeline/record-session';
import {
  createRecordState,
  recordOff,
  setRecord,
  type RecordEnv,
  type RecordState,
} from '../timeline/record-state';
import type { ViewCamera } from './gizmo-math';
import {
  beginGizmoMove,
  beginGizmoRotate,
  gizmoTargetOf,
  sceneWorlds,
  type GizmoMove,
} from './gizmo-scene';
import { selectionStampKey, STAMP_SEQ_KEY } from '../host/effective-values';
import {
  deferGizmoMove,
  GIZMO_STALE_REASON,
  recordOptsOf,
  STALE_FRAME,
  type GizmoRecordOpts,
  type MoveAttempt,
} from './gizmo-record';
import { PILOT_LIGHT_FOV, pilotTargetOf } from './pilot';
import { sceneViewPartsOf, type SceneViewEditorState } from './scene-view-parts';
import type { RingLayout } from './rotate-math';

const RES = 24000;
const TPF = 400; // 60 fps
const KEY_TICK = 10 * TPF;
const DIRECTOR = { entity: 'dir', component: 'c-dir' };
const down = (x: number, z: number) => ({
  o: [x, 10, z] as [number, number, number],
  d: [0, -1, 0] as [number, number, number],
});

function directorEntity(): Entity {
  const e = entityOfPreset('empty', 'dir', 'Director', null);
  e.components = [
    ...e.components,
    {
      id: 'c-dir',
      type: TIMELINE_DIRECTOR_COMPONENT,
      data: { ...defaultTimelineDirectorData(), timeline: 'main' },
    },
  ];
  return e;
}

function setup(
  over: {
    t?: [number, number, number];
    asset?: TimelineAsset;
    /** Paused Play at this (possibly off-frame) tick instead of Edit Preview at KEY_TICK. */
    pausedPlayAt?: number;
  } = {},
) {
  const cube = entityOfPreset('cube', 'cube', 'Cube', null);
  cube.transform = { ...cube.transform, t: over.t ?? [1, 2, 3], r: [0, 170, 0], s: [1, 1, 1] };
  const scene: Scene = { version: 7, entities: [directorEntity(), cube] };
  const store = createEditorScene('main', scene);
  const docs = createTimelineDocs({
    save: () => Promise.resolve({ rev: 1 }),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  const load = (asset: TimelineAsset, rev: number) =>
    applyTimelineSnapshot(docs, {
      seq: rev,
      timelines: [{ name: 'main', status: 'ok', timeline: asset, rev }],
    });
  load(over.asset ?? createTimelineAsset(RES * 10), 1);
  const view: TimelineDirectorState = {
    ...DIRECTOR,
    timeline: 'main',
    tick: over.pausedPlayAt ?? KEY_TICK,
    playing: false,
    wrap: 'loop',
    duration: RES * 10,
    tickResolution: RES,
  };
  const env: RecordEnv = {
    shown: () => ({ file: 'main', director: DIRECTOR }),
    directorView: () => ({ director: view, previewing: true, at: 0 }),
    linked: () => true,
    playing: () => over.pausedPlayAt !== undefined,
    now: () => 0,
    setPreview: () => {},
  };
  const state: RecordState = createRecordState();
  const logs: string[] = [];
  const frames: (() => void)[] = [];
  const rec: Recorder = createRecorder({
    state,
    env: () => env,
    docs: () => docs,
    registry: appSceneRegistry,
    log: (m) => logs.push(m),
    frame: (cb) => frames.push(cb),
    cancelFrame: () => {},
  });
  expect(setRecord(state, env, true)).toBeNull();
  const sceneOps: SceneOp[] = [];
  subscribeEditorScene(store, (c) => {
    if (c.kind === 'ops' && c.layer === 'scene') sceneOps.push(...c.ops);
  });
  const runFrames = () => {
    for (const f of frames.splice(0)) f();
  };
  const track = (id: string) =>
    timelineDoc(docs, 'main')!.tracks.find((t) => t.id === id) as PropertyTrack | undefined;
  return { store, docs, load, state, rec, logs, runFrames, sceneOps, track, cube };
}
type Setup = ReturnType<typeof setup>;

const targetOf = (s: Setup, shown: Entity = s.cube) => {
  const worlds = sceneWorlds(s.store.doc.scene, s.store.doc.runtime);
  return { worlds, t: gizmoTargetOf(s.store.doc.scene, worlds, shown.id, 'world')! };
};

/** What overlay hands the begin functions: the stamped frame's entity + the freshness test. */
const opts = (
  s: Setup,
  over: { fresh: boolean; shown?: Entity; stale?: () => void },
): GizmoRecordOpts => ({
  recorder: s.rec,
  fresh: () => over.fresh,
  ...(over.shown ? { shown: over.shown } : {}),
  ...(over.stale ? { stale: over.stale } : {}),
});

describe('gizmo record: the stale-frame rule (0031 stamp)', () => {
  it('a frame at the key tick starts the record drag; the gesture keys the playhead frame and never writes the scene', () => {
    const s = setup();
    const { worlds, t } = targetOf(s);
    const m = beginGizmoMove(s.store, t, 'x', down(1, 3), worlds, opts(s, { fresh: true }))!;
    expect(m).not.toBeNull();
    expect(editorSceneBusy(s.store)).toBe(true); // the session holds the scene
    m.update(down(1.5, 3), null);
    m.update(down(2, 3), null); // +1 world x
    s.runFrames();
    m.end();
    expect(editorSceneBusy(s.store)).toBe(false);
    expect(s.sceneOps).toEqual([]);
    const keys = s.track('Cube.t')!.clips[0]!.curves.find((c) => c.channel === 0)!.keys;
    expect(keys).toEqual([expect.objectContaining({ tick: KEY_TICK, value: 2 })]);
    // y / z did not change: no curve for them (U4)
    expect(s.track('Cube.t')!.clips[0]!.curves.map((c) => c.channel)).toEqual([0]);
  });

  it('a stale frame holds nothing: stale is told, the move is null, no lock, no open timeline tx', () => {
    const s = setup();
    const { worlds, t } = targetOf(s);
    const stale = vi.fn();
    const before = timelineDoc(s.docs, 'main');
    const m = beginGizmoMove(s.store, t, 'x', down(1, 3), worlds, opts(s, { fresh: false, stale }));
    expect(m).toBeNull();
    expect(stale).toHaveBeenCalledOnce();
    expect(editorSceneBusy(s.store)).toBe(false);
    expect(timelineDocFile(s.docs, 'main')!.history!.tx).toBeNull();
    expect(timelineDoc(s.docs, 'main')).toBe(before);
    expect(s.rec.active).toBeNull();
    expect(s.logs).toEqual([]); // waiting is not a refusal yet
  });

  it('the start value is the SHOWN pose (a timeline-held position), not the authored one', () => {
    const s = setup();
    const shown: Entity = { ...s.cube, transform: { ...s.cube.transform, t: [5, 6, 7] } };
    const { worlds, t } = targetOf(s, shown);
    // the layout is on the shown pose (5, 6, 7)
    const t2 = { ...t, position: [5, 6, 7] as [number, number, number] };
    const m = beginGizmoMove(
      s.store,
      t2,
      'x',
      { o: [5, 10, 7], d: [0, -1, 0] },
      worlds,
      opts(s, { fresh: true, shown }),
    )!;
    m.update({ o: [6, 10, 7], d: [0, -1, 0] }, null); // +1
    s.runFrames();
    m.end();
    const keys = s.track('Cube.t')!.clips[0]!.curves.find((c) => c.channel === 0)!.keys;
    expect(keys[0]!.value).toBeCloseTo(6, 6); // 5 + 1 (authored 1 would give 2)
    expect(s.sceneOps).toEqual([]);
  });

  it('Escape returns the start document and releases the scene', () => {
    const s = setup();
    const { worlds, t } = targetOf(s);
    const start = timelineDoc(s.docs, 'main');
    const m = beginGizmoMove(s.store, t, 'x', down(1, 3), worlds, opts(s, { fresh: true }))!;
    m.update(down(2, 3), null);
    s.runFrames();
    m.cancel();
    expect(timelineDoc(s.docs, 'main')).toBe(start);
    expect(editorSceneBusy(s.store)).toBe(false);
  });

  it('Record off: the same call is the scene drag of today (freshness is never asked)', () => {
    const s = setup();
    s.state.on = false;
    const { worlds, t } = targetOf(s);
    const fresh = vi.fn(() => false);
    const m = beginGizmoMove(s.store, t, 'x', down(1, 3), worlds, { recorder: s.rec, fresh })!;
    expect(m).not.toBeNull();
    m.update(down(2, 3), null);
    m.end();
    expect(fresh).not.toHaveBeenCalled();
    expect(s.store.doc.scene.entities.find((e) => e.id === 'cube')!.transform.t[0]).toBeCloseTo(
      2,
      9,
    );
  });
});

describe('deferGizmoMove: wait up to 2 frames, else refuse', () => {
  const fake = (): { move: GizmoMove; update: ReturnType<typeof vi.fn> } => {
    const update = vi.fn();
    return { move: { handle: 'x', update, end: vi.fn(), cancel: vi.fn() }, update };
  };

  it('starts on the stamped frame and applies the latest pointer meanwhile', () => {
    const f = fake();
    const answers: MoveAttempt[] = [STALE_FRAME, f.move];
    const giveUp = vi.fn();
    const d = deferGizmoMove('x', () => answers.shift()!, giveUp);
    d.move.update(down(1, 1), null);
    d.move.update(down(2, 2), null);
    d.frame();
    expect(f.update).not.toHaveBeenCalled();
    d.frame();
    expect(f.update).toHaveBeenCalledOnce();
    expect(f.update).toHaveBeenCalledWith(down(2, 2), null, undefined);
    d.move.end();
    expect(f.move.end).toHaveBeenCalled();
    expect(giveUp).not.toHaveBeenCalled();
  });

  it('gives up after 2 stale frames and stays inert', () => {
    const giveUp = vi.fn();
    const attempt = vi.fn((): MoveAttempt => STALE_FRAME);
    const d = deferGizmoMove('x', attempt, giveUp);
    d.frame();
    expect(giveUp).not.toHaveBeenCalled();
    d.frame();
    expect(giveUp).toHaveBeenCalledOnce();
    d.frame();
    d.move.update(down(1, 1), null);
    d.move.end();
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it('a refused attempt (null: reported by the session) ends the wait', () => {
    const giveUp = vi.fn();
    const attempt = vi.fn((): MoveAttempt => null);
    const d = deferGizmoMove('x', attempt, giveUp);
    d.frame();
    d.frame();
    expect(attempt).toHaveBeenCalledOnce();
    expect(giveUp).not.toHaveBeenCalled();
  });

  it('release before the stamped frame drops it: nothing starts later', () => {
    const f = fake();
    const attempt = vi.fn((): MoveAttempt => f.move);
    const d = deferGizmoMove('x', attempt, vi.fn());
    d.move.cancel();
    d.frame();
    expect(attempt).not.toHaveBeenCalled();
  });

  it('the refusal text says the picture did not reach the key frame (it gave up waiting)', () => {
    expect(GIZMO_STALE_REASON).toMatch(/did not reach the key frame/);
  });
});

describe('recordOptsOf: the frame on screen', () => {
  const scene: Scene = {
    version: 7,
    entities: [directorEntity(), entityOfPreset('cube', 'cube', 'Cube', null)],
  };
  const stampKey = `${DIRECTOR.entity}\0${DIRECTOR.component}`;

  const isKey = (t: number) => t === KEY_TICK;

  it('fresh when the drag says the stamp of the pinned director shows the key', () => {
    const o = recordOptsOf(scene, 'cube', DIRECTOR, { [stampKey]: KEY_TICK }, () => {});
    expect(o.shown?.id).toBe('cube');
    expect(o.fresh!(isKey)).toBe(true);
    const later = recordOptsOf(scene, 'cube', DIRECTOR, { [stampKey]: KEY_TICK + TPF }, () => {});
    expect(later.fresh!(isKey)).toBe(false);
  });

  it('RR4: a stamp older than the editor timeline version, or for another selection, is not fresh', () => {
    const stamp = {
      [stampKey]: KEY_TICK,
      [STAMP_SEQ_KEY]: 4,
      [selectionStampKey('cube')]: 1,
    };
    const of = (guard: { seq: number; selected: string }) =>
      recordOptsOf(scene, 'cube', DIRECTOR, stamp, () => {}, guard).fresh!(isKey);
    expect(of({ seq: 4, selected: 'cube' })).toBe(true);
    expect(of({ seq: 5, selected: 'cube' })).toBe(false); // a timeline commit not in the frame yet
    expect(of({ seq: 4, selected: 'other' })).toBe(false); // the selection changed
  });

  it('RR4: a press right after a timeline commit waits for a frame that has it (deferred, not the old pose)', () => {
    const stamp = (seq: number) => ({
      [stampKey]: KEY_TICK,
      [STAMP_SEQ_KEY]: seq,
      [selectionStampKey('cube')]: 1,
    });
    let frame = stamp(4);
    let staled = 0;
    const attempt = () => {
      const o = recordOptsOf(scene, 'cube', DIRECTOR, frame, () => staled++, {
        seq: 5,
        selected: 'cube',
      });
      return o.fresh!(isKey) ? 'started' : (o.stale!(), STALE_FRAME);
    };
    expect(attempt()).toBe(STALE_FRAME);
    expect(staled).toBe(1);
    frame = stamp(5);
    expect(attempt()).toBe('started');
  });

  it('no stamp, another director or no director: never fresh', () => {
    expect(recordOptsOf(scene, 'cube', DIRECTOR, null, () => {}).fresh!(isKey)).toBe(false);
    expect(recordOptsOf(scene, 'cube', DIRECTOR, { other: KEY_TICK }, () => {}).fresh!(isKey)).toBe(
      false,
    );
    expect(
      recordOptsOf(scene, 'cube', null, { [stampKey]: KEY_TICK }, () => {}).fresh!(isKey),
    ).toBe(false);
  });

  it('paused Play off a frame: the paused picture starts the drag; the key is the nearest frame (review spec M1)', () => {
    const paused = KEY_TICK + 150; // 10.375 frames: the key goes to frame 10
    const s = setup({ pausedPlayAt: paused });
    const { worlds, t } = targetOf(s);
    const o = recordOptsOf(s.store.doc.scene, 'cube', DIRECTOR, { [stampKey]: paused }, () => {
      throw new Error('stale');
    });
    const m = beginGizmoMove(s.store, t, 'x', down(1, 3), worlds, { ...o, recorder: s.rec })!;
    expect(m).not.toBeNull();
    m.update(down(2, 3), null);
    s.runFrames();
    m.end();
    const keys = s.track('Cube.t')!.clips[0]!.curves.find((c) => c.channel === 0)!.keys;
    expect(keys).toEqual([expect.objectContaining({ tick: KEY_TICK, value: 2 })]);
  });

  it('paused Play: a picture of another frame is still stale', () => {
    const s = setup({ pausedPlayAt: KEY_TICK + 150 });
    const { worlds, t } = targetOf(s);
    const stale = vi.fn();
    const o = recordOptsOf(
      s.store.doc.scene,
      'cube',
      DIRECTOR,
      { [stampKey]: KEY_TICK + TPF },
      stale,
    );
    expect(
      beginGizmoMove(s.store, t, 'x', down(1, 3), worlds, { ...o, recorder: s.rec }),
    ).toBeNull();
    expect(stale).toHaveBeenCalledOnce();
  });
});

describe('gizmo: lost pointer capture (review state M3, D6)', () => {
  it('a record move is cancelled: nothing keyed, the scene released', () => {
    const s = setup();
    const { worlds, t } = targetOf(s);
    const before = timelineDoc(s.docs, 'main');
    const m = beginGizmoMove(s.store, t, 'x', down(1, 3), worlds, opts(s, { fresh: true }))!;
    m.update(down(2, 3), null);
    s.runFrames();
    m.lost!();
    expect(timelineDoc(s.docs, 'main')).toBe(before);
    expect(editorSceneBusy(s.store)).toBe(false);
    expect(s.logs.at(-1)).toMatch(/not keyed: the pointer was lost/);
  });

  it('a scene move (Record off) keeps what was done (R412)', () => {
    const s = setup();
    recordOff(s.state, null);
    const { worlds, t } = targetOf(s);
    const m = beginGizmoMove(s.store, t, 'x', down(1, 3), worlds, opts(s, { fresh: true }))!;
    m.update(down(2, 3), null);
    m.lost!();
    expect(s.store.doc.scene.entities.find((e) => e.id === 'cube')!.transform.t[0]).toBe(2);
    expect(editorSceneBusy(s.store)).toBe(false);
  });

  it('a deferred move forwards lost to the started move', () => {
    const inner = {
      handle: 'x' as const,
      update: vi.fn(),
      end: vi.fn(),
      cancel: vi.fn(),
      lost: vi.fn(),
    };
    const d = deferGizmoMove('x', () => inner, vi.fn());
    d.frame();
    d.move.lost!();
    expect(inner.lost).toHaveBeenCalledOnce();
    expect(inner.end).not.toHaveBeenCalled();
  });
});

describe('gizmo record: rotation continuity (V605 / D14)', () => {
  const DEG = Math.PI / 180;
  const noCamera = {} as ViewCamera;
  const ring: RingLayout = {
    handle: 'ry',
    axis: [0, 1, 0],
    points: [],
    front: [],
    world: [],
  };
  const at = (a: number) => ({
    o: [Math.cos(a), 10, -Math.sin(a)] as [number, number, number],
    d: [0, -1, 0] as [number, number, number],
  });

  it('unwraps against the SHOWN euler: 170 -> 190 across 180, never -170', () => {
    const s = setup({ t: [0, 0, 0] });
    const { worlds, t } = targetOf(s);
    const p0 = { x: 0, y: 0 };
    const m = beginGizmoRotate(
      s.store,
      t,
      ring,
      noCamera,
      at(0),
      p0,
      worlds,
      opts(s, { fresh: true, shown: s.cube }),
    )!;
    for (let d = 2; d <= 20; d += 2) {
      m.update(at(d * DEG), null, p0);
      s.runFrames();
    }
    m.end();
    const y = s.track('Cube.r')!.clips[0]!.curves.find((c) => c.channel === 1)!.keys;
    expect(y).toHaveLength(1);
    expect(y[0]!.value).toBeCloseTo(190, 3);
    expect(s.sceneOps).toEqual([]);
  });

  it('a shown rotation held by the timeline is the unwrap origin (authored 170, shown 179)', () => {
    const s = setup({ t: [0, 0, 0] });
    const shown: Entity = { ...s.cube, transform: { ...s.cube.transform, r: [0, 179, 0] } };
    const { worlds, t } = targetOf(s, shown);
    const p0 = { x: 0, y: 0 };
    const m = beginGizmoRotate(
      s.store,
      t,
      ring,
      noCamera,
      at(0),
      p0,
      worlds,
      opts(s, { fresh: true, shown }),
    )!;
    for (let d = 2; d <= 10; d += 2) {
      m.update(at(d * DEG), null, p0);
      s.runFrames();
    }
    m.end();
    const y = s.track('Cube.r')!.clips[0]!.curves.find((c) => c.channel === 1)!.keys;
    expect(y[0]!.value).toBeCloseTo(189, 3);
  });
});

describe('gizmo record: D4 refusal inside the clip ease', () => {
  it('is refused with the reason in the Console and the record state; nothing is held', () => {
    // a track whose clip eases in over 2 s: the playhead (KEY_TICK) is inside the ease
    const seed = setup();
    const first = beginGizmoMove(
      seed.store,
      targetOf(seed).t,
      'x',
      down(1, 3),
      targetOf(seed).worlds,
      opts(seed, { fresh: true }),
    )!;
    first.update(down(2, 3), null);
    seed.runFrames();
    first.end();
    const asset = timelineDoc(seed.docs, 'main')!;
    const eased: TimelineAsset = {
      ...asset,
      tracks: asset.tracks.map((tr) =>
        tr.id === 'Cube.t'
          ? ({
              ...tr,
              clips: (tr as PropertyTrack).clips.map((c) => ({ ...c, easeIn: { ticks: RES * 2 } })),
            } as typeof tr)
          : tr,
      ),
    };
    const s = setup({ asset: eased });
    const { worlds, t } = targetOf(s);
    const stale = vi.fn();
    const m = beginGizmoMove(s.store, t, 'x', down(1, 3), worlds, opts(s, { fresh: true, stale }));
    expect(m).toBeNull();
    expect(stale).not.toHaveBeenCalled(); // refused, not "waiting"
    expect(s.logs.at(-1)).toMatch(/Move was not keyed: inside the clip's ease/);
    expect(s.state.refusal?.reason).toMatch(/inside the clip's ease/);
    expect(editorSceneBusy(s.store)).toBe(false);
    expect(timelineDocFile(s.docs, 'main')!.history!.tx).toBeNull();
  });
});

describe('the gizmo lock is lifted only for a recordable held field (scene-view-parts)', () => {
  const entityC = (): Entity => {
    const e = entityOfPreset('cube', 'cube', 'Cube', null);
    return e;
  };
  const view = (over: Partial<SceneViewEditorState> = {}): SceneViewEditorState => ({
    selected: ['cube'],
    tool: 'move',
    space: 'world',
    gizmos: true,
    hover: null,
    active: null,
    piloted: null,
    viewport: { width: 400, height: 300 },
    ...over,
  });
  const camera = {
    eye: [0, 0, 5],
    view: Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -5, 1]),
    proj: Float64Array.from([1, 0, 0, 0, 0, 1.3, 0, 0, 0, 0, -1.02, -1, 0, 0, -0.2, 0]),
  } as never;
  const held = [{ id: 'cube', fields: ['transform.t'] }];
  const parts = (state: SceneViewEditorState) =>
    sceneViewPartsOf({
      scene: { version: 7, entities: [entityC()] },
      runtime: { version: 7, entities: [] },
      registry: appSceneRegistry,
      state,
      playing: false,
      timelineDriven: held,
      camera,
    });

  it('Record off / not recordable: "Driven by timeline" locks the tool', () => {
    expect(parts(view()).gizmo?.locked).toBe('Driven by timeline: position');
  });

  it('recording: the move tool is free; a tool whose field is not held was never locked', () => {
    expect(parts(view({ recording: true })).gizmo?.locked).toBeNull();
    expect(parts(view({ tool: 'rotate' })).gizmo?.locked).toBeNull();
  });
});

describe('Pilot refuses a timeline-held camera (U9 a)', () => {
  const cam = () => entityOfPreset('camera', 'cam', 'Cam', null);
  const scene: Scene = { version: 7, entities: [cam()] };

  it('gives the lock reason; a camera / light the timeline does not hold pilots as before', () => {
    const held = [{ id: 'cam', fields: ['transform.r'] }];
    expect(pilotTargetOf(scene, appSceneRegistry, 'cam', held)).toEqual({
      ok: false,
      reason: 'Driven by timeline: rotation',
    });
    expect(
      pilotTargetOf(scene, appSceneRegistry, 'cam', [{ id: 'other', fields: ['transform.t'] }]).ok,
    ).toBe(true);
    expect(pilotTargetOf(scene, appSceneRegistry, 'cam').ok).toBe(true);
    expect(PILOT_LIGHT_FOV).toBeGreaterThan(0);
  });
});
