// @vitest-environment jsdom
// TBR3a (decision 0031 B2-1 / B2-2 / F3 / D16): the inspector with Record. A timeline-held field
// is read-only without Record; with Record active (the first selected entity) it is editable and
// a typed value / a scrub becomes keys on the shown timeline, not a scene write; the keyed value
// shows at once (local echo); a row unmounted mid-drag leaves nothing open.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TIMELINE_DIRECTOR_COMPONENT,
  defaultTimelineDirectorData,
  type Entity,
  type SceneOp,
} from '@render-riff/scene';
import { createTimelineAsset, type PropertyTrack } from '@render-riff/timeline';
import { appSceneRegistry } from '../scene/app-registry';
import {
  createEditorScene,
  editorSceneBusy,
  subscribeEditorScene,
  type EditorScene,
} from '../scene/scene-store';
import { entityOfPreset } from '../scene/scene-tree';
import type { EditorSceneView } from '../scene/use-editor-scene';
import {
  applyTimelineSnapshot,
  createTimelineDocs,
  timelineDoc,
  type TimelineDocs,
} from '../timeline/docs';
import { createRecorder, setAppRecorder, type Recorder } from '../timeline/record-session';
import {
  createRecordState,
  setAppRecordEnv,
  setRecord,
  type RecordEnv,
  type RecordState,
} from '../timeline/record-state';
import { entitySectionSpecs } from './entity-sections';
import { EntityRow, getComponentSections, type EntityRowCtx } from './EntityRows';
import { entityCtx } from './Inspector';
import type { ScriptValuesEvent } from '../host/protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TPF = 400;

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

let host: HTMLDivElement;
let root: Root;
let store: EditorScene;
let docs: TimelineDocs;
let state: RecordState;
let rec: Recorder;
let sceneOps: SceneOp[];

const env: RecordEnv = {
  shown: () => ({ file: 'main', director: { entity: 'dir', component: 'c-dir' } }),
  directorView: () => ({
    director: {
      entity: 'dir',
      component: 'c-dir',
      timeline: 'main',
      tick: 5 * TPF,
      playing: false,
      wrap: 'loop',
      duration: 240000,
      tickResolution: 24000,
    },
    previewing: true,
    at: 0,
  }),
  linked: () => true,
  playing: () => false,
  now: () => Date.now(),
  setPreview: () => {},
};

beforeEach(() => {
  Element.prototype.setPointerCapture ??= () => {};
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const cube = entityOfPreset('cube', 'cube', 'Cube', null);
  cube.transform = { ...cube.transform, t: [1, 2, 3] };
  store = createEditorScene('main', { version: 8, entities: [directorEntity(), cube] });
  sceneOps = [];
  subscribeEditorScene(store, (c) => {
    if (c.kind === 'ops' && c.layer === 'scene') sceneOps.push(...c.ops);
  });
  docs = createTimelineDocs({
    save: () => Promise.resolve({ rev: 1 }),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'main', status: 'ok', timeline: createTimelineAsset(240000), rev: 1 }],
  });
  state = createRecordState();
  const frames: (() => void)[] = [];
  rec = createRecorder({
    state,
    env: () => env,
    docs: () => docs,
    registry: appSceneRegistry,
    log: () => {},
    frame: (cb) => {
      frames.push(cb);
      cb(); // one move per frame: run at once here
    },
    cancelFrame: () => {},
  });
  setAppRecorder(rec);
  setAppRecordEnv(env);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setAppRecorder(null);
  setAppRecordEnv(null);
});

const view = (): EditorSceneView =>
  ({
    scene: store.doc.scene,
    runtime: store.doc.runtime,
    store,
    keeps: [],
  }) as unknown as EditorSceneView;

/** The cube's Transform rows with the timeline holding its position (as `script.overrides` says). */
function renderCube(recording: boolean, values: ScriptValuesEvent | null = null): EntityRowCtx {
  const overrides = { entities: [], timeline: [{ id: 'cube', fields: ['transform.t'] }] } as never;
  const ctx = entityCtx(view(), 'cube', overrides, values, {
    active: recording,
    entity: 'cube',
    echoes: rec.echoes,
  })!;
  const e = ctx.entity;
  const sections = entitySectionSpecs(e, getComponentSections(), appSceneRegistry, undefined, {
    timelineFields: ['transform.t'],
  }).filter((s) => s.id === 'entity-transform');
  act(() =>
    root.render(
      <>
        {sections.flatMap((s) =>
          s.rows.map((r) => (
            <EntityRow
              key={`${s.id}/${r.key}`}
              section={s}
              rowKey={r.key}
              label={r.label}
              ctx={ctx}
            />
          )),
        )}
      </>,
    ),
  );
  return ctx;
}

const field = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const disabled = (id: string) => field(id).getAttribute('aria-disabled') === 'true';
const pointer = (type: string, clientX: number) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  return e;
};
const fire = (el: HTMLElement, e: Event) => act(() => void el.dispatchEvent(e));

function typeInto(id: string, text: string): void {
  fire(field(id), new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  const input = field(id) as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  fire(input, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}

const keysOf = () =>
  (timelineDoc(docs, 'main')!.tracks.find((t) => t.id === 'Cube.t') as PropertyTrack | undefined)
    ?.clips[0]?.curves[0]?.keys;

describe('inspector with Record (TBR3a)', () => {
  it('F3: script and timeline fields are no longer merged; the held field carries its own list', () => {
    const ctx = renderCube(false);
    expect(ctx.timelineFields).toEqual(['transform.t']);
    expect(ctx.scriptFields).toBeUndefined();
  });

  it('shows the held values the output sends for the selection (editor.selection: no Scene view tab needed)', () => {
    // the output computes `effective` for the editor's selection message (engine-service test);
    // the inspector shows it as it comes, with no Scene view state involved
    const values = {
      type: 'script.values',
      patch: {},
      effective: {
        held: { cube: { transform: { t: [4, 5, 6] } } },
        stamp: { 'dir\u0000c-dir': 0 },
      },
    } as unknown as ScriptValuesEvent;
    renderCube(false, values);
    expect(field('inspector-transform-position-x').getAttribute('aria-valuenow')).toBe('4');
    expect(disabled('inspector-transform-position-x')).toBe(true);
  });

  it('B2-2: without Record a timeline-held field is read-only; the others stay editable', () => {
    renderCube(false);
    for (const n of ['x', 'y', 'z'])
      expect(disabled(`inspector-transform-position-${n}`)).toBe(true);
    expect(disabled('inspector-transform-scale-x')).toBe(false);
  });

  it('M4 / D5: in Play with Record the held row says keyed edits stay after Stop; in Edit it does not', () => {
    expect(setRecord(state, env, true)).toBeNull();
    renderCube(true);
    expect(field('inspector-timeline-driven').textContent).not.toMatch(/stay after Stop/);
    store.play = {} as never; // a Play session is on
    renderCube(true);
    expect(field('inspector-timeline-driven').textContent).toBe('position (keys stay after Stop)');
    store.play = null;
  });

  it('B2-1: with Record a typed value keys the shown timeline at the playhead, no scene write, echoed', () => {
    expect(setRecord(state, env, true)).toBeNull();
    renderCube(true);
    expect(disabled('inspector-transform-position-x')).toBe(false);
    typeInto('inspector-transform-position-x', '7');
    expect(sceneOps).toEqual([]);
    expect(store.doc.scene.entities.find((e) => e.id === 'cube')!.transform.t[0]).toBe(1);
    expect(keysOf()).toEqual([expect.objectContaining({ tick: 5 * TPF, value: 7 })]);
    // the local echo: the row shows 7 before the output's values come back
    renderCube(true);
    expect(field('inspector-transform-position-x').getAttribute('aria-valuenow')).toBe('7');
  });

  it('a scrub records one step; unmounting mid-drag leaves no transaction open', () => {
    expect(setRecord(state, env, true)).toBeNull();
    renderCube(true);
    const el = field('inspector-transform-position-x');
    fire(el, pointer('pointerdown', 0));
    fire(el, pointer('pointermove', 30));
    expect(rec.active).not.toBeNull();
    expect(editorSceneBusy(store)).toBe(true);
    fire(el, pointer('pointerup', 30));
    expect(rec.active).toBeNull();
    expect(keysOf()).toHaveLength(1);
    expect(sceneOps).toEqual([]);
    // again, then the row goes away mid-drag
    const el2 = field('inspector-transform-position-x');
    fire(el2, pointer('pointerdown', 0));
    fire(el2, pointer('pointermove', 30));
    expect(rec.active).not.toBeNull();
    act(() => root.render(<></>));
    expect(rec.active).toBeNull();
    expect(editorSceneBusy(store)).toBe(false);
    expect(timelineDoc(docs, 'main')!.tracks).toHaveLength(1);
  });

  it('RR4: a lost pointer capture cancels the record scrub (nothing is keyed)', () => {
    expect(setRecord(state, env, true)).toBeNull();
    renderCube(true);
    const el = field('inspector-transform-position-x');
    fire(el, pointer('pointerdown', 0));
    fire(el, pointer('pointermove', 30));
    expect(rec.active).not.toBeNull();
    fire(el, pointer('lostpointercapture', 30));
    expect(rec.active).toBeNull();
    expect(timelineDoc(docs, 'main')!.tracks).toHaveLength(0); // nothing keyed
    expect(editorSceneBusy(store)).toBe(false);
  });
});
