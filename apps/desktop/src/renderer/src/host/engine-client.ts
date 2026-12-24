/**
 * UI side of the engine protocol: the page's `EngineClient` plus a small cache of the latest
 * state-like events (status, HUD tick, stage-3 open, apply metrics) so a component mounted late
 * still sees the current value. React / UI code reaches the engine ONLY through this module and
 * the message types in protocol.ts (T403). The editor window's client talks to the output window
 * over a MessagePort (`host/editor-boot.ts`); the output page's own UI uses an in-process client
 * to the same engine side (`host/output-boot.ts`).
 */
import { useSyncExternalStore } from 'react';
import type { EngineEventType, EventOf } from './protocol';
import type { EngineClient } from './transport';

/** Event types whose latest value is cached. */
const CACHED = [
  'engine.status',
  'hud.tick',
  'stage3.open',
  'apply.metrics',
  'monitor.state',
  'midi.state',
  'remote.state',
  'sources.current',
  'material.files',
  'post.files',
  'captureDebug.open',
  'script.overrides',
  'script.values',
  'scripts.state',
  'timeline.state',
] as const;
type CachedType = (typeof CACHED)[number];

let client: EngineClient | null = null;
const latest = new Map<EngineEventType, unknown>();
const listeners = new Map<EngineEventType, Set<() => void>>();

/** Called once by the boot code (host/editor-boot.ts or host/output-boot.ts). */
export function setEngineClient(c: EngineClient): void {
  client = c;
  for (const type of CACHED) {
    c.on(type, (e) => {
      latest.set(type, e);
      for (const l of [...(listeners.get(type) ?? [])]) l();
    });
  }
}

export function getEngineClient(): EngineClient {
  if (!client) throw new Error('engine client not booted (host/editor-boot.ts / output-boot.ts)');
  return client;
}

/** Latest cached event of `type` (null before the first one). */
export function latestEvent<T extends CachedType>(type: T): EventOf<T> | null {
  return (latest.get(type) as EventOf<T> | undefined) ?? null;
}

/**
 * RV02: forget the cached events of `types` (listeners are told): the editor drops
 * `script.overrides` / `script.values` when Play ends or the output is gone, so Edit shows no
 * "Driven by script" rows and a later Play cannot bake a previous patch.
 */
export function clearLatestEvents(types: readonly CachedType[]): void {
  for (const type of types) {
    if (!latest.delete(type)) continue;
    for (const l of [...(listeners.get(type) ?? [])]) l();
  }
}

/**
 * TL11: Play ended (the output is still there): forget the scripts' override patch and values, but
 * keep the timeline layer's held fields (Edit Preview may still hold them; the output only resends
 * on a change). A cache without timeline fields is dropped as `clearLatestEvents` does.
 */
export function clearScriptCachesKeepTimeline(): void {
  const o = latest.get('script.overrides') as EventOf<'script.overrides'> | undefined;
  clearLatestEvents(['script.values']);
  if (!o?.timeline?.length) return clearLatestEvents(['script.overrides']);
  latest.set('script.overrides', { type: 'script.overrides', entities: [], timeline: o.timeline });
  for (const l of [...(listeners.get('script.overrides') ?? [])]) l();
}

export function subscribeLatest(type: CachedType, cb: () => void): () => void {
  let set = listeners.get(type);
  if (!set) listeners.set(type, (set = new Set()));
  set.add(cb);
  return () => void set.delete(cb);
}

/** React: the latest event of a cached type (re-renders on every new one). */
export function useEngineEvent<T extends CachedType>(type: T): EventOf<T> | null {
  return useSyncExternalStore(
    (cb) => subscribeLatest(type, cb),
    () => latestEvent(type),
  );
}
