/**
 * U2: the second ids of params in the editor (`params.declared` `aliasOf`, FU3:
 * `vfx.free-particles.throttle` = `vfx.<first free-particles entity>.throttle`), for the key
 * markers: a track on a second id is the track of the param. Saved timelines keep their ids.
 *
 * Which entity the ids lead to changes on the output, so the HUD tick is watched: the declarations
 * are asked for again when the free lane changes, when its render module gains or loses the drawn
 * count (`OutputFreePoint`, which has `pointSize` / `opacity`), and for a while after an edit of the
 * effect (its rebuild goes live later). Plain data + functions.
 */
import { FREE_PARTICLES_EFFECT_ID } from '@render-riff/features';
import type { DeclaredParam } from '../host/protocol';

/** What the tick says about the free lane (null: Stage 3 is closed). */
export type AliasHud = {
  freeLane: string | null;
  lanes: readonly { id: string; drawn?: number }[];
};

export type ParamAliasStore = {
  /** Second id -> the param's id; the same object while the content is the same. */
  map: ReadonlyMap<string, string>;
  readonly listeners: Set<() => void>;
  /** The tick state the map is for (null: ask). */
  key: string | null;
  asking: boolean;
  /** Ticks left on which to ask again (an edit of the effect is going live). */
  recheck: number;
};

/** 2 s of ticks (4 Hz). */
const RECHECK_TICKS = 8;

export function createParamAliasStore(): ParamAliasStore {
  return { map: new Map(), listeners: new Set(), key: null, asking: false, recheck: 0 };
}

export function subscribeParamAliases(s: ParamAliasStore, cb: () => void): () => void {
  s.listeners.add(cb);
  return () => void s.listeners.delete(cb);
}

function setAliases(s: ParamAliasStore, params: readonly DeclaredParam[]): void {
  const next = new Map(params.flatMap((p) => (p.aliasOf ? [[p.id, p.aliasOf] as const] : [])));
  if (next.size === s.map.size && [...next].every(([id, to]) => s.map.get(id) === to)) return;
  s.map = next;
  for (const cb of [...s.listeners]) cb();
}

const keyOf = (hud: AliasHud | null): string => {
  const lane = hud?.lanes.find((l) => l.id === hud.freeLane);
  return lane ? `${lane.id}|${lane.drawn !== undefined}` : '';
};

/** One HUD tick: ask for the declarations when what they depend on may have changed. */
export function paramAliasTick(
  s: ParamAliasStore,
  request: () => Promise<readonly DeclaredParam[]>,
  hud: AliasHud | null,
): void {
  const key = keyOf(hud);
  if (s.asking || (key === s.key && s.recheck === 0)) return;
  s.recheck = Math.max(0, s.recheck - 1);
  s.asking = true;
  request()
    .then(
      (params) => {
        s.key = key;
        setAliases(s, params);
      },
      () => {
        s.key = null; // no output: the next tick asks again
      },
    )
    .finally(() => {
      s.asking = false;
    });
}

export type ParamAliasDeps = {
  request: () => Promise<readonly DeclaredParam[]>;
  hud: () => AliasHud | null;
  subscribeHud: (cb: () => void) => () => void;
  /** `vfx.changed`. */
  subscribeChanged: (cb: (e: { name: string }) => void) => () => void;
};

/** Follow the output for the page's life. Returns the disconnect. */
export function followParamAliases(s: ParamAliasStore, deps: ParamAliasDeps): () => void {
  const offHud = deps.subscribeHud(() => paramAliasTick(s, deps.request, deps.hud()));
  const offChanged = deps.subscribeChanged((e) => {
    if (e.name === FREE_PARTICLES_EFFECT_ID) s.recheck = RECHECK_TICKS;
  });
  return () => {
    offHud();
    offChanged();
  };
}

let page: ParamAliasStore | null = null;

/** The editor page's store (record-boot.ts connects it). */
export const getParamAliases = (): ParamAliasStore => (page ??= createParamAliasStore());
