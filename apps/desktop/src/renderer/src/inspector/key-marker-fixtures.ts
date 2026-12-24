/**
 * TBK3 test fixtures (not app code): a page with a Timeline Director on `main`, a Cube with
 * `components` components of the test type `tbk3Vec` (prop `v`, vec3) and a timeline whose
 * `tracks` tracks key `tbk3Vec#i/v` of the Cube (3 channels, `keys` keys per curve, 800 ticks
 * apart, one clip from 0), wired into a key marker source / store as the app wires them.
 */
import {
  TIMELINE_DIRECTOR_COMPONENT,
  defaultTimelineDirectorData,
  registerComponentType,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { createTimelineAsset, type TimelineAsset, type TimelineKey } from '@render-riff/timeline';
import type { TimelineDirectorState } from '../host/protocol';
import { appSceneRegistry } from '../scene/app-registry';
import { entityOfPreset } from '../scene/scene-tree';
import { applyTimelineSnapshot, createTimelineDocs, subscribeTimelineDocs } from '../timeline/docs';
import type { MarkerField } from '../timeline/key-field';
import { createRecordState, subscribeRecord, type RecordEnv } from '../timeline/record-state';
import {
  createKeyMarkerSource,
  createKeyMarkerStore,
  markerFieldOfRow,
  type KeyMarkerStore,
} from './key-marker-rows';
import { getComponentSections } from './EntityRows';
import { entitySectionSpecs } from './entity-sections';

export const RES = 24000;
export const TPF = 400; // 60 fps
export const DIRECTOR = { entity: 'dir', component: 'c-dir' } as const;
export const VEC_TYPE = 'tbk3Vec';

export const vecAddress = (i: number): string => (i === 0 ? VEC_TYPE : `${VEC_TYPE}#${i}`);

function registerVecType(): void {
  if (appSceneRegistry.components.has(VEC_TYPE)) return;
  registerComponentType(appSceneRegistry, {
    id: VEC_TYPE,
    label: 'Vec',
    owner: 'project',
    addable: true,
    defaultData: () => ({ v: [0, 0, 0] }),
    props: [{ key: 'v', label: 'V', kind: 'vec3' }] as never,
  });
}

function directorEntity(timeline: string): Entity {
  const e = entityOfPreset('empty', DIRECTOR.entity, 'Director', null);
  e.components = [
    ...e.components,
    {
      id: DIRECTOR.component,
      type: TIMELINE_DIRECTOR_COMPONENT,
      data: { ...defaultTimelineDirectorData(), timeline },
    },
  ];
  return e;
}

function cube(components: number): Entity {
  const e = entityOfPreset('cube', 'cube', 'Cube', null);
  e.components = [
    ...e.components,
    ...Array.from({ length: components }, (_, i) => ({
      id: `c-v${i}`,
      type: VEC_TYPE,
      data: { v: [0, 0, 0] },
    })),
  ];
  return e;
}

export function vecAsset(tracks: number, keys: number): TimelineAsset {
  const a = createTimelineAsset(RES * 10);
  for (let t = 0; t < tracks; t++) {
    const curves = [0, 1, 2].map((channel) => {
      const ks: TimelineKey[] = [];
      for (let i = 0; i < keys; i++) ks.push({ tick: i * 800, value: i, interpolation: 'cubic' });
      return { component: vecAddress(t), property: 'v', channel, keys: ks };
    });
    a.tracks.push({
      id: `t${t}`,
      kind: 'property',
      binding: 'Cube',
      clips: [{ id: `t${t}c0`, start: 0, duration: Math.max(800, keys * 800), curves }],
    });
  }
  return a;
}

export type MarkerPageEnv = RecordEnv & {
  view: TimelineDirectorState;
  isLinked: boolean;
  shownFile: string | null;
  shownDirector: boolean;
  clock: number;
};

/** A param track of `param` in `main`: one clip from 0, one linear key at tick 0. */
function addParamTrack(a: TimelineAsset, param: string): TimelineAsset {
  a.tracks.push({
    id: 'tp',
    kind: 'param',
    param,
    clips: [
      {
        id: 'tpc',
        start: 0,
        duration: 800,
        curves: [{ keys: [{ tick: 0, value: 0, interpolation: 'linear' }] }],
      },
    ],
  } as never);
  return a;
}

export function markerPage(
  o: { components?: number; tracks?: number; keys?: number; param?: string } = {},
) {
  registerVecType();
  const components = o.components ?? 2;
  const scene: Scene = { version: 8, entities: [directorEntity('main'), cube(components)] };
  const docs = createTimelineDocs({
    save: () => Promise.resolve({ rev: 1 }),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [
      {
        name: 'main',
        status: 'ok',
        timeline: ((a) => (o.param ? addParamTrack(a, o.param) : a))(
          vecAsset(o.tracks ?? 1, o.keys ?? 3),
        ),
        rev: 1,
      },
      { name: 'other', status: 'ok', timeline: createTimelineAsset(RES * 10), rev: 1 },
    ],
  });
  const env: MarkerPageEnv = {
    view: {
      ...DIRECTOR,
      timeline: 'main',
      tick: 0,
      playing: false,
      wrap: 'loop',
      duration: RES * 10,
      tickResolution: RES,
    },
    isLinked: true,
    shownFile: 'main',
    shownDirector: true,
    clock: 0,
    shown() {
      return this.shownFile
        ? { file: this.shownFile, director: this.shownDirector ? DIRECTOR : null }
        : null;
    },
    directorView() {
      return { director: this.view, previewing: true, at: 0 };
    },
    linked() {
      return this.isLinked;
    },
    playing: () => false,
    now() {
      return this.clock;
    },
    setPreview: () => {},
  };
  const state = createRecordState({ set: () => 0, clear: () => {} });
  const page = {
    scene,
    primary: 'cube' as string | null,
    aliases: new Map() as ReadonlyMap<string, string>,
  };
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const cb of [...listeners]) cb();
  };
  subscribeTimelineDocs(docs, notify);
  subscribeRecord(state, notify);
  const source = createKeyMarkerSource({
    record: state,
    env: () => env,
    docs: () => docs,
    scene: () => page.scene,
    primary: () => page.primary,
    aliases: () => page.aliases,
    subscribe: (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  });
  const store: KeyMarkerStore = createKeyMarkerStore(source);
  /** The marker fields of the Cube's rows in Inspector order (Position, Rotation, Scale, V...), without its Mesh values. */
  const entity = () => page.scene.entities.find((e) => e.id === 'cube')!;
  const fields: MarkerField[] = [];
  const e = entity();
  for (const s of entitySectionSpecs(e, getComponentSections(), appSceneRegistry))
    for (const r of s.rows) {
      const f = markerFieldOfRow(s.entity, r.key, e, appSceneRegistry);
      if (f && !r.key.startsWith('mesh-')) fields.push(f);
    }
  /** A new `timeline.state` (a new director object, as the output pushes it). */
  const push = (patch: Partial<TimelineDirectorState>) => {
    env.view = { ...env.view, ...patch };
    notify();
  };
  return { scene, docs, env, state, page, source, store, fields, notify, push, entity };
}

export type MarkerPage = ReturnType<typeof markerPage>;
