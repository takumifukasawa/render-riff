/**
 * TBK3 (decision 0032 D1-D6): the Inspector's key markers as data, and the hook a row reads.
 *
 * - Which rows have a marker (D3): `markerFieldOfRow` (an entity row whose `fieldPathOfRow` is a
 *   recordable field) and `markerFieldOfParam` (a numeric `ParamRow`, U4 b). Built once per row.
 * - The frame (`KeyMarkerFrame`): what every marker of the page reads now: the target timeline
 *   (D1: Record on -> its pinned file / director, else the shown one with a director; none -> no
 *   markers), the primary selected entity (D2), the field index (D5, `fieldTrackIndex`, memoised by
 *   document), the key tick (D4) and the environment. `createKeyMarkerSource` builds it from the
 *   page's record state / docs / scene; it returns the SAME frame object while nothing a marker
 *   reads changed, and keeps the resolver / directors stable so the index memo hits.
 * - D6: while the target file has an open transaction (a lane drag), the frame reads the
 *   transaction's start document, so markers keep the state from the drag's start; commit / cancel
 *   end the transaction and the next read sees the result (one index build on commit, none on
 *   cancel: the start document is indexed already).
 * - The store (`createKeyMarkerStore`) caches one view per row field: a row re-runs `markerState`
 *   only for a new frame, and keeps its view object while the state token and tip are equal, so a
 *   memoised `KeyMarker` does not render (D5).
 * - `useKeyMarker(store, field, entity, scriptDriven)`: `useSyncExternalStore` with that selector.
 */
import { useSyncExternalStore } from 'react';
import {
  TIMELINE_DIRECTOR_COMPONENT,
  componentEnabled,
  type Entity,
  type Scene,
  type SceneRegistry,
} from '@render-riff/scene';
import {
  createBindingResolver,
  type BindingResolver,
  type TimelineAsset,
} from '@render-riff/timeline';
import type { StampDirector } from '../host/effective-values';
import { timelineDocBanner, timelineDocFile, type TimelineDocs } from '../timeline/docs';
import { assetTicksPerFrame } from '../timeline/gesture-refs';
import {
  fieldTrackIndex,
  markerField,
  markerState,
  type FieldTrackIndex,
  type FieldTrackIndexInput,
  type KeyMarkerState,
  type MarkerEnv,
  type MarkerField,
} from '../timeline/key-field';
import type { RecordDirector } from '../timeline/record';
import type { RecordEnv, RecordState } from '../timeline/record-state';
import { playheadTick, type TimelineDirectorView } from '../timeline/state';
import { keyFrameTick } from '../timeline/view-model-time';
import type { EntitySectionBinding } from './entity-sections';
import { fieldPathOfRow } from './keep-paths';

// ---- which rows (D3) ----------------------------------------------------------------------------

/** The marker field of an entity row (null: the row has no slot, D3). */
export function markerFieldOfRow(
  b: EntitySectionBinding | undefined,
  key: string,
  entity: Entity,
  registry: SceneRegistry,
): MarkerField | null {
  const path = fieldPathOfRow(b, key, entity, registry);
  if (!path) return null;
  const f = markerField({ kind: 'path', entity, registry, path });
  return 'problem' in f ? null : f;
}

/** The marker field of a numeric param row (`channel`: one slider of a colour / vector param). */
export function markerFieldOfParam(param: string, channel?: number): MarkerField {
  const f = markerField({ kind: 'param', param, ...(channel === undefined ? {} : { channel }) });
  return f as MarkerField;
}

// ---- the frame (D1 / D2 / D4 / D5 / D6) ---------------------------------------------------------

export type KeyMarkerFrame = {
  /**
   * The primary selected entity (D2): only its rows show markers. '' when nothing authored is
   * selected: entity rows have no marker then, param rows (global) still do (review M2).
   */
  readonly entity: string;
  /** The target timeline (file name; every tip names it, D1) and director. */
  readonly timeline: string;
  readonly director: StampDirector;
  /** The index input (a click passes the same one to `keyFieldOps`: state and op agree). */
  readonly input: FieldTrackIndexInput | null;
  /** Null: the file is not loaded. */
  readonly index: FieldTrackIndex | null;
  /** The key tick (D4: the shown frame, clamped) and its frame; 0 while the clock runs. */
  readonly tick: number;
  readonly frame: number;
  readonly env: Omit<MarkerEnv, 'scriptDriven'>;
  /** A director entity's name (the "also held by" tip, D8). */
  readonly nameOf: (entity: string) => string;
};

export type KeyMarkerSource = {
  /** Called when anything the frame reads may have changed (stable function). */
  readonly subscribe: (cb: () => void) => () => void;
  /** The frame now (the same object while nothing changed); null: no markers (slots empty). */
  readonly read: () => KeyMarkerFrame | null;
};

export type KeyMarkerDeps = {
  record: RecordState;
  env: () => RecordEnv | null;
  docs: () => TimelineDocs | null;
  scene: () => Scene | null;
  /** D2: the primary (first) selected entity id. */
  primary: () => string | null;
  /** U2: the second ids of params (absent: none). */
  aliases?: () => ReadonlyMap<string, string>;
  /** Everything the frame reads besides `read`'s own inputs notifies through this. */
  subscribe: (cb: () => void) => () => void;
};

/** Stands for "no primary entity" in the field index (id '': no track resolves to it). */
const NO_ENTITY = { id: '', name: '' } as Entity;

type Target = { file: string; director: StampDirector };

/** D1: Record on -> its pinned target; else the shown timeline with a director; else none. */
function targetOf(state: RecordState, env: RecordEnv): Target | null {
  if (state.on && state.file && state.director)
    return { file: state.file, director: state.director };
  const shown = env.shown();
  return shown?.director ? { file: shown.file, director: shown.director } : null;
}

/** D6: the document of `file` as markers see it (an open transaction: its start document). */
function markerDoc(docs: TimelineDocs, file: string): TimelineAsset | null {
  const h = timelineDocFile(docs, file)?.history;
  if (!h) return null;
  return (h.tx ? h.tx.start : h.doc) as TimelineAsset;
}

type DirectorSlot = { entity: Entity; component: { id: string; data: unknown } };

/** The scene's directors and resolvers, rebuilt only when a binding input changed. */
type SceneCache = {
  scene: Scene | null;
  /** Entity ids and names (what a resolver reads besides the director's bindings). */
  names: string;
  slots: DirectorSlot[];
  resolvers: Map<string, { data: unknown; names: string; resolver: BindingResolver }>;
  directors: RecordDirector[];
  nameOf: (id: string) => string;
};

function sceneNames(scene: Scene): string {
  let s = '';
  for (const e of scene.entities) s += `${e.id}\u0000${e.name}\u0001`;
  return s;
}

function refreshScene(c: SceneCache, scene: Scene): void {
  if (c.scene === scene) return;
  c.scene = scene;
  c.names = sceneNames(scene);
  c.slots = [];
  for (const e of scene.entities)
    for (const comp of e.components)
      if (comp.type === TIMELINE_DIRECTOR_COMPONENT) c.slots.push({ entity: e, component: comp });
  const names = new Map(scene.entities.map((e) => [e.id, e.name]));
  c.nameOf = (id) => names.get(id) ?? id;
}

function resolverOf(c: SceneCache, scene: Scene, slot: DirectorSlot): BindingResolver {
  const k = `${slot.entity.id}\u0000${slot.component.id}`;
  const hit = c.resolvers.get(k);
  if (hit && hit.data === slot.component.data && hit.names === c.names) return hit.resolver;
  const resolver = createBindingResolver(scene, slot.component.data as never);
  c.resolvers.set(k, { data: slot.component.data, names: c.names, resolver });
  return resolver;
}

/** The directors in evaluation order (0031 D23), the same array while nothing in it changed. */
function directorsOf(c: SceneCache, scene: Scene, docs: TimelineDocs): RecordDirector[] {
  const next: RecordDirector[] = c.slots.map((slot) => {
    const t = (slot.component.data as Record<string, unknown> | undefined)?.['timeline'];
    const file = typeof t === 'string' ? t : '';
    return {
      id: slot.entity.id,
      enabled: componentEnabled(slot.component.data),
      file,
      asset: file ? markerDoc(docs, file) : null,
      resolver: resolverOf(c, scene, slot),
    };
  });
  const same =
    next.length === c.directors.length &&
    next.every((d, i) => {
      const p = c.directors[i]!;
      return (
        d.id === p.id &&
        d.enabled === p.enabled &&
        d.file === p.file &&
        d.asset === p.asset &&
        d.resolver === p.resolver
      );
    });
  if (!same) c.directors = next;
  return c.directors;
}

const sameEnv = (a: KeyMarkerFrame['env'], b: KeyMarkerFrame['env']): boolean =>
  a.file === b.file &&
  a.outputLinked === b.outputLinked &&
  a.directorProblem === b.directorProblem &&
  a.clockRunning === b.clockRunning;

const sameFrame = (a: KeyMarkerFrame, b: KeyMarkerFrame): boolean =>
  a.entity === b.entity &&
  a.timeline === b.timeline &&
  a.director.entity === b.director.entity &&
  a.director.component === b.director.component &&
  a.index === b.index &&
  a.tick === b.tick &&
  a.frame === b.frame &&
  a.nameOf === b.nameOf &&
  sameEnv(a.env, b.env);

/** The page's frame from its record state, docs, scene and selection (see the file comment). */
export function createKeyMarkerSource(deps: KeyMarkerDeps): KeyMarkerSource {
  const cache: SceneCache = {
    scene: null,
    names: '',
    slots: [],
    resolvers: new Map(),
    directors: [],
    nameOf: (id) => id,
  };
  let last: KeyMarkerFrame | null = null;
  const build = (): KeyMarkerFrame | null => {
    const env = deps.env();
    const docs = deps.docs();
    const scene = deps.scene();
    if (!env || !docs || !scene) return null;
    const target = targetOf(deps.record, env);
    const id = deps.primary();
    if (!target) return null;
    // no (known) primary entity: params are global, so the frame still exists (entity '': it
    // resolves no property track, so the index holds only param tracks)
    const entity: Entity =
      (id === null ? undefined : scene.entities.find((e) => e.id === id)) ?? NO_ENTITY;
    refreshScene(cache, scene);
    const slot = cache.slots.find(
      (s) => s.entity.id === target.director.entity && s.component.id === target.director.component,
    );
    const view: TimelineDirectorView | null = env.directorView(target.director);
    const asset = markerDoc(docs, target.file);
    const directorProblem = !slot
      ? 'the director is not in the scene'
      : !componentEnabled(slot.component.data)
        ? 'the director is disabled'
        : !view
          ? 'the director is not running'
          : null;
    const clockRunning = !!view?.director.playing;
    const fileState: MarkerEnv['file'] = !asset
      ? 'not-loaded'
      : timelineDocBanner(docs, target.file)
        ? 'bad-file'
        : 'ok';
    // a missing director still gets an index (its blocked reason is the director's text)
    const resolver = slot
      ? resolverOf(cache, scene, slot)
      : resolverOf(cache, scene, {
          entity: NO_ENTITY,
          component: { id: '', data: undefined },
        });
    const input: FieldTrackIndexInput | null = asset
      ? {
          asset,
          file: target.file,
          director: target.director.entity,
          resolver,
          entity,
          directors: directorsOf(cache, scene, docs),
          ...(deps.aliases ? { aliases: deps.aliases() } : {}),
        }
      : null;
    const index = input ? fieldTrackIndex(input) : null;
    const tpf = asset ? assetTicksPerFrame(asset) : undefined;
    // the clock running: the state is the document's only (no per-tick work, no new frame)
    const tick =
      clockRunning || !view || !asset || tpf === undefined
        ? 0
        : keyFrameTick(asset, playheadTick(view, env.now()), tpf);
    const next: KeyMarkerFrame = {
      entity: entity.id,
      timeline: target.file,
      director: target.director,
      input,
      index,
      tick,
      frame: tpf ? Math.round(tick / tpf) : 0,
      env: { file: fileState, outputLinked: env.linked(), directorProblem, clockRunning },
      nameOf: cache.nameOf,
    };
    return next;
  };
  // what `build` reads, compared by identity first (every row reads the frame: one build per change)
  let seen: readonly unknown[] = [];
  const inputs = (): unknown[] => {
    const env = deps.env();
    const docs = deps.docs();
    const shown = env?.shown() ?? null;
    const target = env ? targetOf(deps.record, env) : null;
    const view = env && target ? env.directorView(target.director) : null;
    return [
      env,
      docs,
      docs?.rev,
      deps.record.rev,
      deps.scene(),
      deps.primary(),
      shown?.file,
      shown?.director?.entity,
      shown?.director?.component,
      view?.director,
      env?.linked(),
      deps.aliases?.(),
    ];
  };
  return {
    subscribe: deps.subscribe,
    read: () => {
      const now = inputs();
      if (now.length === seen.length && now.every((x, i) => x === seen[i])) return last;
      seen = now;
      const next = build();
      if (!(next && last && sameFrame(next, last))) last = next;
      return last;
    },
  };
}

// ---- the views (D5) -----------------------------------------------------------------------------

export type KeyMarkerView = {
  readonly state: KeyMarkerState;
  /** The blocked reason with the timeline name (the tooltip; null: live). */
  readonly blocked: string | null;
  /**
   * The live tooltip: what a click does, the frame and the timeline (D1). A function: the frame
   * number is read when the tooltip opens, so a scrub does not change the view (and re-render
   * every marker). A blocked marker's tip is its reason (a string).
   */
  readonly tip: string | (() => string);
  readonly action: 'add' | 'remove' | null;
  /** `markerState`'s token. */
  readonly token: string;
};

type RowCache = {
  frame: KeyMarkerFrame | null;
  entity: string;
  scriptDriven: boolean;
  key: string;
  view: KeyMarkerView | null;
};

export type KeyMarkerStore = {
  readonly source: KeyMarkerSource;
  readonly rows: WeakMap<MarkerField, RowCache>;
  /** How many times a row ran `markerState` (the render budget counts them). */
  runs: number;
};

export function createKeyMarkerStore(source: KeyMarkerSource): KeyMarkerStore {
  return { source, rows: new WeakMap(), runs: 0 };
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const LIVE_TIP: Readonly<Record<KeyMarkerState, string>> = {
  untracked: 'Add a track and a key',
  animated: 'Add a key',
  partial: 'Key the other channels',
  keyed: 'Remove the key',
};

/**
 * The view of the marker of `field` on entity `entity` (null: no marker: no target, or not the
 * primary entity). The same object while the state token and the tip are equal.
 */
export function keyMarkerView(
  store: KeyMarkerStore,
  field: MarkerField,
  entity: string,
  scriptDriven = false,
): KeyMarkerView | null {
  const frame = store.source.read();
  const c = store.rows.get(field);
  if (c && c.frame === frame && c.entity === entity && c.scriptDriven === scriptDriven)
    return c.view;
  let view: KeyMarkerView | null = null;
  let key = '';
  if (frame && frame.entity === entity) {
    store.runs++;
    const m = markerState(frame.index, field, frame.tick, { ...frame.env, scriptDriven });
    const held = m.alsoHeldBy === null ? '' : ` (also held by ${frame.nameOf(m.alsoHeldBy)})`;
    const blocked = m.blocked ? `${capital(m.blocked.text)} (timeline ${frame.timeline})` : null;
    // a blocked marker shows the reason only; a live one reads the frame number lazily (the memo
    // key is the token and the static text, so a scrub re-renders no marker, review state low)
    const text = (f: number): string => `${LIVE_TIP[m.state]} at f${f} in ${frame.timeline}${held}`;
    const tip = blocked ?? (() => text(store.source.read()?.frame ?? frame.frame));
    key = `${m.token}\n${blocked ?? text(0)}`;
    view =
      c?.view && c.key === key
        ? c.view
        : { state: m.state, blocked, tip, action: m.action, token: m.token };
  }
  store.rows.set(field, { frame, entity, scriptDriven, key, view });
  return view;
}

/** The tooltip text now (a live view's frame number is read here). */
export const keyMarkerTipText = (v: KeyMarkerView): string =>
  typeof v.tip === 'function' ? v.tip() : v.tip;

const noSubscribe = () => () => {};

/**
 * The marker of one row (null: the row shows an empty slot). `field` must be stable per row
 * (`useMemo` of `markerFieldOfRow` / `markerFieldOfParam`); `entity` is the row's entity id.
 */
export function useKeyMarker(
  store: KeyMarkerStore | null,
  field: MarkerField | null,
  entity: string,
  scriptDriven = false,
): KeyMarkerView | null {
  return useSyncExternalStore(store ? store.source.subscribe : noSubscribe, () =>
    store && field ? keyMarkerView(store, field, entity, scriptDriven) : null,
  );
}
