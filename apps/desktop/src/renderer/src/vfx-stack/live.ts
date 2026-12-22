/**
 * G3-7 (plan g3-vfx-stack-ui "エンティティごとの値とエフェクトファイル", Q-G33 (a)): the live
 * values of the selected particles entity, fetched from the output (`vfx.live {name}`) for the VFX
 * panel's dots and the Inspector's live rows. Like the Render Graph panel (render-graph-view
 * store.ts `connectRenderGraph`): a connection asks only while its view is shown AND it has a target
 * (the panel: the one selected particles entity; the Inspector: the entity whose rows it shows), once at once and then on every 2nd `hud.tick` (4 Hz -> 2 Hz). The panel and
 * the Inspector share one store: the tick counter follows the HUD event (not the connection) and
 * one request per effect is in flight, so two shown views do not double the requests.
 *
 * A finished change of the effect (`vfx.changed`: the file value became every lane's live value,
 * Q-G34 (a)) forgets its values and drops the answer of a request sent before it, so no dot flashes
 * from a stale answer. The Inspector's rows keep the last answer meanwhile (`last`, VI2: a row must
 * not go away under a drag), and the view asks again at once. Plain data + functions.
 */
import { useSyncExternalStore } from 'react';
import { effectIdOfLane } from '@render-riff/features';
import type { ParamValue } from '@render-riff/params';
import type { Scene } from '@render-riff/scene';
import type { VfxLiveLane, VfxLiveReply } from '../host/protocol';
import type { ParamRowModel, StackParamValue } from './model';

export type VfxLiveIo = { request(name: string): Promise<VfxLiveReply> };

/** Effect name -> entity id -> that lane's declarations and live values. */
export type VfxLiveState = {
  readonly byName: Readonly<Record<string, VfxLiveReply['lanes']>>;
  /** The last answer per effect: kept over `vfx.changed`, forgotten without an output. */
  readonly last: Readonly<Record<string, VfxLiveReply['lanes']>>;
};

export type VfxLiveStore = {
  readonly io: VfxLiveIo;
  state: VfxLiveState;
  readonly listeners: Set<() => void>;
  readonly inFlight: Set<string>;
  /** Effect name -> generation (bumped by `clearVfxLive`; an older answer is dropped). */
  readonly gen: Map<string, number>;
  /** The last HUD tick counted and how many were counted. */
  lastTick: unknown;
  ticks: number;
  /** Requests sent (tests, measurement). */
  requests: number;
};

export function createVfxLiveStore(io: VfxLiveIo): VfxLiveStore {
  return {
    io,
    state: { byName: {}, last: {} },
    listeners: new Set(),
    inFlight: new Set(),
    gen: new Map(),
    lastTick: undefined,
    ticks: 0,
    requests: 0,
  };
}

function setByName(
  s: VfxLiveStore,
  name: string,
  lanes: VfxLiveReply['lanes'] | null,
  keepLast = false,
): void {
  const byName = { ...s.state.byName };
  const last = { ...s.state.last };
  if (lanes) byName[name] = last[name] = lanes;
  else {
    delete byName[name];
    if (!keepLast) delete last[name];
  }
  s.state = { byName, last };
  for (const l of s.listeners) l();
}

export function subscribeVfxLive(s: VfxLiveStore, cb: () => void): () => void {
  s.listeners.add(cb);
  return () => void s.listeners.delete(cb);
}

/** Ask the output for effect `name`'s live values (nothing while one is in flight). */
export async function fetchVfxLive(s: VfxLiveStore, name: string): Promise<void> {
  if (s.inFlight.has(name)) return;
  s.inFlight.add(name);
  s.requests++;
  const gen = s.gen.get(name) ?? 0;
  try {
    const r = await s.io.request(name);
    if ((s.gen.get(name) ?? 0) === gen) setByName(s, name, r.lanes);
  } catch {
    // link down / no output: keep nothing stale
    if ((s.gen.get(name) ?? 0) === gen) setByName(s, name, null);
  } finally {
    s.inFlight.delete(name);
  }
}

/** Forget effect `name`'s values (`vfx.changed`); a request already sent is answered into nothing. */
export function clearVfxLive(s: VfxLiveStore, name: string): void {
  s.gen.set(name, (s.gen.get(name) ?? 0) + 1);
  if (name in s.state.byName) setByName(s, name, null, true);
}

/** Forget everything (the link went down). */
export function clearAllVfxLive(s: VfxLiveStore): void {
  for (const name of Object.keys(s.state.last)) {
    clearVfxLive(s, name);
    setByName(s, name, null);
  }
}

/** What a view shows live values for: a selected particles entity and the effect it runs. */
export type VfxLiveTarget = { entity: string; name: string };

/** Entity `id`, when it has a particles component with a lane; else null. */
export function liveTargetOfEntity(
  scene: Scene | null | undefined,
  id: string,
): VfxLiveTarget | null {
  const e = scene?.entities.find((x) => x.id === id);
  const lane = e?.components.find((c) => c.type === 'particles')?.data['lane'];
  return e && typeof lane === 'string' && lane !== ''
    ? { entity: e.id, name: effectIdOfLane(lane) }
    : null;
}

/** The one selected entity, when it has a particles component with a lane; else null. */
export function liveTargetOf(
  scene: Scene | null | undefined,
  selected: readonly { kind: string; id: string }[],
): VfxLiveTarget | null {
  if (selected.length !== 1 || selected[0]!.kind !== 'entity') return null;
  return liveTargetOfEntity(scene, selected[0]!.id);
}

/** What `connectVfxLive` needs of the page. */
export type VfxLiveDeps = {
  isShown: () => boolean;
  subscribeShown: (cb: () => void) => () => void;
  /** `hud.tick` (4 Hz); `tick` is the event (the same object for every connection). */
  subscribeHud: (cb: (tick: unknown) => void) => () => void;
  /** The view's target now (null: no particles entity selected, or not this view's effect). */
  target: () => VfxLiveTarget | null;
  subscribeChanged: (cb: (e: { name: string }) => void) => () => void;
  subscribeLink: (cb: (up: boolean) => void) => () => void;
};

/** Count a HUD tick once however many connections hear it; true on every 2nd. */
function countTick(s: VfxLiveStore, tick: unknown): boolean {
  if (tick !== s.lastTick) {
    s.lastTick = tick;
    s.ticks++;
  }
  return s.ticks % 2 === 0;
}

/**
 * Follow the view's presence: while shown, ask once at once and then at 2 Hz for the target's
 * effect; hidden, listen to nothing. Returns the function that disconnects.
 */
export function connectVfxLive(s: VfxLiveStore, deps: VfxLiveDeps): () => void {
  let offHud: (() => void) | null = null;
  const ask = () => {
    const t = deps.target();
    if (t) void fetchVfxLive(s, t.name);
  };
  const follow = () => {
    const shown = deps.isShown();
    if (shown && !offHud) {
      offHud = deps.subscribeHud((tick) => {
        if (countTick(s, tick)) ask();
      });
      ask();
    } else if (!shown && offHud) {
      offHud();
      offHud = null;
    }
  };
  const offShown = deps.subscribeShown(follow);
  const offChanged = deps.subscribeChanged((e) => {
    clearVfxLive(s, e.name);
    if (offHud && deps.target()?.name === e.name) ask();
  });
  const offLink = deps.subscribeLink((up) => {
    if (!up) clearAllVfxLive(s);
  });
  follow();
  return () => {
    offShown();
    offChanged();
    offLink();
    offHud?.();
    offHud = null;
  };
}

/** The live lane of `entity` running effect `name` (null: not fetched / not running it). */
export function liveLaneOf(
  st: VfxLiveState,
  name: string | null,
  entity: string | null,
): VfxLiveLane | null {
  if (name === null || entity === null) return null;
  return st.byName[name]?.[entity] ?? null;
}

/** VI2: the Inspector's lane: as `liveLaneOf`, but the last answer while a new one is on its way. */
export function lastLaneOf(
  st: VfxLiveState,
  name: string | null,
  entity: string,
): VfxLiveLane | null {
  return name === null ? null : (st.last[name]?.[entity] ?? null);
}

export const sameLive = (a: ParamValue, b: ParamValue): boolean => {
  if (typeof a === 'number' && typeof b === 'number')
    // the lane keeps the value as written (MIDI 7-bit steps, f32 round trips): a tiny relative
    // difference is the same value
    return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
  return a === b;
};

/**
 * The value the entity's lane starts at for a param (its declaration's default): the entity's
 * override, else the file's value. `fileValue` when the lane does not declare it.
 */
export function authoredValue(
  live: VfxLiveLane,
  id: string,
  fileValue: number | boolean | string,
): number | boolean | string {
  const v = live.decls.find((d) => d.id === id)?.default;
  return v === undefined || typeof v === 'object' ? fileValue : v;
}

/**
 * The dot of a VFX panel param row (Q-G33 (a)): the selected entity's live value of `<module id>.
 * <param>` when it differs from the file's value (VI2: from the entity's override when it has
 * one: an override alone is no dot); null = no dot. No dot while the field holds a
 * sent / dragged value (`held`), for a bound / expression param (no live param), or without a
 * live value.
 */
export function liveDot(
  param: ParamRowModel,
  moduleId: string,
  held: StackParamValue | undefined,
  live: VfxLiveLane | null,
): ParamValue | null {
  if (!live || held !== undefined || param.mode !== 'value') return null;
  const id = `${moduleId}.${param.name}`;
  const v = live.values[id];
  if (v === undefined || typeof v === 'object') return null;
  return sameLive(v, authoredValue(live, id, param.value)) ? null : v;
}

/** The dot's text (`title`): `live: 2.30`. */
export function liveDotText(v: ParamValue): string {
  return `live: ${typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(2)) : String(v)}`;
}

/** The value written to the file: an int param's live value rounded. */
export function liveFileValue(param: ParamRowModel, v: ParamValue): number | boolean | string {
  if (typeof v === 'number' && param.type === 'int') return Math.round(v);
  return v as number | boolean | string;
}

let pageStore: VfxLiveStore | null = null;

/** The page's store (created on first use with `io`). */
export function getVfxLive(io: VfxLiveIo): VfxLiveStore {
  pageStore ??= createVfxLiveStore(io);
  return pageStore;
}

export function useVfxLive(s: VfxLiveStore): VfxLiveState {
  return useSyncExternalStore(
    (cb) => subscribeVfxLive(s, cb),
    () => s.state,
  );
}
