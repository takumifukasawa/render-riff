import { describe, expect, it, vi, type Mock } from 'vitest';
import {
  TIMELINE_DIRECTOR_COMPONENT,
  defaultTimelineDirectorData,
  registerComponentType,
  type Entity,
  type Scene,
  type SceneOp,
} from '@render-riff/scene';
import { createTimelineAsset, type PropertyTrack, type TimelineAsset } from '@render-riff/timeline';
import { appSceneRegistry } from '../scene/app-registry';
import { selectionStampKey, STAMP_SEQ_KEY } from '../host/effective-values';
import { beginValueDrag, setActorEnabled, setEntityValue } from '../scene/scene-edits';
import {
  beginPlayEditorScene,
  createEditorScene,
  editorSceneBusy,
  endPlayEditorScene,
  subscribeEditorScene,
} from '../scene/scene-store';
import { entityOfPreset } from '../scene/scene-tree';
import type { ScriptValuesEvent, TimelineDirectorState } from '../host/protocol';
import {
  applyTimelineSnapshot,
  beginTimelineDocTx,
  canRedoTimelineDoc,
  canUndoTimelineDoc,
  commitTimelineDocTx,
  createTimelineDocs,
  editTimelineDoc,
  redoTimelineDoc,
  timelineDoc,
  timelineDocFile,
  undoTimelineDoc,
  type TimelineDocs,
} from './docs';
import { beginFieldDrag, fieldEditRecords, setFieldValue } from '../edit/field-edit';
import {
  createRecordNoticeStore,
  recordNoticeUndoProblem,
  undoRecordNotice,
  watchRecordKeys,
} from './record-notice';
import {
  beginRecordDrag,
  createRecorder,
  keyFieldAt,
  keyFieldAtPlayhead,
  holdingDirectorOf,
  recordFieldEdit,
  targetOf,
  echoedEntity,
  RECORD_ECHO_MS,
  subscribeRecorder,
  type Recorder,
} from './record-session';
import { fieldTrackIndexBuilds } from './key-field';
import { PREVIEW_ECHO_MS } from './preview-rule';
import {
  createRecordState,
  RECORD_REFUSAL_MS,
  recordOff,
  recordStatus,
  setRecord,
  syncRecord,
  type RecordEnv,
} from './record-state';

/** TBR3a (decision 0031 D6 / D7 / D8 / D19 / D24 / D25): the record session and the router. */

const RES = 24000;
const TPF = 400; // 60 fps

const DIRECTOR = { entity: 'dir', component: 'c-dir' };

function directorEntity(timeline: string): Entity {
  const e = entityOfPreset('empty', 'dir', 'Director', null);
  e.components = [
    ...e.components,
    {
      id: 'c-dir',
      type: TIMELINE_DIRECTOR_COMPONENT,
      data: { ...defaultTimelineDirectorData(), timeline },
    },
  ];
  return e;
}

function cube(): Entity {
  const e = entityOfPreset('cube', 'cube', 'Cube', null);
  e.transform = { ...e.transform, t: [1, 2, 3], r: [0, 0, 0] };
  return e;
}

function timeline(): TimelineAsset {
  return createTimelineAsset(RES * 10); // 10 s
}

type Env = RecordEnv & {
  clock: number;
  view: TimelineDirectorState | null;
  isLinked: boolean;
  isPlaying: boolean;
  shownFile: string | null;
  preview: Mock<(on: boolean) => void>;
};

function setup(
  opts: { tick?: number; primary?: string; syncSeq?: number; scriptFields?: string[] } = {},
) {
  const scene: Scene = { version: 8, entities: [directorEntity('main'), cube()] };
  const store = createEditorScene('main', scene);
  const docs = createTimelineDocs({
    save: () => Promise.resolve({ rev: 1 }),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [
      { name: 'main', status: 'ok', timeline: timeline(), rev: 1 },
      { name: 'other', status: 'ok', timeline: timeline(), rev: 1 },
    ],
  });
  const env: Env = {
    view: {
      ...DIRECTOR,
      timeline: 'main',
      tick: opts.tick ?? 10 * TPF,
      playing: false,
      wrap: 'loop',
      duration: RES * 10,
      tickResolution: RES,
    },
    isLinked: true,
    isPlaying: false,
    shownFile: 'main',
    preview: vi.fn(),
    shown() {
      return this.shownFile ? { file: this.shownFile, director: DIRECTOR } : null;
    },
    directorView() {
      return this.view ? { director: this.view, previewing: true, at: 0 } : null;
    },
    linked() {
      return this.isLinked;
    },
    playing() {
      return this.isPlaying;
    },
    clock: 0,
    now() {
      return this.clock;
    },
    setPreview(on) {
      this.preview(on);
    },
  };
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const setTimer = (fn: () => void, ms: number) => timers.push({ fn, ms, live: true }) - 1;
  const clearTimer = (h: unknown) => void (timers[h as number]!.live = false);
  const runTimers = () => {
    for (const t of timers.splice(0)) if (t.live) t.fn();
  };
  const state = createRecordState({ set: setTimer, clear: clearTimer });
  const logs: string[] = [];
  const seeks: number[] = [];
  const frames: (() => void)[] = [];
  const rec = createRecorder({
    state,
    env: () => env,
    docs: () => docs,
    registry: appSceneRegistry,
    log: (m) => logs.push(m),
    seek: (_d, tick) => seeks.push(tick),
    frame: (cb) => frames.push(cb),
    cancelFrame: () => {},
    setTimer,
    clearTimer,
    ...(opts.primary !== undefined ? { primary: () => opts.primary ?? null } : {}),
    ...(opts.syncSeq !== undefined ? { syncSeq: () => opts.syncSeq! } : {}),
    ...(opts.scriptFields !== undefined ? { scriptFields: () => opts.scriptFields! } : {}),
  });
  // the scene-op spy: every scene-layer op the store emits
  const sceneOps: SceneOp[] = [];
  subscribeEditorScene(store, (c) => {
    if (c.kind === 'ops' && c.layer === 'scene') sceneOps.push(...c.ops);
  });
  const runFrames = () => {
    for (const f of frames.splice(0)) f();
  };
  return {
    store,
    docs,
    env,
    state,
    rec,
    logs,
    seeks,
    frames,
    runFrames,
    sceneOps,
    timers,
    runTimers,
  };
}

type Setup = ReturnType<typeof setup>;

const on = (s: Setup) => {
  expect(setRecord(s.state, s.env, true)).toBeNull();
};

const posTrack = (docs: TimelineDocs) =>
  timelineDoc(docs, 'main')!.tracks.find((t) => t.id === 'Cube.t') as PropertyTrack | undefined;

const opts = (rec: Recorder, shown?: Entity) => ({
  recorder: rec,
  step: 0.01,
  ...(shown ? { shown } : {}),
});

describe('record state (D7 / D8)', () => {
  it('is off at first; on pins the shown timeline and turns Edit Preview on (D8)', () => {
    const s = setup();
    expect(s.state.on).toBe(false);
    on(s);
    expect(s.state.file).toBe('main');
    expect(s.state.director).toEqual(DIRECTOR);
    expect(s.env.preview).toHaveBeenCalledWith(true);
  });

  it('cannot turn on without a shown timeline or a director', () => {
    const s = setup();
    s.env.shownFile = null;
    expect(setRecord(s.state, s.env, true)).toMatch(/no timeline/);
    s.env.shown = () => ({ file: 'loose', director: null });
    expect(setRecord(s.state, s.env, true)).toMatch(/no director/);
    expect(s.state.on).toBe(false);
  });

  it('turns off on panel close, Preview off (Edit), another file, a bad file', () => {
    for (const [facts, change] of [
      [{ panelClosed: true }, () => {}],
      [{ previewing: false }, () => {}],
      [{}, (s: Setup) => (s.env.shownFile = 'other')],
      [{ fileBad: true }, () => {}],
    ] as const) {
      const s = setup();
      on(s);
      change(s);
      s.env.clock = PREVIEW_ECHO_MS; // past Record's own Preview-on (L3)
      expect(syncRecord(s.state, s.env, facts)).not.toBeNull();
      expect(s.state.on).toBe(false);
    }
  });

  it('a stale Preview-off push sent before Record turned Preview on is ignored (review state L3)', () => {
    const s = setup();
    on(s);
    expect(syncRecord(s.state, s.env, { previewing: false })).toBeNull();
    expect(s.state.on).toBe(true);
    // the echo arrives: later Preview-off pushes count again
    expect(syncRecord(s.state, s.env, { previewing: true })).toBeNull();
    expect(syncRecord(s.state, s.env, { previewing: false })).toMatch(/Preview was turned off/);
    // and without an echo the window ends after PREVIEW_ECHO_MS
    const t = setup();
    on(t);
    t.env.clock = PREVIEW_ECHO_MS - 1;
    expect(syncRecord(t.state, t.env, { previewing: false })).toBeNull();
    t.env.clock = PREVIEW_ECHO_MS;
    expect(syncRecord(t.state, t.env, { previewing: false })).not.toBeNull();
  });

  it('Preview off in Play does not turn it off (paused Play records, U2 a)', () => {
    const s = setup();
    on(s);
    s.env.isPlaying = true;
    expect(syncRecord(s.state, s.env, { previewing: false })).toBeNull();
    expect(s.state.on).toBe(true);
  });

  it('is suspended while the clock runs, without a link or a director state (U2 a)', () => {
    const s = setup();
    on(s);
    expect(recordStatus(s.state, s.env).suspended).toBeNull();
    s.env.view!.playing = true;
    expect(recordStatus(s.state, s.env).suspended).toMatch(/playing/);
    s.env.view!.playing = false;
    s.env.isLinked = false;
    expect(recordStatus(s.state, s.env).suspended).toMatch(/link/);
    s.env.isLinked = true;
    s.env.view = null;
    expect(recordStatus(s.state, s.env).suspended).toMatch(/director/);
  });
});

describe('typed record (B2-1 inspector, B2-3, D5)', () => {
  it('keys an untracked field at the playhead: new track + clip, no scene write, one timeline step', () => {
    const s = setup();
    on(s);
    const before = s.store.doc.scene;
    expect(
      setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec)),
    ).toBe(true);
    expect(s.store.doc.scene).toBe(before);
    expect(s.sceneOps).toEqual([]);
    const t = posTrack(s.docs)!;
    expect(t.binding).toBe('Cube');
    expect(t.clips).toHaveLength(1);
    expect(t.clips[0]!.curves).toEqual([
      expect.objectContaining({
        property: 'transform.t',
        channel: 0,
        keys: [expect.objectContaining({ tick: 10 * TPF, value: 5 })],
      }),
    ]);
    expect(undoTimelineDoc(s.docs, 'main')).not.toBeNull();
    expect(posTrack(s.docs)).toBeUndefined();
    expect(canUndoTimelineDoc(s.docs, 'main')).toBe(false);
  });

  it('M1c: a colour prop of a script component keys only the changed channel and echoes', () => {
    registerComponentType(appSceneRegistry, {
      id: 'm1cTint',
      label: 'Tint',
      owner: 'project',
      addable: true,
      defaultData: () => ({ tint: [1, 1, 1] }),
      props: [{ key: 'tint', kind: 'color', label: 'Tint', default: [1, 1, 1] }],
    });
    const s = setup();
    const c = s.store.doc.scene.entities.find((e) => e.id === 'cube')!;
    c.components = [
      ...c.components,
      { id: 'ti', type: 'm1cTint', data: { tint: [0.1, 0.2, 0.3] } },
    ];
    on(s);
    const path = ['components', 'ti', 'data', 'tint'];
    expect(setFieldValue(s.store, 'cube', path, [0.1, 0.9, 0.3], 'Set Tint', opts(s.rec))).toBe(
      true,
    );
    const t = timelineDoc(s.docs, 'main')!.tracks[0] as PropertyTrack;
    expect(t.clips[0]!.curves.map((x) => [x.channel, x.keys[0]!.value])).toEqual([[1, 0.9]]);
    const shown = echoedEntity(c, s.rec.echoes, null, 0);
    expect(shown.components.find((x) => x.id === 'ti')!.data).toEqual({ tint: [0.1, 0.9, 0.3] });
  });

  it('a whole-tuple write (Rotation) keys only the changed channel against the shown start (U4)', () => {
    const s = setup();
    on(s);
    const shown = s.store.doc.scene.entities.find((e) => e.id === 'cube')!;
    setFieldValue(
      s.store,
      'cube',
      ['transform', 'r'],
      [0, 45, 0],
      'Set Rotation y',
      opts(s.rec, shown),
    );
    const t = timelineDoc(s.docs, 'main')!.tracks.find((x) => x.id === 'Cube.r') as PropertyTrack;
    expect(t.clips[0]!.curves.map((c) => (c as { channel?: number }).channel)).toEqual([1]);
  });

  it('records in paused Play without seeking; suspended while playing the scene is written (U2 a)', () => {
    const s = setup({ tick: 10 * TPF + 150 }); // off-frame playhead
    on(s);
    s.env.isPlaying = true; // Play, the director's clock paused
    setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec));
    expect(posTrack(s.docs)!.clips[0]!.curves[0]!.keys[0]!.tick).toBe(10 * TPF);
    expect(s.seeks).toEqual([]);
    // the clock runs: suspended, the edit goes to the scene (a Play edit)
    s.env.view!.playing = true;
    expect(fieldEditRecords(s.store, 'cube', ['transform', 't', 0], opts(s.rec))).toBe(false);
    setFieldValue(s.store, 'cube', ['transform', 't', 1], 7, 'Set Position y', opts(s.rec));
    expect(s.store.doc.scene.entities.find((e) => e.id === 'cube')!.transform.t[1]).toBe(7);
  });

  it('Edit Preview seeks an off-frame playhead to the key frame first (D1)', () => {
    const s = setup({ tick: 10 * TPF + 150 });
    on(s);
    setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec));
    expect(s.seeks).toEqual([10 * TPF]);
  });

  it('source api never records (D24); a field that cannot record writes the scene', () => {
    const s = setup();
    on(s);
    setFieldValue(s.store, 'cube', ['transform', 't', 0], 9, 'API', {
      ...opts(s.rec),
      source: 'api',
    });
    expect(s.store.doc.scene.entities.find((e) => e.id === 'cube')!.transform.t[0]).toBe(9);
    expect(posTrack(s.docs)).toBeUndefined();
    setFieldValue(s.store, 'cube', ['name'], 'Box', 'Rename', opts(s.rec));
    expect(s.store.doc.scene.entities.find((e) => e.id === 'cube')!.name).toBe('Box');
  });

  it('non-field callers still write the scene while recording (D25)', () => {
    const s = setup();
    on(s);
    const cubeOf = () => s.store.doc.scene.entities.find((e) => e.id === 'cube')!;
    expect(setEntityValue(s.store, 'cube', ['transform', 't', 2], 4)).toBe(true);
    expect(cubeOf().transform.t[2]).toBe(4);
    expect(setActorEnabled(s.store, 'cube', false)).toBe(true);
    expect(s.sceneOps.length).toBeGreaterThan(0);
    expect(posTrack(s.docs)).toBeUndefined();
  });

  it('without Record the scene is written (today)', () => {
    const s = setup();
    setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec));
    expect(s.store.doc.scene.entities.find((e) => e.id === 'cube')!.transform.t[0]).toBe(5);
    expect(posTrack(s.docs)).toBeUndefined();
  });
});

describe('record drag (D6)', () => {
  it('1000 moves are ONE undo step with the final diff; the scene is locked and never written', () => {
    const s = setup();
    on(s);
    const start = timelineDoc(s.docs, 'main');
    const drag = beginFieldDrag(
      s.store,
      'cube',
      ['transform', 't', 0],
      'Drag Position x',
      opts(s.rec),
    )!;
    expect(drag).not.toBeNull();
    expect(editorSceneBusy(s.store)).toBe(true);
    // R412: other scene edits are refused while the record drag holds the scene
    expect(setEntityValue(s.store, 'cube', ['transform', 't', 2], 4)).toBe(false);
    for (let i = 1; i <= 1000; i++) {
      drag.update(1 + i / 100);
      if (i % 3 === 0) s.runFrames(); // at most one move per animation frame
    }
    drag.end();
    expect(editorSceneBusy(s.store)).toBe(false);
    expect(s.sceneOps).toEqual([]);
    const keys = posTrack(s.docs)!.clips[0]!.curves[0]!.keys;
    expect(keys).toEqual([expect.objectContaining({ tick: 10 * TPF, value: 11 })]);
    expect(undoTimelineDoc(s.docs, 'main')).not.toBeNull();
    expect(timelineDoc(s.docs, 'main')).toEqual(start);
    expect(canUndoTimelineDoc(s.docs, 'main')).toBe(false);
  });

  it('Escape returns the start document (===) and releases the scene', () => {
    const s = setup();
    on(s);
    const start = timelineDoc(s.docs, 'main');
    const drag = beginFieldDrag(s.store, 'cube', ['transform', 't', 0], 'Drag', opts(s.rec))!;
    drag.update(4);
    s.runFrames();
    expect(timelineDoc(s.docs, 'main')).not.toBe(start);
    drag.cancel();
    expect(timelineDoc(s.docs, 'main')).toBe(start);
    expect(editorSceneBusy(s.store)).toBe(false);
    expect(s.rec.active).toBeNull();
  });

  const cancels: [string, (s: Setup) => void][] = [
    ['Play', (s) => beginPlayEditorScene(s.store)],
    ['panel close', (s) => void syncRecord(s.state, s.env, { panelClosed: true })],
    [
      'another file shown',
      (s) => {
        s.env.shownFile = 'other';
        syncRecord(s.state, s.env);
      },
    ],
    ['Record off', (s) => recordOff(s.state, null)],
  ];
  for (const [name, act] of cancels)
    it(`is cancelled by ${name}: start document back, nothing committed`, () => {
      const s = setup();
      on(s);
      const start = timelineDoc(s.docs, 'main');
      const drag = beginFieldDrag(s.store, 'cube', ['transform', 't', 0], 'Drag', opts(s.rec))!;
      drag.update(4);
      s.runFrames();
      act(s);
      expect(s.rec.active).toBeNull();
      expect(timelineDoc(s.docs, 'main')).toBe(start);
      expect(timelineDocFile(s.docs, 'main')!.history!.tx).toBeNull();
      expect(drag.update(5)).toBe(false);
      drag.end();
      expect(timelineDoc(s.docs, 'main')).toBe(start);
    });

  it('is cancelled by Stop (paused Play record drag)', () => {
    const s = setup();
    on(s);
    beginPlayEditorScene(s.store);
    s.env.isPlaying = true;
    const start = timelineDoc(s.docs, 'main');
    const drag = beginFieldDrag(s.store, 'cube', ['transform', 't', 0], 'Drag', opts(s.rec))!;
    drag.update(4);
    s.runFrames();
    endPlayEditorScene(s.store);
    expect(s.rec.active).toBeNull();
    expect(timelineDoc(s.docs, 'main')).toBe(start);
  });

  it('is cancelled when the clock starts (suspended) at the next move', () => {
    const s = setup();
    on(s);
    const start = timelineDoc(s.docs, 'main');
    const drag = beginFieldDrag(s.store, 'cube', ['transform', 't', 0], 'Drag', opts(s.rec))!;
    drag.update(4);
    s.runFrames();
    s.env.view!.playing = true;
    expect(drag.update(5)).toBe(false);
    expect(timelineDoc(s.docs, 'main')).toBe(start);
    expect(editorSceneBusy(s.store)).toBe(false);
  });
});

describe('refusals (D19)', () => {
  it('a lane transaction open on the file refuses; it stays open', () => {
    const s = setup();
    on(s);
    expect(beginTimelineDocTx(s.docs, 'main', 'replace', 'Lane drag')).toBe(true);
    expect(
      setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec)),
    ).toBe(false);
    expect(timelineDocFile(s.docs, 'main')!.history!.tx).not.toBeNull();
    expect(s.logs.at(-1)).toMatch(/Set Position x was not keyed: a drag is open on timeline main/);
    expect(s.state.refusal).toMatchObject({ entity: 'cube', label: 'Set Position x' });
    expect(s.store.doc.scene.entities.find((e) => e.id === 'cube')!.transform.t[0]).toBe(1);
  });

  it('an open scene drag refuses; it stays open', () => {
    const s = setup();
    on(s);
    const scene = beginValueDrag(s.store, 'cube', ['name'], 'Drag')!;
    expect(beginFieldDrag(s.store, 'cube', ['transform', 't', 0], 'Drag', opts(s.rec))).toBeNull();
    expect(editorSceneBusy(s.store)).toBe(true);
    scene.end();
    expect(editorSceneBusy(s.store)).toBe(false);
  });

  it('a field held by a later director is refused with its text (D23 through the session)', () => {
    const s = setup();
    on(s);
    // a second director on another file with a track on the cube's position
    const other = directorEntity('other');
    other.id = 'dir2';
    other.name = 'Director 2';
    other.components = other.components.map((c) =>
      c.type === TIMELINE_DIRECTOR_COMPONENT ? { ...c, id: 'c-dir2' } : c,
    );
    s.store.doc.scene = { ...s.store.doc.scene, entities: [...s.store.doc.scene.entities, other] };
    const doc = timelineDoc(s.docs, 'other')!;
    doc.tracks = [
      {
        id: 'Cube.t',
        kind: 'property',
        binding: 'Cube',
        clips: [
          {
            id: 'k',
            start: 0,
            duration: 1000,
            curves: [
              {
                property: 'transform.t',
                channel: 0,
                keys: [{ tick: 0, value: 0, interpolation: 'linear' }],
              },
            ],
          },
        ],
      },
    ];
    expect(
      setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec)),
    ).toBe(false);
    expect(s.state.refusal?.reason).toMatch(/later director/);
  });
});

describe('local echo (D16)', () => {
  it('shows the written value until a values event at the key tick shows it, or it times out', () => {
    const s = setup();
    on(s);
    const authored = s.store.doc.scene.entities.find((e) => e.id === 'cube')!;
    setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec));
    expect(echoedEntity(authored, s.rec.echoes, null, 0).transform.t).toEqual([5, 2, 3]);
    const stamp = { [`${DIRECTOR.entity}\u0000${DIRECTOR.component}`]: 10 * TPF };
    const stale: ScriptValuesEvent = {
      patch: {},
      effective: { held: {}, stamp },
    } as unknown as ScriptValuesEvent;
    // the frame at the tick came but does not show the value yet: still echoed
    expect(echoedEntity(authored, s.rec.echoes, stale, 0).transform.t[0]).toBe(5);
    const shown: ScriptValuesEvent = {
      patch: {},
      effective: { held: { cube: { transform: { t: [5, 2, 3] } } }, stamp },
    } as unknown as ScriptValuesEvent;
    expect(echoedEntity(authored, s.rec.echoes, shown, 0)).toBe(authored);
    expect(echoedEntity(authored, s.rec.echoes, null, RECORD_ECHO_MS)).toBe(authored);
  });

  it('Record off drops the echoes', () => {
    const s = setup();
    on(s);
    setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec));
    expect(s.rec.echoes).toHaveLength(1);
    recordOff(s.state, null);
    expect(s.rec.echoes).toHaveLength(0);
  });
});

// ---- B2a review fixes (task RR1) ----------------------------------------------------------------

const stampOf = (tick: number) => ({ [`${DIRECTOR.entity}\u0000${DIRECTOR.component}`]: tick });
const valuesAt = (tick: number, held: Record<string, unknown>): ScriptValuesEvent =>
  ({ patch: {}, effective: { held, stamp: stampOf(tick) } }) as unknown as ScriptValuesEvent;
const cubeOf = (s: Setup) => s.store.doc.scene.entities.find((e) => e.id === 'cube')!;

describe('paused Play off a frame (review spec M1 / state M4)', () => {
  it('the key goes to the nearest frame; a picture at any tick of that frame shows it', () => {
    const s = setup({ tick: 10 * TPF + 250 }); // 10.625 frames: the nearest is 11
    on(s);
    s.env.isPlaying = true;
    const drag = beginRecordDrag(s.rec, {
      store: s.store,
      entity: 'cube',
      path: ['transform', 't', 0],
      label: 'Move',
    })!;
    expect(drag).not.toBeNull();
    expect(drag.target.tick).toBe(11 * TPF);
    expect(s.seeks).toEqual([]); // D1: no seek in Play
    expect(drag.shows(10 * TPF + 250)).toBe(true); // the paused picture
    expect(drag.shows(11 * TPF)).toBe(true);
    expect(drag.shows(10 * TPF + 150)).toBe(false); // another frame
    drag.cancel();
  });

  it('Edit Preview still needs the key tick itself (it seeks there first)', () => {
    const s = setup({ tick: 10 * TPF + 150 });
    on(s);
    const drag = beginRecordDrag(s.rec, {
      store: s.store,
      entity: 'cube',
      path: ['transform', 't', 0],
      label: 'Move',
    })!;
    expect(s.seeks).toEqual([10 * TPF]);
    expect(drag.shows(10 * TPF + 150)).toBe(false);
    expect(drag.shows(10 * TPF)).toBe(true);
    drag.cancel();
  });

  it('the echo clears when the paused picture answers with a value other than the one before', () => {
    const s = setup({ tick: 10 * TPF + 150 });
    on(s);
    s.env.isPlaying = true;
    const authored = cubeOf(s);
    setFieldValue(
      s.store,
      'cube',
      ['transform', 't', 0],
      5,
      'Set Position x',
      opts(s.rec, authored),
    );
    // a frame from before the key: still the value shown before (1): echoed
    const pre = valuesAt(10 * TPF + 150, { cube: { transform: { t: [1, 2, 3] } } });
    expect(echoedEntity(authored, s.rec.echoes, pre, 0).transform.t[0]).toBe(5);
    // the key evaluated between frames (the curve near, not at, the key): the echo goes
    const post = valuesAt(10 * TPF + 150, { cube: { transform: { t: [4.9, 2, 3] } } });
    expect(echoedEntity(authored, s.rec.echoes, post, 0)).toBe(authored);
  });
});

describe('a drag that keys nothing (review state M2)', () => {
  it('released at its start value: no step, no echo, no notice', () => {
    const s = setup();
    on(s);
    const notices = createRecordNoticeStore();
    watchRecordKeys(notices, s.rec, {
      state: s.state,
      docs: () => s.docs,
      entityName: () => 'Cube',
      log: () => {},
      setTimer: () => 0,
      clearTimer: () => {},
    });
    const start = timelineDoc(s.docs, 'main');
    const drag = beginFieldDrag(
      s.store,
      'cube',
      ['transform', 't', 0],
      'Drag',
      opts(s.rec, cubeOf(s)),
    )!;
    drag.update(4);
    s.runFrames();
    drag.update(1); // back to the start value
    s.runFrames();
    drag.end();
    expect(timelineDoc(s.docs, 'main')).toBe(start);
    expect(canUndoTimelineDoc(s.docs, 'main')).toBe(false);
    expect(s.rec.echoes).toEqual([]);
    expect(notices.notice).toBeNull();
  });
});

describe('lost pointer capture cancels a record drag (review state M3, D6)', () => {
  it('lost(): the start document is back, nothing committed, the scene released', () => {
    const s = setup();
    on(s);
    const start = timelineDoc(s.docs, 'main');
    const drag = beginFieldDrag(s.store, 'cube', ['transform', 't', 0], 'Drag', opts(s.rec))!;
    drag.update(4);
    s.runFrames();
    expect(drag.lost).toBeTypeOf('function');
    drag.lost!();
    expect(timelineDoc(s.docs, 'main')).toBe(start);
    expect(canUndoTimelineDoc(s.docs, 'main')).toBe(false);
    expect(editorSceneBusy(s.store)).toBe(false);
    expect(s.logs.at(-1)).toMatch(/Drag was not keyed: the pointer was lost/);
  });

  it('a scene drag has no lost(): its owner keeps what was done (R412)', () => {
    const s = setup();
    const drag = beginFieldDrag(s.store, 'cube', ['transform', 't', 0], 'Drag', opts(s.rec))!;
    expect(drag.lost).toBeUndefined();
    drag.end();
  });
});

describe('notice Undo removes exactly that key (review state M1 / spec L4)', () => {
  function keyed() {
    const s = setup();
    on(s);
    const notices = createRecordNoticeStore();
    watchRecordKeys(notices, s.rec, {
      state: s.state,
      docs: () => s.docs,
      entityName: () => 'Cube',
      log: () => {},
      setTimer: () => 0,
      clearTimer: () => {},
    });
    const before = timelineDoc(s.docs, 'main')!;
    setFieldValue(
      s.store,
      'cube',
      ['transform', 't', 0],
      5,
      'Set Position x',
      opts(s.rec, cubeOf(s)),
    );
    expect(notices.notice?.text).toBe('Keyed Cube transform.t.0 at f10');
    return { s, notices, before };
  }
  const undo = (k: ReturnType<typeof keyed>) =>
    undoRecordNotice(k.notices, k.s.docs, { clearTimer: () => {} });

  it('right after the key: the plain timeline undo (redo works)', () => {
    const k = keyed();
    expect(recordNoticeUndoProblem(k.notices.notice, k.s.docs)).toBeNull();
    expect(undo(k)).toBe(true);
    expect(timelineDoc(k.s.docs, 'main')).toEqual(k.before);
    expect(k.notices.notice).toBeNull();
    expect(canRedoTimelineDoc(k.s.docs, 'main')).toBe(true);
  });

  it('after a later edit elsewhere: the key goes, the later edit stays', () => {
    const k = keyed();
    // a later timeline step (a lane edit / timeline.apply): the duration
    editTimelineDoc(k.s.docs, 'main', [{ op: 'set', path: ['duration'], value: RES * 20 }], 'Lane');
    expect(recordNoticeUndoProblem(k.notices.notice, k.s.docs)).toBeNull();
    expect(undo(k)).toBe(true);
    const doc = timelineDoc(k.s.docs, 'main')!;
    expect(doc.duration).toBe(RES * 20);
    expect(posTrack(k.s.docs)).toBeUndefined();
    // one more undo step ("Undo Record ..."): the history is intact
    expect(undoTimelineDoc(k.s.docs, 'main')).not.toBeNull();
    expect(posTrack(k.s.docs)).toBeDefined();
  });

  it('after a takeover with the same content: still the key', () => {
    const k = keyed();
    const now = timelineDoc(k.s.docs, 'main')!;
    applyTimelineSnapshot(k.s.docs, {
      seq: 2,
      timelines: [
        { name: 'main', status: 'ok', timeline: JSON.parse(JSON.stringify(now)), rev: 2 },
        { name: 'other', status: 'ok', timeline: timeline(), rev: 2 },
      ],
    });
    expect(recordNoticeUndoProblem(k.notices.notice, k.s.docs)).toBeNull();
    expect(undo(k)).toBe(true);
    expect(posTrack(k.s.docs)).toBeUndefined();
  });

  it('the key already undone in the panel, or changed since: disabled with a reason', () => {
    const k = keyed();
    undoTimelineDoc(k.s.docs, 'main'); // Cmd+Z in the Timeline panel
    expect(recordNoticeUndoProblem(k.notices.notice, k.s.docs)).toMatch(/changed or removed/);
    expect(undo(k)).toBe(false);
    expect(k.notices.notice).not.toBeNull(); // stays up, with the reason
    expect(timelineDoc(k.s.docs, 'main')).toEqual(k.before); // the step before is untouched
    redoTimelineDoc(k.s.docs, 'main');
    expect(recordNoticeUndoProblem(k.notices.notice, k.s.docs)).toBeNull();
    // the key's value changed by a later edit
    const t = posTrack(k.s.docs)!;
    editTimelineDoc(
      k.s.docs,
      'main',
      [
        {
          op: 'set',
          path: ['tracks', t.id, 'clips', 0, 'curves', 0, 'keys', 0, 'value'],
          value: 9,
        },
      ],
      'Edit key',
    );
    expect(recordNoticeUndoProblem(k.notices.notice, k.s.docs)).toMatch(/changed or removed/);
  });
});

describe('the echo expiry re-renders (review state L1)', () => {
  it('a timer drops the expired echo and notifies', () => {
    const s = setup();
    on(s);
    setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec));
    expect(s.rec.echoes).toHaveLength(1);
    const timer = s.timers.find((t) => t.live && t.ms === RECORD_ECHO_MS);
    expect(timer).toBeDefined();
    const seen = vi.fn();
    subscribeRecorder(s.rec, seen);
    s.env.clock = RECORD_ECHO_MS;
    timer!.fn();
    expect(s.rec.echoes).toEqual([]);
    expect(seen).toHaveBeenCalled();
  });
});

describe('only the primary selected entity records (review state L4, D12)', () => {
  it('another selected entity edits as with Record off', () => {
    const s = setup({ primary: 'dir' });
    on(s);
    expect(fieldEditRecords(s.store, 'cube', ['transform', 't', 0], opts(s.rec))).toBe(false);
    setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec));
    expect(posTrack(s.docs)).toBeUndefined();
    expect(cubeOf(s).transform.t[0]).toBe(5);
    const t = setup({ primary: 'cube' });
    on(t);
    expect(fieldEditRecords(t.store, 'cube', ['transform', 't', 0], opts(t.rec))).toBe(true);
  });
});

describe('a typed change below half a step is keyed (review spec L3)', () => {
  it('Rotation step 0.5: typing 0.1 keys 0.1 (a typed value is the key value, D4)', () => {
    const s = setup();
    on(s);
    expect(
      setFieldValue(s.store, 'cube', ['transform', 't', 0], 1.1, 'Set Position x', {
        ...opts(s.rec, cubeOf(s)),
        step: 0.5,
      }),
    ).toBe(true);
    expect(posTrack(s.docs)!.clips[0]!.curves[0]!.keys[0]!.value).toBe(1.1);
  });
});

describe('the inspector refusal note clears (review spec L5)', () => {
  it('after RECORD_REFUSAL_MS, and at the next record gesture', () => {
    const s = setup();
    on(s);
    expect(beginTimelineDocTx(s.docs, 'main', 'replace', 'Lane drag')).toBe(true);
    setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec));
    expect(s.state.refusal).not.toBeNull();
    const t = s.timers.find((x) => x.live && x.ms === RECORD_REFUSAL_MS)!;
    t.fn();
    expect(s.state.refusal).toBeNull();
    // refused again, then the next gesture goes through: cleared at its press
    setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec));
    expect(s.state.refusal).not.toBeNull();
    commitTimelineDocTx(s.docs, 'main');
    const drag = beginFieldDrag(s.store, 'cube', ['transform', 't', 0], 'Drag', opts(s.rec))!;
    expect(s.state.refusal).toBeNull();
    drag.cancel();
  });
});

describe('the stamp guard at the inspector press (RR4)', () => {
  const guarded = (seq: number, selected = 'cube'): ScriptValuesEvent =>
    ({
      patch: {},
      effective: {
        held: { cube: { transform: { t: [9, 2, 3] } } },
        stamp: {
          ...stampOf(10 * TPF),
          [STAMP_SEQ_KEY]: seq,
          [selectionStampKey(selected)]: 1,
        },
      },
    }) as unknown as ScriptValuesEvent;
  const shownAt9 = (s: Setup): Entity => {
    const c = cubeOf(s);
    return { ...c, transform: { ...c.transform, t: [9, 2, 3] } } as Entity;
  };
  const startAfterDrag = (s: Setup): unknown => {
    const drag = beginFieldDrag(
      s.store,
      'cube',
      ['transform', 't', 0],
      'Drag',
      opts(s.rec, shownAt9(s)),
    )!;
    drag.update(4);
    s.runFrames();
    drag.end();
    return s.rec.echoes[0]?.before;
  };

  it('a stamp older than the editor timeline version starts from the document value', () => {
    const s = setup({ syncSeq: 5, primary: 'cube' });
    on(s);
    s.rec.values = guarded(4);
    expect(startAfterDrag(s)).toBe(1);
  });

  it('a stamp for another selection starts from the document value', () => {
    const s = setup({ syncSeq: 5, primary: 'cube' });
    on(s);
    s.rec.values = guarded(5, 'other');
    expect(startAfterDrag(s)).toBe(1);
  });

  it('a fresh stamp starts from the picture (the shown value)', () => {
    const s = setup({ syncSeq: 5, primary: 'cube' });
    on(s);
    s.rec.values = guarded(5);
    expect(startAfterDrag(s)).toBe(9);
  });
});

// ---- TBK2: characterization of the press refusals (pinned before the press is split) -----------

describe('press refusals: texts and order (B2a behaviour, pinned by TBK2)', () => {
  /** Each condition makes its own refusal true and leaves the earlier ones false. */
  const conditions: { name: string; text: string; make: (s: Setup) => void }[] = [
    {
      name: 'Record off',
      text: 'Record is off',
      make: (s) => recordOff(s.state, null),
    },
    {
      name: 'the clock runs',
      text: 'Record is suspended: the timeline is playing (pause it to record)',
      make: (s) => void (s.env.view!.playing = true),
    },
    {
      name: 'another timeline shown',
      text: 'Record turned off: another timeline is shown',
      make: (s) => void (s.env.shownFile = 'other'),
    },
    {
      name: 'the file not loaded',
      text: 'timeline gone is not loaded',
      make: (s) => {
        s.state.file = 'gone';
        s.env.shownFile = 'gone';
        s.env.view!.timeline = 'gone';
      },
    },
    {
      name: 'the bad-file banner',
      text: 'the file of timeline main cannot be read (Reload it first)',
      make: (s) => void (timelineDocFile(s.docs, 'main')!.disk = { status: 'bad', problems: [] }),
    },
    {
      name: 'a lane transaction',
      text: 'a drag is open on timeline main',
      make: (s) => void beginTimelineDocTx(s.docs, 'main', 'replace', 'Lane drag'),
    },
    {
      name: 'a scene drag',
      text: 'a drag is in progress; release it first',
      make: (s) => void beginValueDrag(s.store, 'cube', ['name'], 'Drag'),
    },
    {
      name: 'an entity that is not authored',
      text: 'only authored entities can be recorded',
      make: () => {}, // the press below names a missing entity for this one
    },
    {
      name: 'the director gone from the scene',
      text: 'the director is not in the scene',
      make: (s) =>
        void (s.store.doc.scene = {
          ...s.store.doc.scene,
          entities: s.store.doc.scene.entities.filter((e) => e.id !== 'dir'),
        }),
    },
  ];

  const press = (s: Setup, entity: string, kind: 'typed' | 'drag'): string | undefined => {
    s.logs.length = 0;
    const p = { store: s.store, entity, path: ['transform', 't', 0], label: 'Set Position x' };
    if (kind === 'typed') expect(recordFieldEdit(s.rec, p, 5)).toBe(false);
    else expect(beginRecordDrag(s.rec, p)).toBeNull();
    return s.logs.at(-1);
  };

  for (const kind of ['typed', 'drag'] as const)
    conditions.forEach((c, i) => {
      it(`${kind}: ${c.name} refuses first, whatever later conditions also hold`, () => {
        const s = setup();
        on(s);
        // the later conditions first, then this one (later ones must not win)
        for (const later of conditions.slice(i).reverse()) later.make(s);
        // the not-authored condition (and every one before it) presses on a missing entity
        const entity = i <= 7 ? 'nope' : 'cube';
        const file = s.state.file ?? 'main';
        const before = timelineDoc(s.docs, file);
        expect(press(s, entity, kind)).toBe(`Set Position x was not keyed: ${c.text}`);
        expect(s.state.refusal).toEqual({ entity, label: 'Set Position x', reason: c.text });
        // nothing keyed, the scene not written
        expect(timelineDoc(s.docs, file)).toBe(before);
        expect(s.sceneOps).toEqual([]);
        if (c.name === 'another timeline shown') expect(s.state.on).toBe(false);
      });
    });

  it('typed: a record drag in progress refuses before anything else; then a non-number', () => {
    const s = setup();
    on(s);
    const d = beginRecordDrag(s.rec, {
      store: s.store,
      entity: 'cube',
      path: ['transform', 't', 0],
      label: 'Drag',
    })!;
    s.env.view!.playing = true; // would refuse with "Record is suspended"
    const p = {
      store: s.store,
      entity: 'cube',
      path: ['transform', 't', 0],
      label: 'Set Position x',
    };
    expect(recordFieldEdit(s.rec, p, 'x')).toBe(false);
    expect(s.logs.at(-1)).toBe('Set Position x was not keyed: a record drag is in progress');
    d.cancel();
    expect(recordFieldEdit(s.rec, p, 'x')).toBe(false);
    expect(s.logs.at(-1)).toBe('Set Position x was not keyed: only numbers can be recorded');
  });

  it('drag: a record drag in progress refuses a second one', () => {
    const s = setup();
    on(s);
    const p = { store: s.store, entity: 'cube', path: ['transform', 't', 0], label: 'Drag' };
    const d = beginRecordDrag(s.rec, p)!;
    expect(beginRecordDrag(s.rec, p)).toBeNull();
    expect(s.logs.at(-1)).toBe('Drag was not keyed: a record drag is in progress');
    d.cancel();
  });

  it('the press clears the last refusal and a refusal sets it again (L5)', () => {
    const s = setup();
    on(s);
    beginTimelineDocTx(s.docs, 'main', 'replace', 'Lane drag');
    const p = {
      store: s.store,
      entity: 'cube',
      path: ['transform', 't', 0],
      label: 'Set Position x',
    };
    recordFieldEdit(s.rec, p, 5);
    const first = s.state.refusal;
    recordFieldEdit(s.rec, p, 5);
    expect(s.state.refusal).not.toBe(first);
    expect(s.state.refusal).toEqual(first);
  });
});

// ---- TBK2: click-to-key through the session (decision 0032) -------------------------------------

describe('click-to-key (0032 D1 / D10 / D11)', () => {
  const watch = (s: Setup) => {
    const notices = createRecordNoticeStore();
    watchRecordKeys(notices, s.rec, {
      state: s.state,
      docs: () => s.docs,
      entityName: (id) => (id === 'cube' ? 'Cube' : null),
      log: (m) => s.logs.push(m),
      setTimer: () => 0,
      clearTimer: () => {},
    });
    return notices;
  };
  const click = (s: Setup, action: 'add' | 'remove', shown: number[] = [1, 2, 3]) =>
    keyFieldAtPlayhead(s.rec, {
      store: s.store,
      entity: 'cube',
      row: { kind: 'path', path: ['transform', 't'] },
      action,
      label: 'Position',
      shown,
    });
  const keysAt = (s: Setup) =>
    posTrack(s.docs)!.clips[0]!.curves.map((c) => c.keys.map((k) => [k.tick, k.value]));

  it('targetOf: Record on -> its pinned target; off -> the shown timeline; none without a director', () => {
    const s = setup();
    expect(targetOf(s.rec)).toEqual({ file: 'main', director: DIRECTOR, record: false });
    on(s);
    s.env.shownFile = 'other';
    expect(targetOf(s.rec)).toEqual({ file: 'main', director: DIRECTOR, record: true });
    recordOff(s.state, null);
    expect(targetOf(s.rec)).toMatchObject({ file: 'other', record: false });
    s.env.shown = () => ({ file: 'loose', director: null });
    expect(targetOf(s.rec)).toBeNull();
    s.env.shownFile = null;
    s.env.shown = () => null;
    expect(targetOf(s.rec)).toBeNull();
  });

  it('Record off: a click keys an untracked field (track + clip + key), one undo step, no scene write, notice', () => {
    const s = setup();
    const notices = watch(s);
    const scene = s.store.doc.scene;
    const r = click(s, 'add');
    expect(r).toMatchObject({ ok: true, file: 'main', tick: 10 * TPF, frame: 10, action: 'add' });
    expect(r.ok && r.keys).toHaveLength(3);
    expect(s.store.doc.scene).toBe(scene);
    expect(s.sceneOps).toEqual([]);
    expect(keysAt(s)).toEqual([[[10 * TPF, 1]], [[10 * TPF, 2]], [[10 * TPF, 3]]]);
    expect(timelineDocFile(s.docs, 'main')!.history!.undo).toHaveLength(1);
    expect(notices.notice).toMatchObject({
      text: 'Keyed Cube Position at f10 in main',
      origin: 'click',
    });
    expect(s.logs.at(-1)).toBe('Keyed Cube Position at f10 in main');
    // its Undo removes the click-made track too (U3 a)
    expect(undoRecordNotice(notices, s.docs, { clearTimer: () => {} })).toBe(true);
    expect(posTrack(s.docs)).toBeUndefined();
  });

  it('Record turning off keeps a click notice', () => {
    const s = setup();
    on(s);
    const notices = watch(s);
    expect(click(s, 'add').ok).toBe(true);
    recordOff(s.state, null);
    expect(notices.notice?.text).toBe('Keyed Cube Position at f10 in main');
  });

  it('remove: "Removed key", Undo works after an unrelated edit, disabled once the key is re-added', () => {
    const s = setup();
    click(s, 'add'); // f10: new track
    s.env.view!.tick = 20 * TPF;
    click(s, 'add'); // f20: in the same clip, at the curve values (U1 a)
    s.env.view!.tick = 10 * TPF;
    const notices = watch(s);
    const r = click(s, 'remove');
    expect(r).toMatchObject({ ok: true, action: 'remove', frame: 10 });
    expect(notices.notice?.text).toBe('Removed key Cube Position at f10 in main');
    expect(keysAt(s)).toEqual([[[20 * TPF, 1]], [[20 * TPF, 2]], [[20 * TPF, 3]]]);
    // unrelated edits, one in the same keys array (the f20 key's value) and the duration
    const t = posTrack(s.docs)!;
    editTimelineDoc(
      s.docs,
      'main',
      [
        {
          op: 'set',
          path: ['tracks', t.id, 'clips', 0, 'curves', 0, 'keys', 0, 'value'],
          value: 9,
        },
        { op: 'set', path: ['duration'], value: RES * 20 },
      ],
      'Lane',
    );
    expect(recordNoticeUndoProblem(notices.notice, s.docs)).toBeNull();
    expect(undoRecordNotice(notices, s.docs, { clearTimer: () => {} })).toBe(true);
    expect(keysAt(s)).toEqual([
      [
        [10 * TPF, 1],
        [20 * TPF, 9],
      ],
      [
        [10 * TPF, 2],
        [20 * TPF, 2],
      ],
      [
        [10 * TPF, 3],
        [20 * TPF, 3],
      ],
    ]);
    expect(timelineDoc(s.docs, 'main')!.duration).toBe(RES * 20);
    // removed again, then re-added at the same tick: the removal's Undo is disabled
    click(s, 'remove');
    const removal = notices.notice;
    click(s, 'add');
    expect(recordNoticeUndoProblem(removal, s.docs)).toMatch(/changed or removed/);
  });

  it('Record on + a typed value + an add click = one key (add on keyed is a no-op)', () => {
    const s = setup();
    on(s);
    setFieldValue(s.store, 'cube', ['transform', 't', 0], 5, 'Set Position x', opts(s.rec));
    const steps = timelineDocFile(s.docs, 'main')!.history!.undo.length;
    const r = click(s, 'add', [5, 2, 3]);
    expect(r).toMatchObject({ ok: true, keys: [], note: 'already keyed' });
    expect(timelineDocFile(s.docs, 'main')!.history!.undo).toHaveLength(steps);
    expect(keysAt(s)).toEqual([[[10 * TPF, 5]]]);
  });

  it('refusals (D10): Console + inspector note; an open lane transaction stays open', () => {
    const s = setup();
    expect(beginTimelineDocTx(s.docs, 'main', 'replace', 'Lane drag')).toBe(true);
    expect(click(s, 'add')).toMatchObject({ ok: false, kind: 'busy' });
    expect(s.logs.at(-1)).toBe('Position was not keyed: a drag is open on timeline main');
    expect(s.state.refusal).toEqual({
      entity: 'cube',
      label: 'Position',
      reason: 'a drag is open on timeline main',
    });
    expect(timelineDocFile(s.docs, 'main')!.history!.tx).not.toBeNull();
    commitTimelineDocTx(s.docs, 'main');
    s.env.view!.playing = true;
    expect(click(s, 'add')).toMatchObject({ ok: false, problem: 'pause to key' });
    s.env.view!.playing = false;
    s.env.isLinked = false;
    expect(click(s, 'add')).toMatchObject({ ok: false, problem: 'no output window linked' });
    s.env.isLinked = true;
    expect(click(s, 'remove')).toMatchObject({ ok: false, reason: 'no-key' });
    expect(s.logs.at(-1)).toBe('Position: the key was not removed: no key at f10');
    s.env.shownFile = null;
    expect(click(s, 'add')).toMatchObject({ ok: false, reason: 'target' });
    expect(s.sceneOps).toEqual([]);
  });

  it('Edit Preview seeks an off-frame playhead to the key frame; paused Play does not (D1)', () => {
    const s = setup({ tick: 10 * TPF + 150 });
    expect(click(s, 'add')).toMatchObject({ ok: true, tick: 10 * TPF });
    expect(s.seeks).toEqual([10 * TPF]);
    const t = setup({ tick: 10 * TPF + 150 });
    t.env.isPlaying = true;
    expect(click(t, 'add')).toMatchObject({ ok: true });
    expect(t.seeks).toEqual([]);
  });

  it('L5: the API refuses a script-driven field like the marker does (UI / API parity)', () => {
    const s = setup({ scriptFields: ['transform.t'] });
    const r = keyFieldAt(
      s.rec,
      {
        store: s.store,
        entity: 'cube',
        row: { kind: 'path', path: ['transform', 't'] },
        action: 'add',
        label: 'transform.t',
        shown: null,
      },
      { target: { file: 'main', director: DIRECTOR, record: false }, source: 'api', frame: 30 },
    );
    expect(r).toMatchObject({ ok: false, reason: 'script-driven' });
    expect(posTrack(s.docs)).toBeUndefined();
    // a field the script does not write still keys
    const t = setup({ scriptFields: ['transform.s'] });
    expect(click(t, 'add')).toMatchObject({ ok: true });
  });

  it('L1: clicks reuse the index: one build per document, a refused click builds none', () => {
    const s = setup();
    const n0 = fieldTrackIndexBuilds();
    expect(click(s, 'add')).toMatchObject({ ok: true });
    // the committed document is new: one build for the click's own op
    const n1 = fieldTrackIndexBuilds();
    expect(n1 - n0).toBe(1);
    // the next click sees the new document (one build); refused / no-op clicks on it build none
    expect(click(s, 'add')).toMatchObject({ ok: true, note: 'already keyed' });
    const n2 = fieldTrackIndexBuilds();
    expect(n2 - n1).toBe(1);
    s.env.view!.tick = 20 * TPF;
    expect(click(s, 'remove')).toMatchObject({ ok: false, reason: 'no-key' });
    expect(click(s, 'remove')).toMatchObject({ ok: false, reason: 'no-key' });
    expect(fieldTrackIndexBuilds()).toBe(n2);
  });

  it('L4: holdingDirectorOf names the director whose timeline holds the field', () => {
    const s = setup();
    const path = ['transform', 't'];
    expect(holdingDirectorOf(s.rec, s.store.doc.scene, 'cube', path)).toBeUndefined();
    expect(click(s, 'add')).toMatchObject({ ok: true });
    expect(holdingDirectorOf(s.rec, s.store.doc.scene, 'cube', path)).toBe(DIRECTOR.entity);
    expect(holdingDirectorOf(s.rec, s.store.doc.scene, 'cube', ['transform', 's'])).toBeUndefined();
    expect(holdingDirectorOf(s.rec, s.store.doc.scene, 'nobody', path)).toBeUndefined();
  });

  it('the API form: a frame and a value, no seek, no output needed', () => {
    const s = setup();
    s.env.isLinked = false;
    const r = keyFieldAt(
      s.rec,
      {
        store: s.store,
        entity: 'cube',
        row: { kind: 'path', path: ['transform', 't'] },
        action: 'add',
        label: 'transform.t',
        shown: null,
      },
      {
        target: { file: 'main', director: DIRECTOR, record: false },
        source: 'api',
        frame: 30,
        value: [7, 8, 9],
      },
    );
    expect(r).toMatchObject({ ok: true, tick: 30 * TPF, frame: 30 });
    expect(keysAt(s)).toEqual([[[30 * TPF, 7]], [[30 * TPF, 8]], [[30 * TPF, 9]]]);
    expect(s.seeks).toEqual([]);
  });
});
