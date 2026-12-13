import { describe, expect, it, vi, type Mock } from 'vitest';
import {
  TIMELINE_DIRECTOR_COMPONENT,
  defaultTimelineDirectorData,
  type Entity,
  type Scene,
  type SceneOp,
} from '@render-riff/scene';
import { createTimelineAsset, type PropertyTrack, type TimelineAsset } from '@render-riff/timeline';
import { appSceneRegistry } from '../scene/app-registry';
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
  canUndoTimelineDoc,
  createTimelineDocs,
  timelineDoc,
  timelineDocFile,
  undoTimelineDoc,
  type TimelineDocs,
} from './docs';
import { beginFieldDrag, fieldEditRecords, setFieldValue } from '../edit/field-edit';
import { createRecorder, echoedEntity, RECORD_ECHO_MS, type Recorder } from './record-session';
import {
  createRecordState,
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
  view: TimelineDirectorState | null;
  isLinked: boolean;
  isPlaying: boolean;
  shownFile: string | null;
  preview: Mock<(on: boolean) => void>;
};

function setup(opts: { tick?: number } = {}) {
  const scene: Scene = { version: 7, entities: [directorEntity('main'), cube()] };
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
    now: () => 0,
    setPreview(on) {
      this.preview(on);
    },
  };
  const state = createRecordState();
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
  });
  // the scene-op spy: every scene-layer op the store emits
  const sceneOps: SceneOp[] = [];
  subscribeEditorScene(store, (c) => {
    if (c.kind === 'ops' && c.layer === 'scene') sceneOps.push(...c.ops);
  });
  const runFrames = () => {
    for (const f of frames.splice(0)) f();
  };
  return { store, docs, env, state, rec, logs, seeks, frames, runFrames, sceneOps };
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
      expect(syncRecord(s.state, s.env, facts)).not.toBeNull();
      expect(s.state.on).toBe(false);
    }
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
